import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getPairLogs } from "../../helpers/uniswap";

// EulerSwap v1 factories, https://github.com/euler-xyz/euler-interfaces/tree/master/addresses
const chainConfig: Record<string, { factories: string[], fromBlock: number, start: string }> = {
    [CHAIN.ETHEREUM]: {
        factories: [
            '0xef443ff309e489e9ae2b17f932bdf2184dfa7748', // May 2025
            '0xfb9fe66472917f0f8966506a3bf831ac0c10cad4', // early June 2025
            '0xb013be1D0D380C13B58e889f412895970A2Cf228',
        ],
        fromBlock: 22495797,
        start: '2025-06-05',
    },
    [CHAIN.UNICHAIN]: { factories: ['0x45b146bc07c9985589b52df651310e75c6be066a'], fromBlock: 18914816, start: '2025-06-12' },
    [CHAIN.BSC]: { factories: ['0x3e378e5E339DF5e0Da32964F9EEC2CDb90D28Cc7'], fromBlock: 52861379, start: '2025-07-05' },
    [CHAIN.MONAD]: { factories: ['0x34f8F028C6a446A464c10a135F44Fc6fB2CEe1A9'], fromBlock: 38183726, start: '2025-11-27' },
}

const POOL_DEPLOYED = 'event PoolDeployed(address indexed asset0, address indexed asset1, address indexed eulerAccount, address pool)';
// emitted once per pool, when it is deployed
const POOL_CONFIG = 'event PoolConfig(address indexed pool, (address vault0, address vault1, address eulerAccount, uint112 equilibriumReserve0, uint112 equilibriumReserve1, uint256 priceX, uint256 priceY, uint256 concentrationX, uint256 concentrationY, uint256 fee, uint256 protocolFee, address protocolFeeRecipient) params, (uint112 currReserve0, uint112 currReserve1) initialState)';
const SWAP = 'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, uint112 reserve0, uint112 reserve1, address indexed to)';

const EXCLUDED_POOLS = new Set([
    '0x09922e1c707a3e0748c883e6a87efb38e02168a8',
    '0x3f4f9b467e882594548cce8b3edfe45dee3ce8a8',
    '0xeaa6b017c5217103bcf567826e1928bfdca328a8',
]);

const fetch = async (options: FetchOptions) => {
    const dailyVolume = options.createBalances();
    const dailyFees = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const { factories: targets, fromBlock } = chainConfig[options.chain];
    const deployed = await options.getLogs({ targets, eventAbi: POOL_DEPLOYED, fromBlock, cacheInCloud: true });
    const configs = await options.getLogs({ targets, eventAbi: POOL_CONFIG, fromBlock, cacheInCloud: true });
    const paramsByPool = Object.fromEntries(configs.map((log) => [log.pool.toLowerCase(), log.params]));

    const pools = deployed.filter((log) => !EXCLUDED_POOLS.has(log.pool.toLowerCase()));
    if (pools.length) {
        // EulerSwap's Swap event is rare, so one topic scan is faster than a query over every pool
        const swapLogs = await getPairLogs({ getLogs: options.getLogs, pairIds: pools.map((log) => log.pool), eventAbi: SWAP, scanLogsByTopic: true });
        swapLogs.forEach((swaps: any[], i: number) => {
            const { pool, asset0, asset1 } = pools[i];
            const { fee, protocolFee } = paramsByPool[pool.toLowerCase()];
            const feeRate = Number(fee) / 1e18;
            const protocolFeeRate = Number(protocolFee) / 1e18;
            for (const { amount0In, amount1In } of swaps) {
                const [token, amountIn] = amount0In > 0n ? [asset0, Number(amount0In)] : [asset1, Number(amount1In)];
                const grossIn = amountIn / (1 - feeRate);
                dailyVolume.add(token, amountIn);
                dailyFees.add(token, grossIn * feeRate, METRIC.SWAP_FEES);
                dailyProtocolRevenue.add(token, grossIn * protocolFeeRate, 'Swap Fees To Protocol');
                dailySupplySideRevenue.add(token, grossIn * (feeRate - protocolFeeRate), 'Swap Fees To LPs');
            }
        });
    }

    return {
        dailyVolume,
        dailyFees,
        dailyRevenue: dailyProtocolRevenue,
        dailyProtocolRevenue,
        dailySupplySideRevenue
    }
}

const methodology = {
    Volume: 'Tokens traders sold into EulerSwap v1 pools.',
    Fees: 'Swap fee paid by users.',
    Revenue: 'Fees collected by the protocol.',
    ProtocolRevenue: 'Fees collected by the protocol.',
    SupplySideRevenue: 'Liquidity providers revenue.',
}

const protocolBreakdown = { 'Swap Fees To Protocol': 'The part of each pool\'s swap fee set aside for the protocol.' };

const breakdownMethodology = {
    Fees: { [METRIC.SWAP_FEES]: 'Swap fees paid by traders, at the rate set for each pool.' },
    Revenue: protocolBreakdown,
    ProtocolRevenue: protocolBreakdown,
    SupplySideRevenue: { 'Swap Fees To LPs': 'Swap fees kept by the pool\'s liquidity provider.' },
}

const adapter: Adapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: chainConfig,
    methodology,
    breakdownMethodology,
    doublecounted: true,
}

export default adapter;
