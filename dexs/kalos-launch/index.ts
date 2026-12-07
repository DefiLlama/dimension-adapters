import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { eventTopic } from "../../helpers/kalos";

// Kalos Launch (https://m.kalos.fun): Kalos's coin launchpad. Every coin trades in one Uniswap v4 pool per chain, against
// the chain's native coin or USDC, and every such pool carries the Kalos Launch hook. The hook refuses any pool it did not
// open itself (beforeInitialize always reverts) and opens pools only for the Kalos Launch factory, so every pool in its
// PoolCreated logs is a Kalos Launch pool; no pool is hardcoded. The hook has the same address on every chain.
// Hook source: https://github.com/fugakux/kalos-launch-hook
//
// Each swap pays the pool's fee (set at launch, 1% to 10%, and only ever lowered; early buys may pay a higher anti-snipe
// fee that falls to the normal fee within 30 minutes). The hook takes it in the pair currency (native coin or USDC) through
// its return deltas and logs it as FeeTaken: `amount` is the whole hook fee, `protocolAmount` Kalos's part of it (at most
// 0.4% of the trade). The rest is owed to the coin's fee recipients (its creator's slots, and on coins that have one, the
// coin's holders' slot), who claim it from the hook. Once a pool's price has spent 600 seconds past its LP line, part of
// the fee becomes Uniswap's own LP fee instead (the Swap event's `fee`), earned mostly by the hook's locked position, whose
// pair side the hook books to the same recipients and whose coin side it burns.
const HOOK = "0x9Ab821DF794d93F985bbA88691684EC4234B65CF"; // KalosLaunchHook
const START = "2026-12-06";

const config: Record<string, { poolManager: string; fromBlock: number }> = {
  [CHAIN.ELYSIUM]: { poolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1", fromBlock: 18426254 },
  [CHAIN.ROBINHOOD]: { poolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951", fromBlock: 131375003 },
  [CHAIN.BSC]: { poolManager: "0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF", fromBlock: 137745959 },
  [CHAIN.BASE]: { poolManager: "0x498581fF718922c3f8e6A244956aF099B2652b2b", fromBlock: 66810810 },
  [CHAIN.HYPERLIQUID]: { poolManager: "0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F", fromBlock: 53167292 },
};

const POOL_CREATED = "event PoolCreated(bytes32 indexed id, address indexed coin, address indexed factory, address pair, uint160 sqrtPriceX96, uint8 tier, uint24 fee, uint24 protocolFee, uint24 antiSnipeFee, uint16 antiSnipeSeconds, address[] recipients, uint16[] shares)";
const FEE_TAKEN = "event FeeTaken(bytes32 indexed id, bool buy, uint24 feePips, uint256 amount, uint256 protocolAmount)";
const SWAP = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = eventTopic(SWAP);
const POOLS_PER_CALL = 100;
const FEE_UNITS = 1_000_000n; // v4 fees are in hundredths of a bip

const LABELS = {
  KALOS_FEES: "Kalos Launch Fees",
  KALOS_FEES_TO_PROTOCOL: "Kalos Launch Fees To Protocol",
  CREATOR_FEES_TO_CREATORS: "Creator Fees To Creators And Holders",
  LP_FEES_TO_LPS: "Swap Fees To LPs",
};

const abs = (v: bigint) => (v < 0n ? -v : v);

type Pool = { coin: string; pair: string; pairIs0: boolean };

/** Every pool the hook opened up to the window's end (lowercase ids), from its own PoolCreated logs */
async function getPools(options: FetchOptions): Promise<Map<string, Pool>> {
  const { fromBlock } = config[options.chain];
  const toBlock = await options.getToBlock();
  const pools = new Map<string, Pool>();
  if (toBlock < fromBlock) return pools;
  const logs = await options.getLogs({ target: HOOK, eventAbi: POOL_CREATED, fromBlock, toBlock, cacheInCloud: true });
  for (const log of logs) {
    const coin = String(log.coin).toLowerCase();
    const pair = String(log.pair).toLowerCase();
    // v4 sorts the key's currencies by address (the native coin, address 0, is always currency0)
    pools.set(String(log.id).toLowerCase(), { coin, pair, pairIs0: BigInt(pair) < BigInt(coin) });
  }
  return pools;
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const pools = await getPools(options);
  if (pools.size) {
    // PoolManager swaps of the Kalos Launch pool ids only (topic1), a batch of ids per call
    const { poolManager } = config[options.chain];
    const ids = [...pools.keys()];
    const swaps: any[] = [];
    for (let i = 0; i < ids.length; i += POOLS_PER_CALL)
      swaps.push(...(await options.getLogs({ target: poolManager, eventAbi: SWAP, topics: [SWAP_TOPIC, ids.slice(i, i + POOLS_PER_CALL)] as any })));
    for (const swap of swaps) {
      const pool = pools.get(String(swap.id).toLowerCase());
      if (!pool) continue;
      // The swapper's balance changes in the pool (negative: paid in), before the hook's fee: counted on the pair side.
      const amount0 = BigInt(swap.amount0);
      const amount1 = BigInt(swap.amount1);
      dailyVolume.add(pool.pair, abs(pool.pairIs0 ? amount0 : amount1));
      // Uniswap's LP fee (0 until the pool's LP line), taken by v4 from the swap's input currency
      const lpFee = BigInt(swap.fee);
      if (lpFee === 0n) continue;
      const zeroIn = amount0 < 0n;
      const input = zeroIn ? -amount0 : amount1 < 0n ? -amount1 : 0n;
      const fee = (input * lpFee) / FEE_UNITS;
      if (fee === 0n) continue;
      const inputToken = zeroIn === pool.pairIs0 ? pool.pair : pool.coin;
      dailyFees.add(inputToken, fee, METRIC.LP_FEES);
      dailySupplySideRevenue.add(inputToken, fee, LABELS.LP_FEES_TO_LPS);
    }

    // the hook's fee on every swap, in the pair currency: Kalos's part and the coin's fee recipients' part
    const taken = await options.getLogs({ target: HOOK, eventAbi: FEE_TAKEN });
    for (const log of taken) {
      const pool = pools.get(String(log.id).toLowerCase());
      if (!pool) throw new Error(`kalos-launch: FeeTaken for unknown pool ${log.id}`);
      const amount = BigInt(log.amount);
      const protocolAmount = BigInt(log.protocolAmount);
      if (protocolAmount > 0n) {
        dailyFees.add(pool.pair, protocolAmount, LABELS.KALOS_FEES);
        dailyRevenue.add(pool.pair, protocolAmount, LABELS.KALOS_FEES_TO_PROTOCOL);
      }
      const recipients = amount - protocolAmount;
      if (recipients > 0n) {
        dailyFees.add(pool.pair, recipients, METRIC.CREATOR_FEES);
        dailySupplySideRevenue.add(pool.pair, recipients, LABELS.CREATOR_FEES_TO_CREATORS);
      }
    }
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
  Volume: "Swap volume in Kalos Launch pools (the Uniswap v4 pools that carry the Kalos Launch hook), from the PoolManager's Swap events, counted on the pair side (native coin or USDC).",
  Fees: "Swap fees paid by traders in Kalos Launch pools: the hook's fee (each coin's own fee, 1% to 10%, plus any anti-snipe surcharge on early buys), taken in the pair currency, and Uniswap's LP fee once a pool has crossed its LP line.",
  UserFees: "Swap fees paid by traders in Kalos Launch pools: the hook's fee and, past a pool's LP line, Uniswap's LP fee.",
  Revenue: "Kalos's part of the hook's fee (at most 0.4% of each trade), collected to the Kalos Launch fee collector.",
  ProtocolRevenue: "Kalos's part of the hook's fee (at most 0.4% of each trade), collected to the Kalos Launch fee collector.",
  SupplySideRevenue: "The rest of the hook's fee, owed to each coin's fee recipients (its creator's slots and, on coins that have one, the coin's holders), plus Uniswap's LP fee, earned mostly by the hook's locked position, whose pair side goes to the same recipients.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.KALOS_FEES]: "Kalos's part of the hook's fee on every swap (FeeTaken.protocolAmount), in the pair currency.",
    [METRIC.CREATOR_FEES]: "The coin's fee recipients' part of the hook's fee on every swap (FeeTaken.amount minus protocolAmount), in the pair currency.",
    [METRIC.LP_FEES]: "Uniswap's LP fee, charged once a pool has crossed its LP line (the Swap event's fee), in the swap's input currency.",
  },
  UserFees: {
    [LABELS.KALOS_FEES]: "Kalos's part of the hook's fee, paid by traders.",
    [METRIC.CREATOR_FEES]: "The coin's fee recipients' part of the hook's fee, paid by traders.",
    [METRIC.LP_FEES]: "Uniswap's LP fee past a pool's LP line, paid by traders.",
  },
  Revenue: {
    [LABELS.KALOS_FEES_TO_PROTOCOL]: "Kalos's part of the hook's fee, held by the hook until it is collected to the Kalos Launch fee collector.",
  },
  ProtocolRevenue: {
    [LABELS.KALOS_FEES_TO_PROTOCOL]: "Kalos's part of the hook's fee, collected to the Kalos Launch fee collector.",
  },
  SupplySideRevenue: {
    [LABELS.CREATOR_FEES_TO_CREATORS]: "The coin's fee recipients' part of the hook's fee: its creator's slots and, on coins that have one, the coin's holders, who claim it from the hook.",
    [LABELS.LP_FEES_TO_LPS]: "Uniswap's LP fee, earned by in-range liquidity, mostly the hook's locked position (its pair side is booked to the coin's fee recipients, its coin side burned).",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // the pools sit in the Uniswap v4 PoolManager, which dexs/uniswap-v4 also tracks
  fetch,
  chains: Object.keys(config),
  start: START,
  methodology,
  breakdownMethodology,
};

export default adapter;
