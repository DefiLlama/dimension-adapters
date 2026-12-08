import { FetchOptions, FetchV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const SECONDS_PER_YEAR = 31_536_000n;
const MAX_FEE_BPS = 10000n;
// Markets of the v1.1.0 factory (deployed 2026-08-05) accrue 100% of upfront fees to the protocol
// (trove_manager.unclaimed_protocol_fees, claimed by the lender's performanceFeeRecipient and excluded
// from lender assets). Markets of the first factory leave upfront fees in lender assets, so the
// protocol only takes the performance fee on them.
// https://github.com/flexmeow/flex-contracts/commit/74b04162e5f7523b478f8a51009481529305b8ee
const FACTORIES = [
  { address: '0xe2c4a5C2AB1ed5745D206B33cc0abf0A5D34753d', fromBlock: 25094842, upfrontFeesToProtocol: false },
  { address: '0xffc787ad990Da8F73dDA2b971dcE31c0D9D2501f', fromBlock: 25690643, upfrontFeesToProtocol: true },
]

const METRICS = {
  BorrowOpeningFee: 'Borrow Opening Fee',
  RateAdjustmentFee: 'Rate Adjustment Fee',
};

const ABIS = {
  DeployNewMarket: 'event DeployNewMarket(address indexed deployer, address indexed trove_manager, address sorted_troves, address dutch_desk, address auction, address lender)',
  OpenTrove: 'event OpenTrove(uint256 indexed trove_id, address indexed trove_owner, uint256 collateral_amount, uint256 debt_amount, uint256 upfront_fee, uint256 annual_interest_rate)',
  Borrow: 'event Borrow(uint256 indexed trove_id, address indexed trove_owner, uint256 debt_amount, uint256 upfront_fee)',
  AdjustInterestRate: 'event AdjustInterestRate(uint256 indexed trove_id, address indexed trove_owner, uint256 new_annual_interest_rate, uint256 upfront_fee)',
};

const fetch: FetchV2 = async (options: FetchOptions) => {
  const { createBalances, getLogs, api, fromApi, toApi, startTimestamp, endTimestamp } = options;

  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const splitAndAdd = (token: string, amount: bigint, label: string, perfFeeBps: bigint) => {
    if (amount <= 0n) return;
    dailyFees.add(token, amount, label);
    const protocolShare = amount * perfFeeBps / MAX_FEE_BPS;
    dailyRevenue.add(token, protocolShare, label);
    if (amount > protocolShare) dailySupplySideRevenue.add(token, amount - protocolShare, label);
  };

  const markets = (await Promise.all(FACTORIES.map(async (factory) => (await getLogs({
    target: factory.address,
    eventAbi: ABIS.DeployNewMarket,
    fromBlock: factory.fromBlock,
    cacheInCloud: true,
  })).map((l: any) => ({ troveManager: l.trove_manager, lender: l.lender, upfrontFeesToProtocol: factory.upfrontFeesToProtocol }))))).flat();
  const troveManagers = markets.map((m) => m.troveManager);
  const lenders = markets.map((m) => m.lender);

  if (troveManagers.length === 0) {
    return { dailyFees, dailyRevenue, dailySupplySideRevenue };
  }

  const borrowTokens = await api.multiCall({ calls: troveManagers, abi: 'address:borrow_token' });
  const precisions = await api.multiCall({ calls: troveManagers, abi: 'uint256:borrow_token_precision' });
  const weightedDebtStart = await fromApi.multiCall({ calls: troveManagers, abi: 'uint256:total_weighted_debt', permitFailure: true });
  const weightedDebtEnd = await toApi.multiCall({ calls: troveManagers, abi: 'uint256:total_weighted_debt', permitFailure: true });
  const performanceFees = await toApi.multiCall({ calls: lenders, abi: 'uint16:performanceFee', permitFailure: true });

  const period = BigInt(endTimestamp - startTimestamp);

  const perfFeeBpsByMarket = troveManagers.map((_: string, i: number) => BigInt(performanceFees[i] ?? 0));
  const upfrontFeeBpsByMarket = markets.map((m, i) => m.upfrontFeesToProtocol ? MAX_FEE_BPS : perfFeeBpsByMarket[i]);

  troveManagers.forEach((_: string, i: number) => {
    const start = BigInt(weightedDebtStart[i] ?? 0);
    const end = BigInt(weightedDebtEnd[i] ?? 0);
    const precision = BigInt(precisions[i]);
    const interest = (start + end) * period / (2n * SECONDS_PER_YEAR * precision);
    splitAndAdd(borrowTokens[i], interest, METRIC.BORROW_INTEREST, perfFeeBpsByMarket[i]);
  });

  const [openLogs, borrowLogs, adjustLogs] = await Promise.all([
    getLogs({ targets: troveManagers, eventAbi: ABIS.OpenTrove, flatten: false }),
    getLogs({ targets: troveManagers, eventAbi: ABIS.Borrow, flatten: false }),
    getLogs({ targets: troveManagers, eventAbi: ABIS.AdjustInterestRate, flatten: false }),
  ]);

  openLogs.forEach((logs: any[], i: number) => {
    logs.forEach((log: any) => splitAndAdd(borrowTokens[i], BigInt(log.upfront_fee), METRICS.BorrowOpeningFee, upfrontFeeBpsByMarket[i]));
  });
  borrowLogs.forEach((logs: any[], i: number) => {
    logs.forEach((log: any) => splitAndAdd(borrowTokens[i], BigInt(log.upfront_fee), METRICS.BorrowOpeningFee, upfrontFeeBpsByMarket[i]));
  });
  adjustLogs.forEach((logs: any[], i: number) => {
    logs.forEach((log: any) => splitAndAdd(borrowTokens[i], BigInt(log.upfront_fee), METRICS.RateAdjustmentFee, upfrontFeeBpsByMarket[i]));
  });

  return { dailyFees, dailyRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: 'Borrow interest paid by borrowers on outstanding debt, plus upfront fees charged on opening or increasing a Trove and on premature interest-rate adjustments.',
  Revenue: 'Performance fee on borrow interest retained by the protocol, read live from each market\'s lender vault, plus all upfront fees on markets deployed since August 2026 (only the performance fee share of upfront fees on earlier markets).',
  SupplySideRevenue: 'Borrow interest distributed to lenders after the performance fee, plus the lender share of upfront fees on markets deployed before August 2026.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'Continuous interest paid by borrowers, computed from each market\'s total weighted debt over the window.',
    [METRICS.BorrowOpeningFee]: 'Upfront fee paid when opening a Trove or borrowing more debt (≈ one week of average market interest).',
    [METRICS.RateAdjustmentFee]: 'Upfront fee paid when adjusting a Trove interest rate before the cooldown period elapses.',
  },
  Revenue: {
    [METRIC.BORROW_INTEREST]: 'Protocol share of borrow interest, taken as the lender vault performance fee.',
    [METRICS.BorrowOpeningFee]: 'All opening upfront fees on markets deployed since August 2026; the lender vault performance fee share on earlier markets.',
    [METRICS.RateAdjustmentFee]: 'All rate-adjustment fees on markets deployed since August 2026; the lender vault performance fee share on earlier markets.',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: 'Lender share of borrow interest after the performance fee.',
    [METRICS.BorrowOpeningFee]: 'Lender share of opening upfront fees after the performance fee, on markets deployed before August 2026 only.',
    [METRICS.RateAdjustmentFee]: 'Lender share of rate-adjustment fees after the performance fee, on markets deployed before August 2026 only.',
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2026-05-14',
  methodology,
  breakdownMethodology,
};

export default adapter;
