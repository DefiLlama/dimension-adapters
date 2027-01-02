// Xeno (https://xeno.cash): token launchpad on X Layer. Every launched token trades in one Uniswap v4 pool
// with the Xeno hook, against OKB or an ERC20 pair asset (stablecoins, wrapped stocks and others).
// The hook takes the fee in the pair asset and splits it between the token's creator and Xeno.
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const HOOK = "0xe6962A9523Ae386C231B195892F0C6CD478AE8Ec";
const FACTORY = "0xd8661274B6b7E4c576A18CbD797F7727D73608E4";

// quoteAmount is what the trader paid (buy, fee included) or received (sell, fee deducted)
const TRADE = "event Trade(address indexed token, address indexed trader, address sender, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 creatorFee, uint256 padFee, uint160 sqrtPriceX96, uint256 raised)";
const LAUNCH_OF = "function launchOf(address token) view returns ((address quote, uint24 feePpm, uint24 padFeePpm, int24 startTick, int24 targetTick, bool migrated, address payout, uint128 curveLiquidity, uint128 upperLiquidity, uint128 lowerLiquidity, uint256 creatorFees))";
const IS_UNLISTED = "function isUnlistedPair(address token) view returns (bool)";

const LABELS = {
  CREATORS: "Trade Fees To Creators",
  PROTOCOL: "Trade Fees To Protocol",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const trades = await options.getLogs({ target: HOOK, eventAbi: TRADE });

  // the Trade event has no pair asset: read it per traded token (set at launch, never changes)
  const tokens = [...new Set(trades.map((t: any) => t.token.toLowerCase()))] as string[];
  const [launches, unlisted] = await Promise.all([
    options.api.multiCall({ target: HOOK, abi: LAUNCH_OF, calls: tokens }),
    options.api.multiCall({ target: FACTORY, abi: IS_UNLISTED, calls: tokens }),
  ]);
  // pairs outside Xeno's list can be any ERC20 chosen by the creator, so they are left out
  const quotes: Record<string, string> = {};
  tokens.forEach((token, i) => { if (!unlisted[i]) quotes[token] = launches[i].quote; });

  trades.forEach(({ token, quoteAmount, creatorFee, padFee }: any) => {
    const quote = quotes[token.toLowerCase()];
    if (!quote) return;
    dailyVolume.add(quote, quoteAmount);
    dailyFees.add(quote, creatorFee + padFee, METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(quote, creatorFee, LABELS.CREATORS);
    dailyRevenue.add(quote, padFee, LABELS.PROTOCOL);
  });

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Buys and sells of tokens launched on Xeno, before and after they complete their bonding curve. Tokens paired with an asset that is not on Xeno's list are excluded.",
  Fees: "The trading fee Xeno's Uniswap v4 hook charges on every buy and sell, in the pair asset. The rate is set per token at launch, at most 3%.",
  UserFees: "All trading fees are paid by traders.",
  Revenue: "Xeno's share of the trading fees.",
  ProtocolRevenue: "Xeno's share of the trading fees. Token buybacks funded from it are not reported separately.",
  SupplySideRevenue: "The share of the trading fees that goes to the creator of the traded token, or to whoever the creator assigned it to.",
};

const feesBreakdown = {
  [METRIC.SWAP_FEES]: "Fee on every buy and sell of a token launched on Xeno.",
};
const revenueBreakdown = {
  [LABELS.PROTOCOL]: "Xeno's share of each trade fee, as recorded by the hook for that trade.",
};

const breakdownMethodology = {
  Fees: feesBreakdown,
  UserFees: feesBreakdown,
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
  SupplySideRevenue: {
    [LABELS.CREATORS]: "The creator's share of each trade fee, as recorded by the hook for that trade.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.XLAYER],
  start: "2026-12-27",
  methodology,
  breakdownMethodology,
  doublecounted: true, // the pools are Uniswap v4 pools, whose swaps the uniswap-v4 adapter already counts on X Layer
};

export default adapter;
