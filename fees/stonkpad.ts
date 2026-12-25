import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://stonkpad.ink/integrations
const FACTORY = "0xEC8EC4D2CBa65f8f4f3A21bE616c1ca4978d640f";
const HOOK = "0x0bb6050AB444a1045Ce00c3cd82009c9D2f4a8cC";
const FEE_SPLITTER = "0x95284b609656eC006Db1cadBB526A2F610d2ccD7".toLowerCase();
const SPLITTER_BUYBACK_BPS = 3_000n; // BUYBACK_BPS constant in StonkPadFeeSplitter
const STONKPAD_POOL = "0xc384ae1fecfd53d3b67afa28f4f5ce49458ae073434441bc0de3acfc32ef2e25"; // the platform's own token, its creator wallet is the team's
const BPS = 10_000n;

const TRADE_EVENT = "event Trade(bytes32 indexed id, address indexed sender, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 fee)";
const GET_LAUNCH_ABI = "function getLaunch(bytes32 id) view returns ((address token, uint40 openedAt, uint40 genesisUntil, uint40 lastProcess, bool quoteIsCurrency0, address quote, address dividends, (uint16 buyBps, uint16 sellBps, uint16 creatorBps, uint16 burnBps, uint16 dividendBps, uint16 liquidityBps, uint16 platformBps) tax))";

const LABELS = {
  PLATFORM: "Platform Fees",
  TAX: "Token Tax",
  ANTI_SNIPE: "Anti-Snipe Fees",
  PLATFORM_TO_TEAM: "Platform Fees To Team",
  PLATFORM_TO_BUYBACK: "Platform Fees To STONKPAD Buyback And Burn",
  PLATFORM_TO_CREATORS: "Platform Fees To Creators",
  ANTI_SNIPE_TO_TEAM: "Anti-Snipe Fees To Team",
  STONKPAD_TAX_TO_TEAM: "STONKPAD Tax To Team",
  STONKPAD_TAX_TO_BURN: "STONKPAD Tax To Buyback And Burn",
  STONKPAD_TAX_TO_HOLDERS: "STONKPAD Tax To Holders",
  TAX_TO_CREATORS: "Token Tax To Creators",
  TAX_TO_TOKEN_BURN: "Token Tax To Token Buyback And Burn",
  TAX_TO_TOKEN_HOLDERS: "Token Tax To Token Holders",
  TAX_TO_LIQUIDITY: "Token Tax To Locked Liquidity",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const trades = await options.getLogs({ target: HOOK, eventAbi: TRADE_EVENT });

  if (trades.length) {
    const poolIds = [...new Set<string>(trades.map((trade: any) => trade.id))];
    const launches = await options.api.multiCall({ target: HOOK, abi: GET_LAUNCH_ABI, calls: poolIds });
    const launchByPool = new Map<string, any>(poolIds.map((id, i) => [id, launches[i]]));
    const platformTreasury = await options.api.call({ target: FACTORY, abi: "address:platformTreasury" });
    const buybackBps = platformTreasury.toLowerCase() === FEE_SPLITTER ? SPLITTER_BUYBACK_BPS : 0n;

    for (const { id, sender, isBuy, quoteAmount, fee } of trades) {
      // the splitter's buybacks pay the hook fee out of platform fees already counted
      if (sender.toLowerCase() === FEE_SPLITTER) continue;

      const { quote, tax, genesisUntil } = launchByPool.get(id);
      const shareOf = (amount: bigint, bps: string) => (amount * BigInt(bps)) / BPS;

      // same split as StonkPadHook._credit, anything above the normal rate is the anti-snipe fee
      const grossAmount = isBuy ? quoteAmount + fee : quoteAmount;
      const normalBps = BigInt(tax.platformBps) + BigInt(isBuy ? tax.buyBps : tax.sellBps);
      const normalFee = (grossAmount * normalBps) / BPS;
      const platformFee = shareOf(grossAmount, tax.platformBps);
      const tokenTax = normalFee - platformFee;
      const antiSnipeFee = fee - normalFee;

      dailyFees.add(quote, platformFee, LABELS.PLATFORM);
      dailyFees.add(quote, tokenTax, LABELS.TAX);
      dailyFees.add(quote, antiSnipeFee, LABELS.ANTI_SNIPE);
      dailyProtocolRevenue.add(quote, antiSnipeFee, LABELS.ANTI_SNIPE_TO_TEAM);

      const isGenesisLaunch = Number(genesisUntil) > options.startTimestamp;
      if (isGenesisLaunch) {
        dailySupplySideRevenue.add(quote, platformFee, LABELS.PLATFORM_TO_CREATORS);
      } else {
        const platformFeeToBuyback = (platformFee * buybackBps) / BPS;
        dailyHoldersRevenue.add(quote, platformFeeToBuyback, LABELS.PLATFORM_TO_BUYBACK);
        dailyProtocolRevenue.add(quote, platformFee - platformFeeToBuyback, LABELS.PLATFORM_TO_TEAM);
      }

      const taxToCreator = shareOf(tokenTax, tax.creatorBps);
      const taxToBurn = shareOf(tokenTax, tax.burnBps);
      const taxToHolders = shareOf(tokenTax, tax.dividendBps);
      const taxToLiquidity = tokenTax - taxToCreator - taxToBurn - taxToHolders;

      if (id === STONKPAD_POOL) {
        dailyProtocolRevenue.add(quote, taxToCreator, LABELS.STONKPAD_TAX_TO_TEAM);
        dailyHoldersRevenue.add(quote, taxToBurn, LABELS.STONKPAD_TAX_TO_BURN);
        dailyHoldersRevenue.add(quote, taxToHolders, LABELS.STONKPAD_TAX_TO_HOLDERS);
      } else {
        dailySupplySideRevenue.add(quote, taxToCreator, LABELS.TAX_TO_CREATORS);
        dailySupplySideRevenue.add(quote, taxToBurn, LABELS.TAX_TO_TOKEN_BURN);
        dailySupplySideRevenue.add(quote, taxToHolders, LABELS.TAX_TO_TOKEN_HOLDERS);
      }
      dailySupplySideRevenue.add(quote, taxToLiquidity, LABELS.TAX_TO_LIQUIDITY);
    }
  }

  const dailyRevenue = dailyProtocolRevenue.clone();
  dailyRevenue.add(dailyHoldersRevenue);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Fees paid by traders on every buy and sell in StonkPad pools: the 1% platform fee, each token's own tax (0-5% per side, set at launch), and the anti-snipe fee on buys in a pool's first 20 seconds.",
  UserFees: "Platform fees, token taxes and anti-snipe fees paid by traders in StonkPad pools.",
  Revenue: "The 1% platform fee, the anti-snipe fees, and 75% of the 3% tax on the $STONKPAD pool (the parts paid to the team, used to buy back and burn $STONKPAD, and paid to its holders). Taxes on other launched tokens are excluded.",
  ProtocolRevenue: "The anti-snipe fees, the platform fee kept by the team (70% since 2026-12-21, all of it before), and the 25% of the $STONKPAD pool's tax paid to the team.",
  HoldersRevenue: "30% of the platform fee since 2026-12-21 (none before), used to buy back and burn $STONKPAD, plus the 50% of the $STONKPAD pool's tax used to buy back and burn the token and to pay dividends to its holders.",
  SupplySideRevenue: "Taxes on launched tokens, split at launch between the creator, buybacks and burns of the token, dividends to its holders and locked liquidity, plus the 25% of the $STONKPAD pool's tax locked as liquidity. Also the platform fee of Genesis launches, paid to their creators.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.PLATFORM]: "1% platform fee on every trade.",
    [LABELS.TAX]: "Each token's own tax on buys and sells (0-5% per side), set at launch.",
    [LABELS.ANTI_SNIPE]: "Extra fee on buys in a pool's first 20 seconds, falling from 99% to the normal rate.",
  },
  UserFees: {
    [LABELS.PLATFORM]: "1% platform fee on every trade.",
    [LABELS.TAX]: "Each token's own tax on buys and sells (0-5% per side), set at launch.",
    [LABELS.ANTI_SNIPE]: "Extra fee on buys in a pool's first 20 seconds, falling from 99% to the normal rate.",
  },
  Revenue: {
    [LABELS.PLATFORM_TO_TEAM]: "Platform fee kept by the team: 70% since 2026-12-21, all of it before.",
    [LABELS.PLATFORM_TO_BUYBACK]: "30% of the platform fee since 2026-12-21, used to buy back and burn $STONKPAD.",
    [LABELS.ANTI_SNIPE_TO_TEAM]: "Anti-snipe fees, all paid to the team.",
    [LABELS.STONKPAD_TAX_TO_TEAM]: "25% of the $STONKPAD pool's 3% tax, paid to the team.",
    [LABELS.STONKPAD_TAX_TO_BURN]: "25% of the $STONKPAD pool's 3% tax, used to buy back and burn $STONKPAD.",
    [LABELS.STONKPAD_TAX_TO_HOLDERS]: "25% of the $STONKPAD pool's 3% tax, paid to $STONKPAD holders as dividends.",
  },
  ProtocolRevenue: {
    [LABELS.PLATFORM_TO_TEAM]: "Platform fee kept by the team: 70% since 2026-12-21, all of it before.",
    [LABELS.ANTI_SNIPE_TO_TEAM]: "Anti-snipe fees, all paid to the team.",
    [LABELS.STONKPAD_TAX_TO_TEAM]: "25% of the $STONKPAD pool's 3% tax, paid to the team.",
  },
  HoldersRevenue: {
    [LABELS.PLATFORM_TO_BUYBACK]: "30% of the platform fee since 2026-12-21, used to buy back and burn $STONKPAD.",
    [LABELS.STONKPAD_TAX_TO_BURN]: "25% of the $STONKPAD pool's 3% tax, used to buy back and burn $STONKPAD.",
    [LABELS.STONKPAD_TAX_TO_HOLDERS]: "25% of the $STONKPAD pool's 3% tax, paid to $STONKPAD holders as dividends.",
  },
  SupplySideRevenue: {
    [LABELS.PLATFORM_TO_CREATORS]: "Platform fee of Genesis launches, paid to the creator until the Genesis period ends.",
    [LABELS.TAX_TO_CREATORS]: "Share of a launched token's tax paid to its creator.",
    [LABELS.TAX_TO_TOKEN_BURN]: "Share of a launched token's tax used to buy back and burn that token.",
    [LABELS.TAX_TO_TOKEN_HOLDERS]: "Share of a launched token's tax paid to that token's holders as dividends.",
    [LABELS.TAX_TO_LIQUIDITY]: "Share of a token's tax added to its own pool as permanently locked liquidity, $STONKPAD included.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-20",
  methodology,
  breakdownMethodology,
};

export default adapter;
