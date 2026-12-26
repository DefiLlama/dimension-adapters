import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// Numo: cash-settled FX futures (cNGN, EURC, MXNB quoted in USDC) on Base, traded on OnchainBook v3,
// a FIFO order book with self-priced maker quotes. Each take emits one Fill per maker it trades against,
// carrying the taker's side, so summing Fill counts taker volume once.
// amount: contracts (18 dp); price: USDC per unit of the base currency (18 dp); fee: USDC cash (18 dp).
// notional = amount * contractSize / 1e18 * price / 1e18 (OnchainBookLib.takerFee), in 18 dp USDC.
const BOOK = "0x22B2c34c49Cf124D2eb8303F76b480470f36D3D1";
const USDC = ADDRESSES.base.USDC;

const FILL = "event Fill(uint256 indexed marketId, uint256 indexed takerAccountId, uint256 indexed makerAccountId, bool isBuy, uint256 amount, uint256 price, uint256 fee)";
const MARKETS = "function markets(uint256) view returns ((address future, address engine, uint96 subId, uint64 expiry, uint64 lastTradeTime, address adapter, uint256 tickSize, uint256 lotSize, uint256 takerFeeRate, uint32 takeMaxAge, uint32 maxTtl, uint16 maxMakers, bool enabled))";

const L = { taker: "Taker Fees", toTreasury: "Taker Fees To Treasury" };

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const fills = await options.getLogs({ target: BOOK, eventAbi: FILL });
  if (fills.length) {
    const ids = [...new Set(fills.map((f: any) => f.marketId.toString()))];
    const markets = await options.api.multiCall({ abi: MARKETS, target: BOOK, calls: ids });
    const sizes = await options.api.multiCall({ abi: "uint256:contractSize", calls: markets.map((m: any) => m.future) });
    const sizeOf: Record<string, bigint> = {};
    ids.forEach((id, i) => { sizeOf[id] = BigInt(sizes[i]) });

    const E18 = 10n ** 18n, TO_USDC = 10n ** 12n;
    for (const f of fills) {
      const notional = BigInt(f.amount) * sizeOf[f.marketId.toString()] / E18 * BigInt(f.price) / E18;
      dailyVolume.add(USDC, notional / TO_USDC);
      const fee = BigInt(f.fee) / TO_USDC;
      dailyFees.add(USDC, fee, L.taker);
      dailyRevenue.add(USDC, fee, L.toTreasury);
    }
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BASE],
  start: "2026-12-01",
  methodology: {
    Volume: "Taker notional of every fill on OnchainBook v3: contracts x contract size x fill price, in USDC.",
    Fees: "Taker fee charged on each fill, a fixed share of notional set per market (5 to 15 bps).",
    UserFees: "Taker fees paid by traders.",
    Revenue: "All taker fees go to the protocol's fee account.",
    ProtocolRevenue: "All taker fees go to the protocol's fee account.",
  },
  breakdownMethodology: {
    Fees: { [L.taker]: "Fee charged to the taker on each fill, a share of notional set per market." },
    UserFees: { [L.taker]: "Fee charged to the taker on each fill, a share of notional set per market." },
    Revenue: { [L.toTreasury]: "Taker fees credited to the book's fee recipient account." },
    ProtocolRevenue: { [L.toTreasury]: "Taker fees credited to the book's fee recipient account." },
  },
};

export default adapter;
