import { ChainBlocks, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

const event_swap = 'event Swap(address indexed sender,address indexed to,uint24 id,bytes32 amountsIn,bytes32 amountsOut,uint24 volatilityAccumulator,bytes32 totalFees,bytes32 protocolFees)';
const FACTORY_ADDRESS = '0x8597db3ba8de6baadeda8cba4dac653e24a0e57b';

const EXPLOIT_SWAPS = [
	{ chain: CHAIN.BASE, pair: '0x14ec8e1c2e57b2540841fd2c1d987cf611bc165d', fromBlock: 75085409, toBlock: 75264121, reason: '2026-12-25 swap loops drained the USDbC/USDC pair by triggering its LP rebalances mid-tx, $13.7M through ~$6k reserves' },
]

const isExploitSwap = (chain: string, pair: string, block: number) => EXPLOIT_SWAPS.some((exploit) =>
	exploit.chain === chain && exploit.pair === pair.toLowerCase() && block >= exploit.fromBlock && block <= exploit.toBlock)

type TABI = {
	[k: string]: string;
}
const ABIs: TABI = {
	"getNumberOfLBPairs": "uint256:getNumberOfLBPairs",
	"getLBPairAtIndex": "function getLBPairAtIndex(uint256 index) view returns (address lbPair)"
}

const fetch: any = async ({ getLogs, api, chain, createBalances }: FetchOptions) => {
	const dailyVolume = createBalances();
	const lpTokens = await api.fetchList({ lengthAbi: ABIs.getNumberOfLBPairs, itemAbi: ABIs.getLBPairAtIndex, target: FACTORY_ADDRESS })

	const [tokens0, tokens1] = await Promise.all(['address:getTokenX', 'address:getTokenY'].map((abi: string) => api.multiCall({ abi, calls: lpTokens, })));

	const logs: any[][] = await getLogs({
		targets: lpTokens,
		flatten: false,
		eventAbi: event_swap,
		onlyArgs: false,
	}) as any;

	logs.forEach((logs: any[], index: number) => {
		const token0 = tokens0[index];
		const token1 = tokens1[index];
		logs.forEach(({ args: log, blockNumber }: any) => {
			if (isExploitSwap(chain, lpTokens[index], blockNumber)) return;
			const amountInX = Number('0x' + '0'.repeat(32) + log.amountsOut.replace('0x', '').slice(0, 32))
			const amountInY = Number('0x' + '0'.repeat(32) + log.amountsOut.replace('0x', '').slice(32, 64))
			dailyVolume.add(token1, amountInX);
			dailyVolume.add(token0, amountInY);
		})
	})

	return { dailyVolume, };
}

const adapter: SimpleAdapter = {
	version: 2,
	pullHourly: true,
	fetch,
	chains: [
		[CHAIN.FANTOM, { start: '2023-04-10' }],
		[CHAIN.ARBITRUM, { start: '2023-06-11' }],
		[CHAIN.BASE, { start: '2023-08-09' }],
	]
};

export default adapter;
