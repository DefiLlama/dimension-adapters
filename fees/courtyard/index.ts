import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { PHYSICAL_CARD_COSTS } from "../../helpers/physicalCards";

const registry = '0x251be3a17af4892035c37ebf5890f4a4d889dcad' // card NFT registry, also lists the minters and marketplace operators
const TREASURY = '0x66dbff2ce099d19b4e8c5dc8b254ec7aeaf5e642' // receives pack payments and buys cards back from users
const USDC = '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359'

// Card-paid packs (Stripe, since May 2026) are minted with ExternalCheckoutTokenMinted and settle offchain,
// so their sales are unknown. Their buybacks are left out too, keeping the tracked slice to USDC-paid packs.
// Cards are matched to their mint over this lookback (97% of card-paid cards sold back go within 7 days);
// older card-paid cards sold back later are netted like USDC-paid ones.
const CARD_MINT_LOOKBACK = 14 * 86400
const EXTERNAL_CHECKOUT_TOKEN_MINTED = '0xf033c97372a8bb33dd9e7703454af36aa26ffa3c242abd8087b111f5b43213ac'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

const abis = {
  listTrustedOperatorRoleMembers: "function listTrustedOperatorRoleMembers() view returns (address[])",
  listTrustedForwarderRoleMembers: "function listTrustedForwarderRoleMembers() view returns (address[])",
  listMinterRoleMembers: "function listMinterRoleMembers() view returns (address[])",
}

const eventAbis = {
  // marketplace before Nov 2026
  tradeExecuted: "event TradeExecuted(address indexed bidder, address indexed asker, uint256 indexed nftTokenId, address erc20Token, uint256 amount, bytes tradeSignature, uint256 feeAccrued)",
  // marketplace from Nov 2026 (0x7c57a44474ddd74c055ae5ad08b3c9d22d64e50e)
  tradeExecutedV2: "event TradeExecuted(address indexed buyer, address indexed seller, uint256[] buyerReceivedTokenIds, uint256[] sellerReceivedTokenIds, address erc20Token, uint256 usdcAmount, uint256 feeAccrued, bool askerPaidUsdc, bytes32 tradeDigest)",
  tokenPurchasedAndMinted: "event TokenPurchasedAndMinted(address indexed mintedToAddress, address mintedTokenAddress, uint256 mintedTokenId, address paymentTokenAddress, uint256 paymentAmount)",
}

const hex = (address: string) => '0x' + address.slice(2).toLowerCase().padStart(64, '0')

// USDC the treasury paid in this window for cards that were minted through card checkout.
const getCardPaidBuybacks = async (options: FetchOptions) => {
  const window = (from: number) => `block_timestamp >= TO_TIMESTAMP_NTZ(${from}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`
  const [row] = await queryAllium(`
    WITH bought AS (
      SELECT DISTINCT transaction_hash, topic3 AS token FROM polygon.raw.logs
      WHERE address = '${registry}' AND topic0 = '${TRANSFER}' AND topic2 = '${hex(TREASURY)}'
        AND ${window(options.startTimestamp)}
    ),
    card_paid AS (
      SELECT topic3 AS token FROM polygon.raw.logs
      WHERE address = '${registry}' AND topic0 = '${TRANSFER}' AND topic1 = '${hex('0x0')}'
        AND ${window(options.startTimestamp - CARD_MINT_LOOKBACK)}
        AND transaction_hash IN (
          SELECT transaction_hash FROM polygon.raw.logs
          WHERE topic0 = '${EXTERNAL_CHECKOUT_TOKEN_MINTED}' AND ${window(options.startTimestamp - CARD_MINT_LOOKBACK)}
        )
    ),
    paid AS (
      SELECT transaction_hash, SUM(amount) AS usd FROM polygon.assets.erc20_token_transfers
      WHERE token_address = '${USDC}' AND from_address = '${TREASURY}' AND ${window(options.startTimestamp)}
      GROUP BY 1
    )
    SELECT COALESCE(SUM(p.usd), 0) AS usd
    FROM paid p
    WHERE p.transaction_hash IN (SELECT b.transaction_hash FROM bought b JOIN card_paid c ON c.token = b.token)
  `)
  if (!row) throw new Error('courtyard: empty Allium result')
  return Number(row.usd)
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyVolume = options.createBalances()
  const isTreasury = (address: string) => address.toLowerCase() === TREASURY

  const [operators, forwarders, minters] = await Promise.all(
    [abis.listTrustedOperatorRoleMembers, abis.listTrustedForwarderRoleMembers, abis.listMinterRoleMembers].map(abi => options.api.call({ target: registry, abi }))
  )
  const marketplaces = [...new Set([...operators, ...forwarders].map((a: string) => a.toLowerCase()))]

  const [mints, trades, tradesV2, cardPaidBuybacks] = await Promise.all([
    options.getLogs({ targets: minters.map((a: string) => a.toLowerCase()), eventAbi: eventAbis.tokenPurchasedAndMinted }),
    options.getLogs({ targets: marketplaces, eventAbi: eventAbis.tradeExecuted }),
    options.getLogs({ targets: marketplaces, eventAbi: eventAbis.tradeExecutedV2 }),
    getCardPaidBuybacks(options),
  ])

  for (const { paymentTokenAddress, paymentAmount } of mints) {
    dailyVolume.add(paymentTokenAddress, paymentAmount)
    dailyFees.add(paymentTokenAddress, paymentAmount, 'Card Pack Sales')
  }

  const trade = (buyer: string, seller: string, token: string, amount: bigint, fee: bigint) => {
    if (isTreasury(buyer)) return dailyFees.subtractToken(token, amount, 'Card Buybacks')
    if (isTreasury(seller)) return // treasury sales of bought-back cards are inventory, not marketplace volume
    dailyVolume.add(token, amount)
    dailyFees.add(token, fee, 'Marketplace Fees')
  }
  for (const t of trades) trade(t.bidder, t.asker, t.erc20Token, t.amount, t.feeAccrued)
  for (const t of tradesV2) trade(t.buyer, t.seller, t.erc20Token, t.usdcAmount, t.feeAccrued)

  // card-paid packs are not in the sales above, so their buybacks are added back
  dailyFees.addUSDValue(cardPaidBuybacks, 'Card Buybacks')

  return { dailyVolume, dailyFees, dailyRevenue: dailyFees, dailyUserFees: dailyFees, dailyProtocolRevenue: dailyFees }
}

const methodology = {
  Volume: "USDC-paid card pack sales plus peer-to-peer marketplace trades. Courtyard's own buybacks of cards are excluded.",
  Fees: "USDC-paid card pack sales net of what Courtyard pays to buy those cards back, plus marketplace fees.",
  Revenue: "USDC-paid card pack sales net of card buybacks, plus marketplace fees, all kept by Courtyard.",
  UserFees: "USDC paid by users for card packs net of card buybacks, plus marketplace fees.",
  ProtocolRevenue: "USDC-paid card pack sales net of card buybacks, plus marketplace fees, kept by the Courtyard treasury.",
};

const breakdown = {
  'Card Pack Sales': 'USDC paid for card packs (TokenPurchasedAndMinted on the registry minters).',
  'Card Buybacks': 'USDC the treasury pays users to buy cards back through the marketplace, excluding cards from card-paid packs.',
  'Marketplace Fees': 'Fees accrued on peer-to-peer marketplace trades.',
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.POLYGON],
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology: { Fees: breakdown, Revenue: breakdown, UserFees: breakdown, ProtocolRevenue: breakdown },
  allowNegativeValue: true, // buybacks of cards pulled on an earlier day can exceed the day's pack sales
  unknownBreakdownMethodology: {
    Fees: {
      'Card-Paid Pack Sales':
        'Since May 2026 packs can also be paid by card through Stripe, alone or with USDC. The card amount is settled offchain, so these sales and the buybacks of the cards they minted are not included.',
    },
    ...PHYSICAL_CARD_COSTS,
  },
};

export default adapter;
