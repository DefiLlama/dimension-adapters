import { FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addTokensReceived } from "../../helpers/token";
import { METRIC } from "../../helpers/metrics";

const feeCollector = ['0xfF16fd3D147220E6CC002a8e4a1f942ac41DBD23'];
const LOAN_ADDRESS: any = {
  [CHAIN.BASE]: ['0x87f18b377e625b62c708D5f6EA96EC193558EFD0'],
  [CHAIN.OPTIMISM]: ['0xf132bD888897254521D13e2c401e109caABa06A7'],
  [CHAIN.AVAX]: ['0x6Bf2Fe80D245b06f6900848ec52544FBdE6c8d2C',
    '0x5122f5154DF20E5F29df53E633cE1ac5b6623558'
  ]
};

// Since spring 2026 loans also run through portfolio accounts, one contract per user, registered in the
// PortfolioManager. Each portfolio emits its own fee events when its rewards are processed: the protocol fee
// and the fee on portfolios without debt go to the treasury, and the lender premium goes to the lending vault
// through LoanV2.depositRewards, which emits no RewardsReceived.
const PORTFOLIO_MANAGER = '0x40ac2e40acb7bdd6ec83e468143262fe216529ec';
// date: day of the first fee event from a portfolio; block: first PortfolioRegistered
const PORTFOLIO_START: Record<string, { date: string, block: number }> = {
  [CHAIN.BASE]: { date: '2026-04-09', block: 44186008 },
  [CHAIN.OPTIMISM]: { date: '2026-05-06', block: 150861691 },
};
const portfolioEvent = (name: string) => `event ${name}(uint256 epoch, uint256 indexed tokenId, uint256 amount, address user, address asset)`;

async function addPortfolioFees(options: FetchOptions, dailyRevenue: any, dailySupplySideRevenue: any) {
  const start = PORTFOLIO_START[options.chain];
  if (!start || options.startTimestamp < Date.parse(start.date) / 1000) return;

  const portfolios = (await options.getLogs({
    target: PORTFOLIO_MANAGER,
    eventAbi: 'event PortfolioRegistered(address indexed portfolio, address indexed factory, address indexed owner)',
    fromBlock: start.block,
    cacheInCloud: true,
  })).map((log: any) => log.portfolio);
  if (!portfolios.length) return;

  const [protocolFees, zeroBalanceFees, lenderPremiums] = await Promise.all(
    ['ProtocolFeePaid', 'ZeroBalanceFeePaid', 'LenderPremiumPaid'].map(name =>
      options.getLogs({ targets: portfolios, eventAbi: portfolioEvent(name) })));

  protocolFees.concat(zeroBalanceFees).forEach((log: any) => dailyRevenue.add(log.asset, log.amount, METRIC.PROTOCOL_FEES));
  lenderPremiums.forEach((log: any) => dailySupplySideRevenue.add(log.asset, log.amount, METRIC.BORROW_INTEREST));
}

const fetch = async (options: FetchOptions) => {
  const dailySupplySideRevenue = options.createBalances();

  const logs = await options.getLogs({
    targets: LOAN_ADDRESS[options.chain],
    eventAbi: 'event RewardsReceived(uint256 epoch, uint256 amount, address borrower, uint256 tokenId)', 
  });

  logs.forEach(log => {
    const amount = log.amount / BigInt(10 ** 6)
    dailySupplySideRevenue.addUSDValue(Number(amount), METRIC.BORROW_INTEREST)
  });

  const treasuryTransfers = await addTokensReceived({
    fromAdddesses: LOAN_ADDRESS[options.chain],
    options,
    targets: feeCollector
  });
  const dailyRevenue = options.createBalances();
  dailyRevenue.addBalances(treasuryTransfers, METRIC.PROTOCOL_FEES);

  await addPortfolioFees(options, dailyRevenue, dailySupplySideRevenue);

  const dailyFees = options.createBalances();
  dailyFees.addBalances(dailyRevenue, METRIC.PROTOCOL_FEES);
  dailyFees.addBalances(dailySupplySideRevenue, METRIC.BORROW_INTEREST);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
}

const methodology = {
  Fees: 'Includes 0.8% fee charged to open a line of credit, 5% of voting rewards that are directed to the protocol treasury and 1% fee on rewards and 20 % of voting rewards that are directed to lenders. Portfolio accounts pay the same protocol fee and a lender premium set by the loan\'s health, or a fee on the rewards of portfolios without debt.',
  Revenue: 'Amount of fees that go to 40acres treasury.',
  SupplySideRevenue: 'Amount of fees that go to lenders.',
  ProtocolRevenue: 'Amount of fees that go to 40acres treasury.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.PROTOCOL_FEES]: '0.8% fee to open a line of credit plus 5% of voting rewards directed to protocol treasury, plus the fee on the rewards of portfolio accounts without debt',
    [METRIC.BORROW_INTEREST]: '1% fee on rewards plus 20% of voting rewards directed to lenders; portfolio accounts pay a share of rewards set by the loan\'s health',
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: '0.8% fee to open a line of credit plus 5% of voting rewards directed to protocol treasury, plus the fee on the rewards of portfolio accounts without debt',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: '1% fee on rewards plus 20% of voting rewards directed to lenders; portfolio accounts pay a share of rewards set by the loan\'s health',
  },
}; 

export default {
  version: 2,
  fetch,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  adapter: {
    [CHAIN.BASE]: {
      start: "2025-02-13",
    },
    [CHAIN.OPTIMISM]: {
      start: "2025-03-06",
    },
    [CHAIN.AVAX]: {
      start: "2025-07-02",
    }
  }
};
