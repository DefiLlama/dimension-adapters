import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Motif: token launchpad on Ink. Every token opens with its own Uniswap v4 pool, all trades go
// through one hook. Contracts verified on https://explorer.inkonchain.com
const FACTORY = '0xDd6983178FC6CeA6FC2149D848b9eC32a6bD8ba3';
const HOOK = '0x80F05591DF9040b600E4D91D48801cEE54F1AaCC';

const ZERO_POOL = '0x0000000000000000000000000000000000000000000000000000000000000000';

const TRADE_EVENT = 'event Trade(bytes32 indexed poolId, address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 hookFee, uint256 creatorTax, uint256 snipeTax, uint160 sqrtPriceX96, int24 tick)';
// One per beneficiary and per trade, in the pair asset. poolId = 0 when it is the fixed launch fee.
const FEES_ACCRUED_EVENT = 'event FeesAccrued(bytes32 indexed poolId, address indexed beneficiary, address indexed asset, uint256 amount)';
// Share of the creator's fees a token set aside to buy itself back. Same asset as its pool.
const BUYBACK_BUDGETED_EVENT = 'event BuybackBudgeted(bytes32 indexed poolId, uint256 amount)';
const LAUNCH_OF_ABI = 'function launchOf(address token) view returns ((address token, address creator, address quote, bytes32 poolId, int24 openingTick, bool tokenIsCurrency0, uint16 creatorTaxBps, uint40 launchedAt, uint16 maxDevBuyBps, uint16 buybackBps, uint32 vestSeconds, bool buybackOn, bool holderFeeShare, bool takeoverDisabled, (string logo, string description, string twitter, string telegram, string website) metadata))';

const LAUNCH_FEES = 'Token Launch Fees';
const ANTI_SNIPE_FEES = 'Anti-Snipe Fees';

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const trades = await options.getLogs({ target: HOOK, eventAbi: TRADE_EVENT });
  const accrued = await options.getLogs({ target: HOOK, eventAbi: FEES_ACCRUED_EVENT });
  const budgets = await options.getLogs({ target: HOOK, eventAbi: BUYBACK_BUDGETED_EVENT });
  // Read only when there is something to split: before the hook was deployed the call has nothing to answer.
  const protocolRecipient: string = accrued.length
    ? (await options.api.call({ target: HOOK, abi: 'address:protocolRecipient' })).toLowerCase()
    : '';

  // The pair asset of each token traded in the window (ETH is the zero address; it can also be an ERC-20).
  const tokens = [...new Set(trades.map((t: any) => t.token.toLowerCase()))] as string[];
  const launches = await options.api.multiCall({ target: FACTORY, abi: LAUNCH_OF_ABI, calls: tokens });
  const quoteOfToken: Record<string, string> = {};
  tokens.forEach((token, i) => { quoteOfToken[token] = launches[i].quote; });
  const quoteOfPool: Record<string, string> = {};

  for (const t of trades) {
    const quote = quoteOfToken[t.token.toLowerCase()];
    quoteOfPool[t.poolId.toLowerCase()] = quote;
    dailyVolume.add(quote, t.quoteAmount);
    // hookFee is the 1% swap fee, creatorTax the extra fee a creator may set, snipeTax the
    // decaying anti-snipe fee of the first 10 seconds of a token (buys only).
    dailyFees.add(quote, t.hookFee, METRIC.SWAP_FEES);
    dailyFees.add(quote, t.creatorTax, METRIC.CREATOR_FEES);
    dailyFees.add(quote, t.snipeTax, ANTI_SNIPE_FEES);
  }

  for (const f of accrued) {
    if (f.poolId.toLowerCase() === ZERO_POOL) {
      // Fixed fee paid to launch a token. All of it goes to the protocol.
      dailyFees.add(f.asset, f.amount, LAUNCH_FEES);
      dailyRevenue.add(f.asset, f.amount, LAUNCH_FEES);
    } else if (f.beneficiary.toLowerCase() === protocolRecipient) {
      // Protocol share of the swap fee (30% for launches so far, fixed per token at launch) plus the anti-snipe fee.
      // It also includes the creator's share of the protocol's own token (MOTIF), whose fee recipient is the same multisig.
      dailyRevenue.add(f.asset, f.amount, METRIC.PROTOCOL_FEES);
    } else {
      // Everything else of a trade's fees: the token creator, or the token's holders when the creator chose that.
      dailySupplySideRevenue.add(f.asset, f.amount, METRIC.CREATOR_FEES);
    }
  }

  for (const b of budgets) {
    const quote = quoteOfPool[b.poolId.toLowerCase()];
    // A budget is always emitted inside a trade of the same pool, so its asset is known.
    if (!quote) throw new Error(`motif: buyback budget without a trade for pool ${b.poolId}`);
    dailySupplySideRevenue.add(quote, b.amount, METRIC.TOKEN_BUY_BACK);
  }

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
  Volume: 'Buys and sells of every token launched on Motif, counted on the pair asset side (ETH or an approved ERC-20) from the Trade event of the hook.',
  Fees: 'A 1% fee on every trade, the extra fee a creator may set on their token, the anti-snipe fee on buys in the first 10 seconds of a token, and the fixed fee paid to launch a token.',
  UserFees: 'All fees are paid by the trader, or by the creator in the case of the launch fee.',
  Revenue: 'The protocol share of the 1% trade fee, all anti-snipe fees, all launch fees, and the creator fees of the protocol\'s own token (MOTIF), which are paid to the protocol multisig.',
  ProtocolRevenue: 'All revenue goes to the protocol multisig.',
  SupplySideRevenue: 'The rest of the trade fees: paid to the token creator, to the token holders, or set aside to buy the token back, as chosen by the creator.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: '1% of the pair asset on every buy and sell.',
    [METRIC.CREATOR_FEES]: 'Optional extra fee set by the creator of a token at launch.',
    [ANTI_SNIPE_FEES]: 'Fee on buys in the first 10 seconds after a token launches. It starts near 99% and halves until it reaches zero.',
    [LAUNCH_FEES]: 'Fixed fee in ETH paid to launch a token.',
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: 'Protocol share of the 1% trade fee (30%), all anti-snipe fees, and the creator share of the protocol\'s own token.',
    [LAUNCH_FEES]: 'All launch fees go to the protocol.',
  },
  SupplySideRevenue: {
    [METRIC.CREATOR_FEES]: '70% of the 1% trade fee plus the creator\'s extra fee, paid to the creator or to the token holders.',
    [METRIC.TOKEN_BUY_BACK]: 'Part of the creator\'s share a token set aside to buy itself back.',
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: '2026-12-22',
  methodology,
  breakdownMethodology,
};

export default adapter;
