import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// GNSMultiCollatDiamond per chain (Gains docs, same addresses as open-interest/gains-network.ts)
const chainConfig: Record<string, { diamond: string; start: string; deadFrom?: string }> = {
  [CHAIN.ARBITRUM]: { diamond: "0xFF162c694eAA571f685030649814282eA457f169", start: "2022-12-30" },
  [CHAIN.POLYGON]: { diamond: "0x209A9A01980377916851af2cA075C2b170452018", start: "2022-06-03" },
  [CHAIN.BASE]: { diamond: "0x6cD5aC19a07518A8092eEFfDA4f1174C72704eeb", start: "2024-09-26" },
  // gTrade dropped ApeChain from its trading-history API, the diamond holds dust and the RPC fails on past blocks since 2026-12-02
  [CHAIN.APECHAIN]: { diamond: "0x2BE5D7058AdBa14Bc38E4A83E94A81f7491b0163", start: "2024-11-19", deadFrom: "2026-12-02" },
  [CHAIN.MEGAETH]: { diamond: "0x2D5B1ba6E2093a5b927Fe5bF8C049B107de31eaF", start: "2026-02-09" },
};

const charged = (name: string) => `event ${name}(address indexed trader, uint8 indexed collateralIndex, uint256 amountCollateral)`;

// Fee events of the diamond (@gainsnetwork/sdk GNSMultiCollatDiamond ABI, v8 to v10).
// GnsStakingFeeCharged was renamed GnsOtcFeeCharged. In v10, borrowing fees moved to the holding fee events.
const FEE_EVENTS: [string, string][] = [
  [charged("GovFeeCharged"), METRIC.PROTOCOL_FEES],
  [charged("GnsStakingFeeCharged"), METRIC.STAKING_REWARDS],
  [charged("GnsOtcFeeCharged"), METRIC.STAKING_REWARDS],
  [charged("GTokenFeeCharged"), METRIC.LP_FEES],
  // booked to GNS stakers as in gTrade's own Dune stats table (dune.gains.result_g_trade_stats_defi_llama, gns_stakers column)
  [charged("GTokenOcFeeCharged"), METRIC.STAKING_REWARDS],
  [charged("ReferralFeeCharged"), "Referral Fees"],
  [charged("TriggerFeeCharged"), METRIC.OPERATORS_FEES],
  [charged("BorrowingFeeCharged"), "Borrowing Fees"],
  // v9 added the trade index, so its borrowing fees have a different event signature.
  ["event BorrowingFeeCharged(address indexed trader, uint32 indexed index, uint8 indexed collateralIndex, uint256 amountCollateral)", "Borrowing Fees"],
];
const HOLDING_FEES_CHARGED = "event HoldingFeesChargedOnTrade(uint8 indexed collateralIndex, address indexed trader, uint32 indexed index, uint64 currentPairPrice, (int256 fundingFeeCollateral, uint256 borrowingFeeCollateral, uint256 borrowingFeeCollateral_old, int256 totalFeeCollateral) tradeHoldingFees, uint256 availableCollateralInDiamond, uint256 amountSentToVaultCollateral, uint256 newRealizedTradingFeesCollateral, int256 newRealizedPnlCollateral)";
const HOLDING_FEES_REALIZED = "event HoldingFeesRealizedOnTrade(uint8 indexed collateralIndex, address indexed trader, uint32 indexed index, uint64 currentPairPrice, (int256 fundingFeeCollateral, uint256 borrowingFeeCollateral, uint256 borrowingFeeCollateral_old, int256 totalFeeCollateral) tradeHoldingFees, int256 newRealizedPnlCollateral)";

const REVENUE: string[] = [METRIC.PROTOCOL_FEES, METRIC.STAKING_REWARDS];

const fetch = async (options: FetchOptions) => {
  const target = chainConfig[options.chain].diamond;
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Valued with the diamond's own collateral USD price (1e8) at the end of the window; collateralIndex is 1-based
  const collaterals = await options.api.call({ target, abi: "function getCollaterals() view returns ((address collateral, bool isActive, uint88 __placeholder, uint128 precision, uint128 precisionDelta)[])" });
  const prices = await options.api.multiCall({ target, abi: "function getCollateralPriceUsd(uint8) view returns (uint256)", calls: collaterals.map((_: any, i: number) => i + 1) });
  const [chargedLogs, realizedLogs, ...feeLogs] = await Promise.all([HOLDING_FEES_CHARGED, HOLDING_FEES_REALIZED, ...FEE_EVENTS.map(([eventAbi]) => eventAbi)].map((eventAbi) => options.getLogs({ target, eventAbi })));

  const add = (collateralIndex: any, amount: any, label: string) => {
    const i = Number(collateralIndex) - 1;
    const usd = Number(BigInt(amount) * BigInt(prices[i]) / BigInt(collaterals[i].precision)) / 1e8;
    dailyFees.addUSDValue(usd, label);
    if (!REVENUE.includes(label)) return dailySupplySideRevenue.addUSDValue(usd, label);
    dailyRevenue.addUSDValue(usd, label);
    if (label === METRIC.STAKING_REWARDS) dailyHoldersRevenue.addUSDValue(usd, label);
  };

  feeLogs.forEach((logs, i) => logs.forEach((e: any) => add(e.collateralIndex, e.amountCollateral, FEE_EVENTS[i][1])));
  // v10 borrowing fees go to the gToken vault, whether charged on close or realized on an open trade; funding fees are paid between longs and shorts and are not counted
  chargedLogs.concat(realizedLogs).forEach((e: any) => add(e.collateralIndex, BigInt(e.tradeHoldingFees.borrowingFeeCollateral) + BigInt(e.tradeHoldingFees.borrowingFeeCollateral_old), "Borrowing Fees"));

  return { dailyFees, dailyRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Fees: "Opening, closing and trigger fees plus borrowing fees paid by gTrade traders, read from the fee events of the gTrade diamond on each chain. Funding fees paid between longs and shorts are excluded.",
    Revenue: "Share of trading fees kept by the protocol: the governance fee and the GNS staking/OTC fee.",
    SupplySideRevenue: "Share of trading fees and all borrowing fees paid to gToken vault depositors, referrers and trigger bots.",
    HoldersRevenue: "Share of trading fees sent to GNS stakers and the GNS OTC buyback.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.PROTOCOL_FEES]: "Governance fee charged on trades, sent to the protocol",
      [METRIC.STAKING_REWARDS]: "Share of trading fees sent to GNS stakers and the GNS OTC buyback",
      [METRIC.LP_FEES]: "Share of trading fees sent to gToken vault depositors",
      "Referral Fees": "Share of trading fees paid to referrers",
      [METRIC.OPERATORS_FEES]: "Fees paid to bots that trigger limit orders and liquidations",
      "Borrowing Fees": "Borrowing fees charged to traders on open positions",
    },
    Revenue: {
      [METRIC.PROTOCOL_FEES]: "Governance fee kept by the protocol",
      [METRIC.STAKING_REWARDS]: "Share of trading fees sent to GNS stakers and the GNS OTC buyback",
    },
    HoldersRevenue: {
      [METRIC.STAKING_REWARDS]: "Share of trading fees sent to GNS stakers and the GNS OTC buyback",
    },
    SupplySideRevenue: {
      [METRIC.LP_FEES]: "Share of trading fees sent to gToken vault depositors",
      "Referral Fees": "Share of trading fees paid to referrers",
      [METRIC.OPERATORS_FEES]: "Fees paid to trigger bots",
      "Borrowing Fees": "Borrowing fees paid to gToken vault depositors",
    },
  },
};

export default adapter;
