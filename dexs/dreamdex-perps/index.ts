import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { USDSO, getTokyoKeeperRewards, getTokyoPerpFeeRecords, getTokyoPerpMarkets, getTokyoQuoteVolume } from "../../helpers/dreamdex";

const LABELS = {
  LIQUIDATION_TO_PROTOCOL: "Liquidation Fees To Protocol",
  TRADING_TO_PROTOCOL: "Trading Fees To Protocol",
  LIQUIDATION_TO_KEEPERS: "Liquidation Fees To Keepers",
  MAKER_REBATES: "Maker Rebates",
  FEES_TO_INSURANCE: "Fees To Insurance Fund",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  dailyVolume.add(USDSO, await getTokyoQuoteVolume(options, "PERP"));

  for (const { kind, amount, isRebate, insurancePortion } of await getTokyoPerpFeeRecords(options)) {
    if (isRebate) {
      dailySupplySideRevenue.add(USDSO, amount, LABELS.MAKER_REBATES);
      dailyRevenue.subtractToken(USDSO, amount, LABELS.TRADING_TO_PROTOCOL);
      continue;
    }
    const isLiquidation = kind === "LiquidationFee";
    const toInsurance = BigInt(insurancePortion ?? 0);
    dailyFees.add(USDSO, amount, isLiquidation ? METRIC.LIQUIDATION_FEES : METRIC.TRADING_FEES);
    dailyRevenue.add(USDSO, BigInt(amount) - toInsurance, isLiquidation ? LABELS.LIQUIDATION_TO_PROTOCOL : LABELS.TRADING_TO_PROTOCOL);
    if (toInsurance) dailySupplySideRevenue.add(USDSO, toInsurance, LABELS.FEES_TO_INSURANCE);
  }

  for (const keeperReward of await getTokyoKeeperRewards(options)) {
    dailySupplySideRevenue.add(USDSO, keeperReward, LABELS.LIQUIDATION_TO_KEEPERS);
    dailyRevenue.subtractToken(USDSO, keeperReward, LABELS.LIQUIDATION_TO_PROTOCOL);
  }

  // Open interest at the end of the window. A pool stores it on the long side only (the short side is equal in a
  // matched book), in base units, so it is counted once and valued at the pool's mark price.
  const openInterestAtEnd = options.createBalances();
  const toBlock = await options.getToBlock();
  // A market deployed after the window has no pool contract at its last block, so it held no open interest then.
  const markets = (await getTokyoPerpMarkets()).filter(({ createdAtBlock }) => createdAtBlock <= toBlock);
  const pools = markets.map(({ poolAddress }) => poolAddress);
  const [openInterests, marks, indexes, lastGoodMarks] = await Promise.all([
    options.toApi.multiCall({ abi: "uint256:getOpenInterest", calls: pools, permitFailure: true }),
    options.toApi.multiCall({ abi: "function tryGetMarkPrice() view returns (bool ok, uint256 price)", calls: pools, permitFailure: true }),
    options.toApi.multiCall({ abi: "function getIndexPrice() view returns (uint256 price, uint256 updatedAt)", calls: pools, permitFailure: true }),
    options.toApi.multiCall({ abi: "uint256:getLastGoodMarkPrice", calls: pools, permitFailure: true }),
  ]);
  markets.forEach(({ poolAddress, baseDecimals }, i) => {
    // Every deployed pool answers getOpenInterest(), so a failed read fails the window rather than dropping the market.
    if (openInterests[i] === null || openInterests[i] === undefined)
      throw new Error(`dreamdex-perps: getOpenInterest() failed on ${poolAddress} at block ${toBlock}`);
    const openInterest = BigInt(openInterests[i]);
    if (openInterest === 0n) return;
    // The mark; while it is stale, the index; failing both, the last fresh mark the pool read.
    const price = [marks[i]?.ok ? marks[i].price : null, indexes[i]?.price, lastGoodMarks[i]].find((p) => p && BigInt(p) > 0n);
    if (!price) throw new Error(`dreamdex-perps: no price for ${poolAddress} at block ${toBlock}, open interest ${openInterest}`);
    openInterestAtEnd.add(USDSO, openInterest * BigInt(price) / 10n ** BigInt(baseDecimals));
  });

  return { dailyVolume, openInterestAtEnd, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // Revenue nets keeper refunds and maker rebates; it goes negative in a window where those exceed the fees charged in it
  // (a keeper refund on a liquidation whose fee was skipped, or rebates paid while taker fees are zero).
  allowNegativeValue: true,
  adapter: {
    [CHAIN.SOMNIA_TOKYO]: {
      fetch,
      start: "2026-11-06", // first perp fill on Tokyo
    },
  },
  methodology: {
    Volume:
      "Perpetual futures trading volume on dreamDEX (Somnia Tokyo), counted once per fill. The USDso notional of every " +
      "perp market is summed from the dreamDEX indexer's hourly candles and valued at the USDso price.",
    OpenInterest:
      "Open interest of every perp market at the end of the period, from each pool's getOpenInterest(). The pool counts " +
      "the long side only, which equals the short side in a matched book, so each contract is counted once. Valued at the " +
      "pool's mark price; while the mark is stale, at its index price, or failing that the last fresh mark the pool read.",
    Fees: "Fees charged by the dreamDEX perp engine, in USDso: liquidation fees, plus maker and taker trading fees (zero since launch).",
    Revenue: "Perp fees credited to the protocol's fee-recipient Safe, after keeper gas refunds on liquidations, maker rebates and the insurance fund's share.",
    ProtocolRevenue: "Perp fees credited to the protocol's fee-recipient Safe, after keeper gas refunds on liquidations, maker rebates and the insurance fund's share.",
    SupplySideRevenue: "Gas refunds paid out of the liquidation fee to the keepers that execute liquidations, fee rebates paid back to makers, and the share of fees routed to the insurance fund.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.LIQUIDATION_FEES]: "Fee charged on the notional of liquidated positions.",
      [METRIC.TRADING_FEES]: "Maker and taker fees on perp fills (zero since launch).",
    },
    Revenue: {
      [LABELS.LIQUIDATION_TO_PROTOCOL]: "Liquidation fees credited to the protocol fee-recipient Safe, net of the keeper gas refund.",
      [LABELS.TRADING_TO_PROTOCOL]: "Trading fees credited to the protocol fee-recipient Safe, net of maker rebates.",
    },
    ProtocolRevenue: {
      [LABELS.LIQUIDATION_TO_PROTOCOL]: "Liquidation fees credited to the protocol fee-recipient Safe, net of the keeper gas refund.",
      [LABELS.TRADING_TO_PROTOCOL]: "Trading fees credited to the protocol fee-recipient Safe, net of maker rebates.",
    },
    SupplySideRevenue: {
      [LABELS.LIQUIDATION_TO_KEEPERS]: "Gas refund paid to the keeper that executes each liquidation, taken out of the liquidation fee.",
      [LABELS.MAKER_REBATES]: "Fee rebates paid back to makers.",
      [LABELS.FEES_TO_INSURANCE]: "Share of liquidation and trading fees routed to the insurance fund that backstops bad debt.",
    },
  },
};

export default adapter;
