import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Uniderp tokens trade in Uniswap v4 pools that use Uniderp's hook
const POOL_MANAGER = '0x1f98400000000000000000000000000000000004'
const UNIDERP_HOOK = '0xcc2efb167503f2d7df0eae906600066aec9e8444'
const FROM_BLOCK = 17670688

const INITIALIZE = 'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)'
const SWAP = 'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)'

const fetch = async (options: FetchOptions) => {
    const dailyVolume = options.createBalances();

    const created = await options.getLogs({ target: POOL_MANAGER, eventAbi: INITIALIZE, fromBlock: FROM_BLOCK, cacheInCloud: true });
    const pools = new Map(created.filter((log) => log.hooks.toLowerCase() === UNIDERP_HOOK).map((log) => [log.id, log]));

    const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP });
    for (const { id, amount0, amount1 } of swaps) {
        const pool = pools.get(id);
        if (pool) addOneToken({ balances: dailyVolume, token0: pool.currency0, amount0, token1: pool.currency1, amount1 });
    }

    return { dailyVolume };
}

const adapter: Adapter = {
    version: 2,
    pullHourly: true,
    fetch,
    chains: [CHAIN.UNICHAIN],
    start: '2025-05-29',
    methodology: {
        Volume: 'Trades of Uniderp tokens in the Uniswap v4 pools that use Uniderp\'s hook.',
    },
}

export default adapter;
