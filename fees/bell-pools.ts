import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// BELL runs Uniswap v4 code on its own PoolManager on Robinhood Chain, not the canonical deployment.
// PoolManager: https://github.com/belldex/bell/blob/main/evidence/deploy/mainnet-4663.json
// https://robinhoodchain.blockscout.com/address/0x8b26FEfa276860592D45114Cb30B335DdDd87B56
const POOL_MANAGER = "0x8b26FEfa276860592D45114Cb30B335DdDd87B56";
// USDG on Robinhood Chain, the token the pool creation fee is paid in: https://github.com/belldex/bell/blob/main/evidence/revenue/proof.json ("usdg")
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
// Block the BELL PoolManager was deployed at (31 October 2026); no BELL pool can be older than it.
const FROM_BLOCK = 102269278;
// Every BELL pool factory: https://github.com/belldex/bell/blob/main/evidence/revenue/proof.json ("factories")
const FACTORIES = [
  "0x242fc7068cfa0616e95471bf7de82fbae84ff7fb",
  "0x2fcd196c50e348fbfe48a9d2a10776eee70d49a2",
  "0x5bf1aa3913c59215ea90a3fb9482bf6f32d8152b",
  "0xed367cd54af9eafa0e7512555f5f8bf77a0a2090",
  "0xf677edc6346be53686e6dd42374a744cab9d0a5b",
  "0x675482e99a5f3c848c7d8e22c68c593bd70a6f02",
  "0x7bd927dbe86fe403463e543cad2804386b66e730",
  "0xdc830f83d4f7cd13e24a8f512c0fbf92ea5228a8",
  "0xcf3e5c2ae1915631055ca47aaf353f4d2743af50",
  "0xf6b38e322ce6d8f9f836921278e13ae55f525569",
  "0x86e770e2f2b7fb9511bc5901dcdec12e0b916a91",
];
// Upstairs settlement v1: https://github.com/belldex/bell/blob/main/evidence/deploy/upstairs-4663.json
// Upstairs settlement v1.1: https://github.com/belldex/bell/blob/main/evidence/v5/upstairs-v11-4663.json
const UPSTAIRS = ["0x4896301b7c1977388b4d2bb518ff119c9c10e530", "0x248e8efeb271627ea704e0468d17a6c9e9d53a23"];

const poolCreated = "event PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)";
const initialize = "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)";
const swap = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const serviceFee = "event ServiceFeePaid(address indexed creator, address indexed token, uint128 amount, address recipient)";
const blockPrint = "event BlockPrint(address indexed stockToken, address indexed maker, address indexed taker, bool makerSells, uint256 stockAmount, uint256 price, uint256 referencePrice, uint8 session, uint256 feeUsdg)";

const POOL_SERVICE = "Pool Creation Fees";
const BLOCK_FEES = "Upstairs Block Fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const created = await options.getLogs({ targets: FACTORIES, eventAbi: poolCreated, fromBlock: FROM_BLOCK, cacheInCloud: true });
  const ids = new Set(created.map((log: any) => log.poolId.toLowerCase()));
  const initialized = await options.getLogs({ target: POOL_MANAGER, eventAbi: initialize, fromBlock: FROM_BLOCK, cacheInCloud: true });
  const pools: Record<string, any> = {};
  for (const log of initialized) if (ids.has(log.id.toLowerCase())) pools[log.id.toLowerCase()] = log;

  const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: swap });
  for (const log of swaps) {
    const pool = pools[log.id.toLowerCase()];
    if (!pool) continue;
    // The swapper's negative delta is the input; the LP fee is taken from it.
    const zeroForOne = BigInt(log.amount0) < 0n;
    const input = -BigInt(zeroForOne ? log.amount0 : log.amount1);
    const fee = (input * BigInt(log.fee)) / 1_000_000n;
    const token = zeroForOne ? pool.currency0 : pool.currency1;
    dailyFees.add(token, fee, METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(token, fee, METRIC.LP_FEES);
  }

  const services = await options.getLogs({ targets: FACTORIES, eventAbi: serviceFee });
  for (const log of services) {
    if (log.token.toLowerCase() !== USDG.toLowerCase()) continue;
    dailyFees.add(USDG, log.amount, POOL_SERVICE);
    dailyRevenue.add(USDG, log.amount, POOL_SERVICE);
  }

  const blocks = await options.getLogs({ targets: UPSTAIRS, eventAbi: blockPrint });
  for (const log of blocks) {
    dailyFees.add(USDG, log.feeUsdg, BLOCK_FEES);
    dailyRevenue.add(USDG, log.feeUsdg, BLOCK_FEES);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-02",
  methodology: {
    Fees: "Swap fees in pools created by BELL factories, plus the flat pool creation fee and Upstairs block fees.",
    Revenue: "Only what BELL receives: the pool creation fee and Upstairs block fees. Swap fees go to liquidity providers.",
    ProtocolRevenue: "Only what BELL receives: the pool creation fee and Upstairs block fees.",
    SupplySideRevenue: "Swap fees, which go to liquidity providers.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "LP fee on each swap, from the fee field of the Swap event.",
      [POOL_SERVICE]: "Flat 49 USDG paid to create a pool.",
      [BLOCK_FEES]: "Fee on Upstairs block settlements.",
    },
    Revenue: { [POOL_SERVICE]: "Flat 49 USDG paid to create a pool.", [BLOCK_FEES]: "Fee on Upstairs block settlements." },
    ProtocolRevenue: { [POOL_SERVICE]: "Flat 49 USDG paid to create a pool.", [BLOCK_FEES]: "Fee on Upstairs block settlements." },
    SupplySideRevenue: { [METRIC.LP_FEES]: "Swap fees kept by liquidity providers." },
  },
};

export default adapter;
