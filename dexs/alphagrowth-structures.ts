import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// https://docs.uniswap.org/contracts/v4/deployments
const POOL_MANAGER = "0x000000000004444c5dc75cB358380D2e3dE08A90";
const SWAP_EVENT = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
// Uniswap v4 fees are in hundredths of a basis point.
const FEE_DENOMINATOR = 1e6;

const USDRF = "0xD75647217206052F6090678905026AA374431563";

// v4 pool ids: keccak256 of each hook's getPoolKey().
const POOLS: Record<string, { token: string; amountKey: string }> = {
  // USDC/USDrf, hook 0x78D792eA0c1e125839ce12163c4D1FDf0158fAc8
  "0xd3c89efda32cf1d31bebfe08f695783158fa7b78edc50172a804d87a7920367b": { token: ADDRESSES.ethereum.USDC, amountKey: "amount0" },
  // sUSDrf/USDrf, hook 0xFd1A7b704f5283Cc187Cd408fb57Da630B3a3AC8
  "0xf3502b8454e7a704d93c363c292788f03d6b976a0a12db8f706394f2ab2fefcf": { token: USDRF, amountKey: "amount1" },
};

const SWAP_FEES_TO_LPS = "Swap Fees To LPs";

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP_EVENT, topics: [SWAP_TOPIC, Object.keys(POOLS)] as any });
  for (const swap of swaps) {
    const { token, amountKey } = POOLS[swap.id.toLowerCase()];
    const amount = Math.abs(Number(swap[amountKey]));
    dailyVolume.add(token, amount);
    dailyFees.add(token, (amount * Number(swap.fee)) / FEE_DENOMINATOR, METRIC.SWAP_FEES);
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
    Volume: "Swap volume of the USDC/USDrf and sUSDrf/USDrf Uniswap v4 hook pools, counted on the USDC side and the USDrf side respectively. Excludes buys filled by minting USDrf or staking into sUSDrf, which do not trade against the pools.",
    Fees: "Swap fees paid by traders in the two pools, at the fee rate recorded for each swap.",
    UserFees: "Swappers pay all of the swap fee.",
    Revenue: "None: the protocol takes no cut.",
    SupplySideRevenue: "All swap fees go to the pool's treasury, which backs every LP share.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.SWAP_FEES]: "Fee paid on each swap in the USDC/USDrf and sUSDrf/USDrf pools." },
    UserFees: { [METRIC.SWAP_FEES]: "Fee paid on each swap in the USDC/USDrf and sUSDrf/USDrf pools." },
    SupplySideRevenue: { [SWAP_FEES_TO_LPS]: "All swap fees, paid into the pool's treasury for LP holders." },
  },
};

export default adapter;
