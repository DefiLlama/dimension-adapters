import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived } from "../helpers/token";

// AgentRevenueCollector: pays each registered agent's deposit balance to the payout address its deed holder set
const COLLECTOR = "0x303495f7393A63CbE47FB9638566C6D8CfA65d78";
// bv7x collection wallet, the payout address of every bv7x-owned agent
const COLLECTION_WALLET = "0xa41e9DB79ce97e3307000dB4787FcDdC09a3724F";
// Terminal Pro wallet (same EOA on every chain), receives only Pro subscription payments
const PRO_WALLET = "0x7F580Ae0DD1d32BEb03E6dE31dC42BA359E1fB3B";
// first day the Pro wallet took payments
const PRO_START = "2026-12-07";
const BV7X_WALLETS = [
  COLLECTION_WALLET,
  "0x596165573e05A752c27460E07891228569381Ed8", // bv7x deployer, deployed the collector
].map((a) => a.toLowerCase());

const EXCLUDED_TXS = new Set([
  "0x8d98b054fa1263d1748b069095f25384905bff6af84dbfae0888a57890ebd937", // 0.35 USDG bv7x paid its own agent to test the collector
]);

const COLLECTED =
  "event Collected(uint256 indexed agentId, address indexed recipient, address indexed token, uint256 amount)";

const LABELS = {
  AGENT_SALES: "Agent Call Sales",
  AGENT_SALES_TO_BV7X: "Agent Call Sales To bv7x",
  AGENT_SALES_TO_CREATORS: "Agent Call Sales To Creators",
  PRO: "Terminal Pro Subscriptions",
  PRO_TO_BV7X: "Terminal Pro Subscriptions To bv7x",
} as const;

// Pro payment tokens per chain: native USDC/USDT, USDG on Robinhood Chain
const chainConfig: Record<string, { start: string; proTokens: string[]; agentSales?: boolean }> = {
  [CHAIN.ROBINHOOD]: { start: "2026-11-13", proTokens: [ADDRESSES.robinhood.USDG], agentSales: true },
  [CHAIN.ETHEREUM]: { start: PRO_START, proTokens: [ADDRESSES.ethereum.USDC, ADDRESSES.ethereum.USDT] },
  [CHAIN.BASE]: { start: PRO_START, proTokens: [ADDRESSES.base.USDC, ADDRESSES.base.USDT] },
  [CHAIN.ARBITRUM]: { start: PRO_START, proTokens: [ADDRESSES.arbitrum.USDC_CIRCLE, ADDRESSES.arbitrum.USDT] },
  [CHAIN.OPTIMISM]: { start: PRO_START, proTokens: [ADDRESSES.optimism.USDC_CIRCLE, ADDRESSES.optimism.USDT] },
  [CHAIN.POLYGON]: { start: PRO_START, proTokens: [ADDRESSES.polygon.USDC_CIRCLE, ADDRESSES.polygon.USDT] },
  [CHAIN.BSC]: { start: PRO_START, proTokens: [ADDRESSES.bsc.USDC, ADDRESSES.bsc.USDT] },
  [CHAIN.AVAX]: { start: PRO_START, proTokens: [ADDRESSES.avax.USDC, ADDRESSES.avax.USDt] },
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const { proTokens, agentSales } = chainConfig[options.chain];

  if (agentSales) {
    const USDG = ADDRESSES.robinhood.USDG.toLowerCase();
    const logs = await options.getLogs({ target: COLLECTOR, eventAbi: COLLECTED, entireLog: true, parseLog: true });
    for (const log of logs) {
      if (EXCLUDED_TXS.has(String(log.transactionHash).toLowerCase())) continue;
      const { recipient, token, amount } = log.args;
      if (String(token).toLowerCase() !== USDG) continue;
      dailyFees.add(USDG, amount, LABELS.AGENT_SALES);
      if (String(recipient).toLowerCase() === COLLECTION_WALLET.toLowerCase()) dailyRevenue.add(USDG, amount, LABELS.AGENT_SALES_TO_BV7X);
      else dailySupplySideRevenue.add(USDG, amount, LABELS.AGENT_SALES_TO_CREATORS);
    }
  }

  const pro = await addTokensReceived({
    options,
    target: PRO_WALLET,
    tokens: proTokens,
    logFilter: (log: any) => !BV7X_WALLETS.includes(String(log.from).toLowerCase()),
  });
  dailyFees.add(pro, LABELS.PRO);
  dailyRevenue.add(pro, LABELS.PRO_TO_BV7X);

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "USDG paid by buyers for bv7x strategy agents' calls, counted when collected from the agents' deposit addresses, plus Terminal Pro subscriptions paid in USDC, USDT or USDG. Excludes a test payment bv7x made to its own agent.",
  UserFees: "USDG paid by buyers for bv7x strategy agents' calls, plus Terminal Pro subscriptions paid in USDC, USDT or USDG.",
  Revenue: "Call sales of bv7x-owned agents, paid out to the bv7x collection wallet, plus all Terminal Pro subscriptions.",
  ProtocolRevenue: "Call sales of bv7x-owned agents and all Terminal Pro subscriptions, kept by bv7x.",
  SupplySideRevenue: "Call sales of agents owned by other creators, paid out to the creators' payout addresses.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.AGENT_SALES]: "USDG paid by buyers for agent calls, collected from each registered agent's deposit address.",
    [LABELS.PRO]: "Terminal Pro subscriptions (10 USD per 30 days) in USDC, USDT or USDG received by the Pro wallet.",
  },
  UserFees: {
    [LABELS.AGENT_SALES]: "USDG paid by buyers for agent calls, collected from each registered agent's deposit address.",
    [LABELS.PRO]: "Terminal Pro subscriptions (10 USD per 30 days) in USDC, USDT or USDG received by the Pro wallet.",
  },
  Revenue: {
    [LABELS.AGENT_SALES_TO_BV7X]: "Call sales of bv7x-owned agents, paid out to the bv7x collection wallet.",
    [LABELS.PRO_TO_BV7X]: "All Terminal Pro subscriptions, kept by bv7x.",
  },
  ProtocolRevenue: {
    [LABELS.AGENT_SALES_TO_BV7X]: "Call sales of bv7x-owned agents, paid out to the bv7x collection wallet.",
    [LABELS.PRO_TO_BV7X]: "All Terminal Pro subscriptions, kept by bv7x.",
  },
  SupplySideRevenue: {
    [LABELS.AGENT_SALES_TO_CREATORS]: "Call sales of other creators' agents, paid out to the creators' payout addresses.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
