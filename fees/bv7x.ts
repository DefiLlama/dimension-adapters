// bv7x (https://bv7x.ai): an arena of ERC-8004 strategy agents on Robinhood Chain, and a research terminal with a paid
// Pro tier. Two sources of fees:
//
// 1. Agent call sales (Robinhood Chain). Buyers pay an agent in USDG for its sealed open call, over x402 or in the app.
//    An agent registered with the AgentRevenueCollector is paid at its own deposit address (its registered ERC-8004
//    agent wallet); the collector pays each deposit's balance to the address the agent's deed holder chose and emits
//    Collected for every payout. Revenue = the part paid out to the bv7x collection wallet; supply side = the part paid
//    out to other agent creators. Left out: collections of money bv7x itself paid in to test the path (EXCLUDED_TXS).
//
// 2. Terminal Pro subscriptions (10 USD per 30 days), paid in USDC or USDT on Ethereum, Base, Arbitrum, Optimism,
//    Polygon, BNB Chain and Avalanche, or USDG on Robinhood Chain, to one dedicated Pro wallet that receives nothing
//    else. All of it is kept by bv7x. Transfers from bv7x's own wallets are not payments and are left out.
import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived } from "../helpers/token";

// AgentRevenueCollector, deployed 2026-11-13 in tx
// 0x2d91a877e452dfc84565bc119a1beb765ca50f10ab3e86e7861b798acc9f700d
const COLLECTOR = "0x303495f7393A63CbE47FB9638566C6D8CfA65d78";
// bv7x collection wallet: the payout address every bv7x-owned agent sets on the collector
const COLLECTION_WALLET = "0xa41e9DB79ce97e3307000dB4787FcDdC09a3724F";
// Terminal Pro receiving wallet (the same EOA on every chain), receives Pro payments only, from 2026-12-07
const PRO_WALLET = "0x7F580Ae0DD1d32BEb03E6dE31dC42BA359E1fB3B";
// Pro went live on the Pro wallet on this day (before it, the wallet had never been used on any chain)
const PRO_START = "2026-12-07";
// bv7x's own wallets: a transfer from one of these to the Pro wallet is not a subscription
const BV7X_WALLETS = [
  COLLECTION_WALLET,
  "0x596165573e05A752c27460E07891228569381Ed8", // bv7x deployer / gas wallet (deployed the collector)
].map((a) => a.toLowerCase());

// Collections of money bv7x paid in itself to test the mainnet path. Never revenue.
const EXCLUDED_TXS = new Set([
  "0x8d98b054fa1263d1748b069095f25384905bff6af84dbfae0888a57890ebd937", // 2026-11-13, 0.35 USDG, agent 1000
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

// Pro accepts these tokens per chain (bv7x agents/services/askPro.js, STABLES); native Circle USDC, not bridged USDC.e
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
      if (String(token).toLowerCase() !== USDG) continue; // the collector pays out any token; only USDG is a sale
      dailyFees.add(USDG, amount, LABELS.AGENT_SALES);
      if (String(recipient).toLowerCase() === COLLECTION_WALLET.toLowerCase()) dailyRevenue.add(USDG, amount, LABELS.AGENT_SALES_TO_BV7X);
      else dailySupplySideRevenue.add(USDG, amount, LABELS.AGENT_SALES_TO_CREATORS);
    }
  }

  // Pro is counted from PRO_START on every chain, including Robinhood Chain (whose agent sales start earlier)
  if (options.startTimestamp >= Date.parse(`${PRO_START}T00:00:00Z`) / 1000) {
    const pro = await addTokensReceived({
      options,
      target: PRO_WALLET,
      tokens: proTokens,
      logFilter: (log: any) => !BV7X_WALLETS.includes(String(log.from).toLowerCase()),
    });
    dailyFees.add(pro, LABELS.PRO);
    dailyRevenue.add(pro, LABELS.PRO_TO_BV7X);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "USDG buyers paid bv7x strategy agents for their calls (counted when the collector pays it out of the agent's deposit address), plus Terminal Pro subscription payments in USDC, USDT or USDG.",
  UserFees: "Same as Fees: buyers and subscribers pay the full price.",
  Revenue: "Agent call sales paid out to the bv7x collection wallet, and all Terminal Pro subscriptions.",
  ProtocolRevenue: "Same as Revenue.",
  SupplySideRevenue: "Agent call sales paid out to other agent creators' payout addresses.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.AGENT_SALES]: "USDG collected from every registered agent's deposit address, from the collector's Collected event.",
    [LABELS.PRO]: "Terminal Pro payments (10 USD per 30 days) in USDC, USDT or USDG received by the Pro wallet.",
  },
  UserFees: {
    [LABELS.AGENT_SALES]: "USDG collected from every registered agent's deposit address, from the collector's Collected event.",
    [LABELS.PRO]: "Terminal Pro payments (10 USD per 30 days) in USDC, USDT or USDG received by the Pro wallet.",
  },
  Revenue: {
    [LABELS.AGENT_SALES_TO_BV7X]: "Collected to the bv7x collection wallet.",
    [LABELS.PRO_TO_BV7X]: "All Terminal Pro payments, kept by bv7x.",
  },
  ProtocolRevenue: {
    [LABELS.AGENT_SALES_TO_BV7X]: "Collected to the bv7x collection wallet.",
    [LABELS.PRO_TO_BV7X]: "All Terminal Pro payments, kept by bv7x.",
  },
  SupplySideRevenue: { [LABELS.AGENT_SALES_TO_CREATORS]: "Collected to any other payout address." },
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
