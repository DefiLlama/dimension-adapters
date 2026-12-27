import { ZeroHash } from "ethers";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Verified source: https://sourcify.dev/#/lookup/0x80F05591DF9040b600E4D91D48801cEE54F1AaCC
const HOOK = "0x80F05591DF9040b600E4D91D48801cEE54F1AaCC";

const TRADE_EVENT = "event Trade(bytes32 indexed poolId, address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 hookFee, uint256 creatorTax, uint256 snipeTax, uint160 sqrtPriceX96, int24 tick)";
const FEES_ACCRUED_EVENT = "event FeesAccrued(bytes32 indexed poolId, address indexed beneficiary, address indexed asset, uint256 amount)";

const LABELS = {
  ANTI_SNIPE_FEES: "Anti-Snipe Fees",
  LAUNCH_FEES: "Token Launch Fees",
  TRADING_FEES_TO_PROTOCOL: "Trading Fees To Protocol",
  LAUNCH_FEES_TO_PROTOCOL: "Token Launch Fees To Protocol",
  TRADING_FEES_TO_CREATORS: "Trading Fees To Creators",
};

const fetch = async (options: FetchOptions) => {
  const tradingFees = options.createBalances();
  const protocolTradingFees = options.createBalances();
  const launchFees = options.createBalances();

  const trades = await options.getLogs({ target: HOOK, eventAbi: TRADE_EVENT });
  const accruals = await options.getLogs({ target: HOOK, eventAbi: FEES_ACCRUED_EVENT });
  const protocolRecipient = await options.api.call({ target: HOOK, abi: "address:protocolRecipient" });

  const poolAssets: Record<string, string> = {};
  for (const { poolId, beneficiary, asset, amount } of accruals) {
    // Launch fees are the only accruals without a pool.
    if (poolId === ZeroHash) {
      launchFees.add(asset, amount);
      continue;
    }
    poolAssets[poolId] = asset;
    if (beneficiary.toLowerCase() === protocolRecipient.toLowerCase()) protocolTradingFees.add(asset, amount);
  }

  for (const { poolId, hookFee, creatorTax, snipeTax } of trades) {
    const asset = poolAssets[poolId];
    // Buybacks and the creator's opening buy pay no fee, so their pool may have no accrual.
    if (!asset) continue;
    tradingFees.add(asset, hookFee, METRIC.SWAP_FEES);
    tradingFees.add(asset, creatorTax, METRIC.CREATOR_FEES);
    tradingFees.add(asset, snipeTax, LABELS.ANTI_SNIPE_FEES);
  }

  const dailyFees = tradingFees.clone();
  dailyFees.add(launchFees, LABELS.LAUNCH_FEES);

  const dailyRevenue = protocolTradingFees.clone(1, LABELS.TRADING_FEES_TO_PROTOCOL);
  dailyRevenue.add(launchFees, LABELS.LAUNCH_FEES_TO_PROTOCOL);

  const dailySupplySideRevenue = tradingFees.clone(1, LABELS.TRADING_FEES_TO_CREATORS);
  dailySupplySideRevenue.subtract(protocolTradingFees, LABELS.TRADING_FEES_TO_CREATORS);

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Fees paid by traders on tokens launched on Motif (a 1% trading fee, an optional creator tax and an anti-snipe fee on buys right after launch), plus the fixed fee creators pay to launch a token.",
  UserFees: "Trading fees, creator taxes and anti-snipe fees paid by traders, plus launch fees paid by token creators.",
  Revenue: "Motif's share of the 1% trading fee (30%, or 40.5% on tokens with buybacks turned on), all anti-snipe and launch fees, and the creator fees of Motif's own MOTIF token.",
  ProtocolRevenue: "Motif's share of the 1% trading fee (30%, or 40.5% on tokens with buybacks turned on), all anti-snipe and launch fees, and the creator fees of Motif's own MOTIF token, all sent to the Motif multisig.",
  SupplySideRevenue: "The rest of the trading fees and creator taxes, which go to the token's creator, its holders, or buybacks of the token. Excludes the MOTIF token, whose creator fees go to Motif.",
};

const feesToProtocol = {
  [LABELS.TRADING_FEES_TO_PROTOCOL]: "Motif's 30% share of the 1% trading fee (40.5% on tokens with buybacks turned on), all anti-snipe fees, and the creator fees of the MOTIF token.",
  [LABELS.LAUNCH_FEES_TO_PROTOCOL]: "All fees paid by creators to launch a token.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "1% fee paid by traders on every buy and sell.",
    [METRIC.CREATOR_FEES]: "Optional extra tax of up to 10% on every trade, set by the token's creator at launch.",
    [LABELS.ANTI_SNIPE_FEES]: "Extra fee on buys in the first 10 seconds after a token launches, starting at up to 98% and falling to zero.",
    [LABELS.LAUNCH_FEES]: "Fixed fee paid by creators in ETH to launch a token.",
  },
  Revenue: feesToProtocol,
  ProtocolRevenue: feesToProtocol,
  SupplySideRevenue: {
    [LABELS.TRADING_FEES_TO_CREATORS]: "Trading fees and creator taxes that go to the token's creator, its holders, or buybacks of the token.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-23",
  methodology,
  breakdownMethodology,
};

export default adapter;
