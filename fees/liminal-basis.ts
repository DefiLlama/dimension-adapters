import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Addresses: https://docs.liminal.money/tokenized/developers (one page per token)
// feeManager is read from DepositPipe.feeManager() of each token
const PRODUCTS = [
  {
    token: "0xac962fa04bf91b7fd0dc0c5c32414e0ce3c51e03", // xHYPE
    navOracle: "0xbF97a22B1229B3FfbA65003C01df8bA9e7bfF042",
    feeManager: "0x05a38e665ed66d724bc561436a8c484060d4f891",
    start: "2025-11-23",
  },
  {
    token: "0x97df58ce4489896f4ec7d16b59b64ad0a56243a8", // xBTC
    navOracle: "0x2A6448fc3A0FAde5811bb0087836a090EaA34715",
    feeManager: "0x30b3597828a83f4d536239db3e82c4a55f7dd8f2",
    start: "2025-12-24",
  },
  {
    token: "0x95f6d66c09a22e6f2bb693306b3ed69663066cbb", // xLEND
    navOracle: "0xdbB4da0f1548F6237DF6960532563804A901C2AE",
    feeManager: "0x66e451923ffe8199142a02f32778037a9fedb731",
    start: "2026-04-06",
  },
  {
    token: "0x1822bd335489d84abdd0779a7dcaeda0625e83c8", // limUSD
    navOracle: "0x47f8d4847f528C18Ea5A6dcb9E0940F6b2977CA7",
    feeManager: "0x6117979836d99ecbb45ed7619d4d880e5c82d871",
    start: "2026-04-24",
    isBasket: true, // holds the three xTokens above
  },
];
const LIMUSD_REDEMPTION_PIPE = "0x2E8c1256356e261150120a384d95DC0d0D00ae29"; // RedemptionPipe on the limUSD page

const LABELS = {
  REDEEM_FEES_TO_HOLDERS: "Mint/Redeem Fees To limUSD Holders",
  YIELD_TO_HOLDERS: "Assets Yields To Holders",
  PERFORMANCE_FEES_TO_LIMINAL: "Performance Fees To Liminal",
  MANAGEMENT_FEES_TO_LIMINAL: "Management Fees To Liminal",
};

const abi = {
  nav: "uint256:getNAV",
  accruedFee: "uint256:accruedPerformanceFeeInAssets",
  performanceFeeTaken: "event PerformanceFeeTaken(uint256 shares, uint256 assets, uint256 pricePerShare)",
  managementFeeTaken: "event ManagementFeeTaken(uint256 shares, uint256 yearlyFee, uint256 timestamp)",
  instantRedeem: "event InstantRedeem(address indexed user, address indexed receiver, uint256 shares, uint256 assets, uint256 fee)",
};

const fetch = async (options: FetchOptions) => {
  const { fromApi, toApi } = options;
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const products = PRODUCTS.filter(({ start }) => options.dateString >= start);
  const tokens = products.map(({ token }) => token);
  const navOracles = products.map(({ navOracle }) => navOracle);
  const feeManagers = products.map(({ feeManager }) => feeManager);

  const supplyBefore = await fromApi.multiCall({ abi: "erc20:totalSupply", calls: tokens });
  const supplyAfter = await toApi.multiCall({ abi: "erc20:totalSupply", calls: tokens });
  const navBefore = await fromApi.multiCall({ abi: abi.nav, calls: navOracles });
  const navAfter = await toApi.multiCall({ abi: abi.nav, calls: navOracles });
  const accruedBefore = await fromApi.multiCall({ abi: abi.accruedFee, calls: feeManagers });
  const accruedAfter = await toApi.multiCall({ abi: abi.accruedFee, calls: feeManagers });
  const performanceFeeLogs = await options.getLogs({ targets: feeManagers, eventAbi: abi.performanceFeeTaken, flatten: false });
  const managementFeeLogs = await options.getLogs({ targets: feeManagers, eventAbi: abi.managementFeeTaken, flatten: false });

  products.forEach(({ isBasket }, i) => {
    const priceBefore = Number(navBefore[i]) / Number(supplyBefore[i]);
    const priceAfter = Number(navAfter[i]) / Number(supplyAfter[i]);

    // collecting the performance fee resets the accrued balance
    const performanceFeeTaken = performanceFeeLogs[i].reduce((sum: number, log: any) => sum + Number(log.assets), 0);
    const performanceFee = (Number(accruedAfter[i]) - Number(accruedBefore[i]) + performanceFeeTaken) / 1e18;
    // the management fee is collected in new shares, and yearlyFee is not the amount collected
    const managementFeeShares = managementFeeLogs[i].reduce((sum: number, log: any) => sum + Number(log.shares), 0);
    const managementFee = managementFeeShares * priceAfter / 1e18;
    dailyRevenue.addUSDValue(performanceFee, LABELS.PERFORMANCE_FEES_TO_LIMINAL);
    dailyRevenue.addUSDValue(managementFee, LABELS.MANAGEMENT_FEES_TO_LIMINAL);
    dailyFees.addUSDValue(managementFee, METRIC.MANAGEMENT_FEES);

    // the yield of limUSD is the xToken yield counted below, so only its performance fee moves from holders to Liminal
    if (isBasket) {
      dailySupplySideRevenue.addUSDValue(-performanceFee, LABELS.YIELD_TO_HOLDERS);
      return;
    }

    // the published NAV leaves out the accrued performance fee; new management fee shares lower the price, so they are added back
    const holdersYield = ((priceAfter - priceBefore) * Number(supplyAfter[i]) + managementFeeShares * priceBefore) / 1e18;
    dailyFees.addUSDValue(holdersYield, METRIC.ASSETS_YIELDS);
    dailyFees.addUSDValue(performanceFee, METRIC.PERFORMANCE_FEES);
    dailySupplySideRevenue.addUSDValue(holdersYield, LABELS.YIELD_TO_HOLDERS);
  });

  const redemptions = await options.getLogs({ target: LIMUSD_REDEMPTION_PIPE, eventAbi: abi.instantRedeem });
  redemptions.forEach((log: any) => {
    dailyFees.add(ADDRESSES.hyperliquid.USDC, log.fee, METRIC.MINT_REDEEM_FEES);
    dailySupplySideRevenue.add(ADDRESSES.hyperliquid.USDC, log.fee, LABELS.REDEEM_FEES_TO_HOLDERS);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const methodology = {
  Fees: "Yield of xHYPE, xBTC and xLEND (funding rates and lending interest), Liminal's performance and management fees, and instant redemption fees; the yield of limUSD comes from these three tokens, so it is not added again, and Customized accounts are excluded.",
  Revenue: "10% performance fee on the profits of xHYPE, xBTC and xLEND and on the share price growth of limUSD, counted when it accrues, and the 1% management fee of the xTokens, counted when Liminal collects it.",
  ProtocolRevenue: "10% performance fee on the profits of xHYPE, xBTC and xLEND and on the share price growth of limUSD, counted when it accrues, and the 1% management fee of the xTokens, counted when Liminal collects it.",
  SupplySideRevenue: "Yield left to holders of xHYPE, xBTC, xLEND and limUSD after the performance fees, and instant redemption fees, which stay in the token for the remaining holders.",
};

const revenueBreakdown = {
  [LABELS.PERFORMANCE_FEES_TO_LIMINAL]: "10% performance fee accrued on xHYPE, xBTC, xLEND and limUSD.",
  [LABELS.MANAGEMENT_FEES_TO_LIMINAL]: "1% yearly management fee of xHYPE, xBTC and xLEND, when it is collected.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Share price growth of xHYPE, xBTC and xLEND before the management fee, including the instant redemption fees paid on these tokens.",
    [METRIC.PERFORMANCE_FEES]: "10% performance fee accrued on the profits of xHYPE, xBTC and xLEND.",
    [METRIC.MANAGEMENT_FEES]: "1% yearly management fee of xHYPE, xBTC and xLEND, when it is collected.",
    [METRIC.MINT_REDEEM_FEES]: "0.3% fee paid by users who redeem limUSD instantly.",
  },
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
  SupplySideRevenue: {
    [LABELS.YIELD_TO_HOLDERS]: "Share price growth of xHYPE, xBTC and xLEND before the management fee, less the performance fee charged on limUSD.",
    [LABELS.REDEEM_FEES_TO_HOLDERS]: "Instant redemption fee of limUSD, which stays in limUSD for the remaining holders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: "2025-11-23", // first full day of the xHYPE fee manager
  allowNegativeValue: true, // a strategy can lose money, and the limUSD fee can accrue in an hour without xToken yield
  methodology,
  breakdownMethodology,
};

export default adapter;
