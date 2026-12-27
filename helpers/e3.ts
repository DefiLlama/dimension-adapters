import { CHAIN } from "./chains";

const EXPLOIT_SWAPS = [
	{ chain: CHAIN.BASE, pair: '0x14ec8e1c2e57b2540841fd2c1d987cf611bc165d', fromBlock: 75085409, toBlock: 75264121, reason: '2026-12-25 swap loops drained the USDbC/USDC pair by triggering its LP rebalances mid-tx, $13.7M through ~$6k reserves' },
]

export const isExploitSwap = (chain: string, pair: string, block: number) => EXPLOIT_SWAPS.some((exploit) =>
	exploit.chain === chain && exploit.pair === pair.toLowerCase() && block >= exploit.fromBlock && block <= exploit.toBlock)
