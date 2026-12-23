import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// https://docs.uniswap.org/contracts/v4/deployments
const POOL_MANAGER = "0x000000000004444c5dc75cB358380D2e3dE08A90";
const STATE_VIEW = "0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227";
const SWAP_EVENT = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
// Uniswap v4 fees are in hundredths of a basis point.
const FEE_DENOMINATOR = 1_000_000n;
const Q192 = 2n ** 192n;

const USDC = ADDRESSES.ethereum.USDC;
// sUSDrf is an ERC-4626 vault over USDrf; both have 6 decimals, like USDC.
const SUSDRF = "0x8f4507d315acf966Fe21F9f4feE4F7e1A6d4c400";

// v4 pool ids: keccak256 of each hook's getPoolKey().
// currency0 USDC, currency1 USDrf; hook 0x78D792eA0c1e125839ce12163c4D1FDf0158fAc8
const POOL_USDC_USDRF = "0xd3c89efda32cf1d31bebfe08f695783158fa7b78edc50172a804d87a7920367b";
// currency0 sUSDrf, currency1 USDrf; hook 0xFd1A7b704f5283Cc187Cd408fb57Da630B3a3AC8
const POOL_SUSDRF_USDRF = "0xf3502b8454e7a704d93c363c292788f03d6b976a0a12db8f706394f2ab2fefcf";

const SWAP_FEES_TO_LPS = "Swap Fees To LPs";

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  // sUSDrf has no price and USDrf has no price history, so swaps are valued in USDC using the USDC/USDrf pool price
  // and sUSDrf's ERC-4626 rate at the window's end.
  const { sqrtPriceX96 } = await options.toApi.call({ target: STATE_VIEW, params: [POOL_USDC_USDRF], abi: "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)" });
  const usdrfPerSusdrf = BigInt(await options.toApi.call({ target: SUSDRF, params: [1_000_000], abi: "function convertToAssets(uint256) view returns (uint256)" }));
  const usdrfToUsdc = (usdrf: bigint) => (usdrf * Q192) / (BigInt(sqrtPriceX96) ** 2n);

  // The swapper's side: negative is what they paid in, fee included. A buy the hook mints before the swap is left out
  // of the log, so it is neither volume nor fee.
  const add = (usdcIn: bigint, fee: bigint) => {
    dailyVolume.add(USDC, usdcIn);
    dailyFees.add(USDC, (usdcIn * fee) / FEE_DENOMINATOR, METRIC.SWAP_FEES);
  };

  const usdcPool = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP_EVENT, topics: [SWAP_TOPIC, POOL_USDC_USDRF] });
  for (const { amount0, amount1, fee } of usdcPool) {
    const [a0, a1, f] = [BigInt(amount0), BigInt(amount1), BigInt(fee)];
    // USDC in: its amount. USDrf in: the USDC paid out, grossed up by the fee taken from the input.
    if (a0 < 0n) add(-a0, f);
    else if (a1 < 0n) add((a0 * FEE_DENOMINATOR) / (FEE_DENOMINATOR - f), f);
  }

  const susdrfPool = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP_EVENT, topics: [SWAP_TOPIC, POOL_SUSDRF_USDRF] });
  for (const { amount0, amount1, fee } of susdrfPool) {
    const [a0, a1, f] = [BigInt(amount0), BigInt(amount1), BigInt(fee)];
    if (a0 < 0n) add(usdrfToUsdc((-a0 * usdrfPerSusdrf) / 1_000_000n), f);
    else if (a1 < 0n) add(usdrfToUsdc(-a1), f);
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
    Volume: "The input amount of every swap in the two Uniswap v4 hook pools, from the PoolManager's Swap events, valued in USDC. Excludes buys filled by minting USDrf or staking into sUSDrf, which do not trade against the pools.",
    Fees: "Each swap's input amount times the fee in its Swap event.",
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
