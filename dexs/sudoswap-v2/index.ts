import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPairLogs } from "../../helpers/uniswap";

// LSSVMPairFactory of sudoswap v2 per chain, https://github.com/sudoswap/lssvm2
const chainConfig: Record<string, { factory: string, fromBlock: number, start: string }> = {
    [CHAIN.ETHEREUM]: { factory: "0xa020d57ab0448ef74115c112d18a9c231cc86000", fromBlock: 17320011, start: "2023-05-22" },
    [CHAIN.ARBITRUM]: { factory: "0x4f1627be4c72aeb9565d4c751550c4d262a96b51", fromBlock: 168887410, start: "2024-01-20" },
    [CHAIN.BASE]: { factory: "0x605145d263482684590f630e9e581b21e4938eb8", fromBlock: 7784948, start: "2023-11-01" },
}

const pairCreatedEvents = [
    "event NewERC721Pair(address indexed poolAddress, uint256[] initialIds)",
    "event NewERC1155Pair(address indexed poolAddress, uint256 initialBalance)",
];

// amountIn is what a buyer paid and amountOut what a seller received
const swapEvents = [
    "event SwapNFTOutPair(uint256 amountIn, uint256[] ids)",
    "event SwapNFTOutPair(uint256 amountIn, uint256 numNFTs)",
    "event SwapNFTInPair(uint256 amountOut, uint256[] ids)",
    "event SwapNFTInPair(uint256 amountOut, uint256 numNFTs)",
];
// pairs on Arbitrum and Base also log the royalty paid
const swapEventsWithRoyalty = swapEvents.map((event) => event.replace(")", ", uint256 royalty)"));

const fetch = async (options: FetchOptions) => {
    const dailyVolume = options.createBalances();
    const { factory, fromBlock } = chainConfig[options.chain];

    const pairs: string[] = [];
    for (const eventAbi of pairCreatedEvents) {
        const logs = await options.getLogs({ target: factory, eventAbi, fromBlock, cacheInCloud: true });
        logs.forEach((log) => pairs.push(log.poolAddress));
    }
    if (!pairs.length) return { dailyVolume };

    const amountsByPair: Record<string, bigint> = {};
    for (const eventAbi of options.chain === CHAIN.ETHEREUM ? swapEvents : swapEventsWithRoyalty) {
        // swaps are rare: one topic scan takes about a second, a query over the 1,000+ pairs more than a minute
        const logs = await getPairLogs({ getLogs: options.getLogs, pairIds: pairs, eventAbi, scanLogsByTopic: true });
        logs.forEach((swaps: any[], i: number) => swaps.forEach((swap) => {
            amountsByPair[pairs[i]] = (amountsByPair[pairs[i]] ?? 0n) + BigInt(swap.amountIn ?? swap.amountOut);
        }));
    }

    // pairVariant: 0 = ERC721/ETH, 1 = ERC721/ERC20, 2 = ERC1155/ETH, 3 = ERC1155/ERC20
    const tradedPairs = Object.keys(amountsByPair);
    const variants = await options.api.multiCall({ abi: "uint8:pairVariant", calls: tradedPairs });
    const erc20Pairs = tradedPairs.filter((_, i) => Number(variants[i]) % 2 === 1);
    const tokens = await options.api.multiCall({ abi: "address:token", calls: erc20Pairs });

    tradedPairs.forEach((pair) => {
        const token = tokens[erc20Pairs.indexOf(pair)];
        if (token) dailyVolume.add(token, amountsByPair[pair]);
        else dailyVolume.addGasToken(amountsByPair[pair]);
    });

    return { dailyVolume };
};

const adapter: SimpleAdapter = {
    fetch,
    version: 2,
    pullHourly: true,
    adapter: chainConfig,
    methodology: {
        Volume: "What buyers paid and sellers received for NFTs traded in sudoswap v2 pools.",
    },
};

export default adapter;
