import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// https://docs.uniswap.org/contracts/v4/deployments
const POOL_MANAGER = "0x000000000004444c5dc75cB358380D2e3dE08A90";
const SWAP_EVENT = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
// Uniswap v4 fees are in hundredths of a basis point.
const FEE_DENOMINATOR = 1_000_000n;

// v4 pool ids: keccak256 of each hook's getPoolKey(). Tokens are currency0, currency1.
const POOLS = [
  { // USDC / USDrf, hook 0x78D792eA0c1e125839ce12163c4D1FDf0158fAc8
    id: "0xd3c89efda32cf1d31bebfe08f695783158fa7b78edc50172a804d87a7920367b",
    tokens: ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "0xD75647217206052F6090678905026AA374431563"],
  },
  { // sUSDrf / USDrf, hook 0xFd1A7b704f5283Cc187Cd408fb57Da630B3a3AC8
    id: "0xf3502b8454e7a704d93c363c292788f03d6b976a0a12db8f706394f2ab2fefcf",
    tokens: ["0x8f4507d315acf966Fe21F9f4feE4F7e1A6d4c400", "0xD75647217206052F6090678905026AA374431563"],
  },
];

const SWAP_FEES_TO_LPS = "Swap Fees To LPs";

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  for (const { id, tokens } of POOLS) {
    const logs = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP_EVENT, topics: [SWAP_TOPIC, id] });
    for (const { amount0, amount1, fee } of logs) {
      // The swapper's side: negative is what they paid in, fee included. A buy the hook mints before the swap is
      // left out of the log, so it is neither volume nor fee.
      const side = amount0 < 0n ? 0 : amount1 < 0n ? 1 : null;
      if (side === null) continue;
      const amountIn = -BigInt(side === 0 ? amount0 : amount1);
      dailyVolume.add(tokens[side], amountIn);
      dailyFees.add(tokens[side], (amountIn * BigInt(fee)) / FEE_DENOMINATOR, METRIC.SWAP_FEES);
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: 0,
    dailySupplySideRevenue: dailyFees.clone(1, SWAP_FEES_TO_LPS),
  };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-11-26",
  doublecounted: true,
  methodology: {
    Volume: "The input amount of every swap in the two Uniswap v4 hook pools, from the PoolManager's Swap events.",
    Fees: "Each swap's input amount times the fee in its Swap event.",
    UserFees: "Swappers pay all of the swap fee.",
    Revenue: "None: the protocol takes no cut.",
    SupplySideRevenue: "All swap fees go to the pool's treasury, which backs every LP share.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.SWAP_FEES]: "Fee paid on each swap in the USDrf/USDC and sUSDrf/USDrf pools." },
    UserFees: { [METRIC.SWAP_FEES]: "Fee paid on each swap in the USDrf/USDC and sUSDrf/USDrf pools." },
    SupplySideRevenue: { [SWAP_FEES_TO_LPS]: "All swap fees, paid into the pool's treasury for LP holders." },
  },
};

export default adapter;
