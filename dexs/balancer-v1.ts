import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const BFACTORY = '0x9424B1412450D0f8Fc2255FAf6046b98213B76Bd'
const BFACTORY_DEPLOY_BLOCK = 9562480

const abi = {
  LOG_NEW_POOL: 'event LOG_NEW_POOL(address indexed caller, address indexed pool)',
  LOG_SWAP: 'event LOG_SWAP(address indexed caller, address indexed tokenIn, address indexed tokenOut, uint256 tokenAmountIn, uint256 tokenAmountOut)',
  getSwapFee: 'uint256:getSwapFee',
}

// Dust pools get manipulated: WETH-AKITA and DAI-YELD pools recorded ~$100M/day of
// fake value when priced off pool spot prices. So a swap is counted only when one
// side is a trusted numeraire, valued by that side's real amount and market price.
// The fee is charged on tokenIn at the pool's swapFee fraction (1e18 = 100%).
const NUMERAIRES = new Set([
  ADDRESSES.ethereum.WETH, // WETH
  ADDRESSES.ethereum.DAI, // DAI
  ADDRESSES.ethereum.USDC, // USDC
  ADDRESSES.ethereum.USDT, // USDT
  ADDRESSES.ethereum.WBTC, // WBTC
  '0xba100000625a3754423978a60c9317c58a424e3d', // BAL
])

const LABELS = {
  SwapFees: 'Token Swap Fees',
  SwapFeesToLPs: 'Token Swap Fees To LPs',
}

// Exploit loops on dust pools by EOA 0x2635cee5 (2026-12-16..18)
const EXPLOIT_TXS = new Set([
  '0x9f624c3a9d692114935dc9c7e34486be2371a91f2b6662204bcc49fc7ab469a6',
  '0xf4ec6e4e4fc8187f8d20987767464ff35933477e863fa3e6bcd1d0b93523e2c7',
  '0x2f5577fc46f636787119fa0c6ae0f15d2fc37963d0ceafe5cc894e7161b3db14',
  '0x0c31a3322ed0fd85fb9d77082077f17ee74916101e170e606f3068c809849c52',
  '0x6da3f58919ceb17689e3ed90ccbcbfeb2c8f5a0daea832aa7a501c598f97e140',
  '0xf688cb16f24932c5dd8e2252dc95abe754ce33835041fb49111a9f3a6c5d189e',
  '0xca5c4727c720599146311a2e3d12190f79d27048254ee465403a314e966fbcda',
  '0x1c126c743b977675c00a17d596467a5a7feba95d574c14ece39cd70a35b6c5fd',
  '0x8dbbc8d6beb68519e5d72832df81afd97bd1834d6ce098869bf558cf619f11d1',
  '0xfcdc88cdf55c7aeab86adf62ff9650636220f97669bfeaa43338a30ac51022c5',
])

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const { getLogs, createBalances, api } = options
  const dailyVolume = createBalances();
  const dailyFees = createBalances();

  const poolLogs = await getLogs({ target: BFACTORY, eventAbi: abi.LOG_NEW_POOL, fromBlock: BFACTORY_DEPLOY_BLOCK, cacheInCloud: true })
  const pools = new Set<string>(poolLogs.map((log: any) => log.pool.toLowerCase()))

  const allLogs = await getLogs({ eventAbi: abi.LOG_SWAP, noTarget: true, entireLog: true, parseLog: true })
  const swaps = allLogs
    .filter((log: any) => pools.has((log.address ?? log.source).toLowerCase()))
    .map((log: any) => ({
      pool: (log.address ?? log.source).toLowerCase(),
      tx: log.transactionHash.toLowerCase(),
      tokenIn: log.parsedLog.args.tokenIn.toLowerCase(),
      tokenOut: log.parsedLog.args.tokenOut.toLowerCase(),
      amountIn: log.parsedLog.args.tokenAmountIn,
      amountOut: log.parsedLog.args.tokenAmountOut,
    }))
    .filter((swap) => !EXPLOIT_TXS.has(swap.tx))

  // Wash loops execute both directions of the same pool inside one transaction
  // (hundreds of micro round trips per tx, netting to ~zero) - drop every swap of
  // a (tx, pool) group that traded both directions. Real arbitrage cycles route
  // through different pools and are unaffected.
  const txPoolDirections: { [key: string]: Set<string> } = {};
  for (const swap of swaps) {
    const key = `${swap.tx}-${swap.pool}`
    if (!txPoolDirections[key]) txPoolDirections[key] = new Set();
    txPoolDirections[key].add(`${swap.tokenIn}->${swap.tokenOut}`);
  }
  const cleanSwaps = swaps.filter((swap) => !txPoolDirections[`${swap.tx}-${swap.pool}`].has(`${swap.tokenOut}->${swap.tokenIn}`))

  const activePools = [...new Set(cleanSwaps.map((swap) => swap.pool))]
  const swapFees = await api.multiCall({ abi: abi.getSwapFee, calls: activePools, permitFailure: true })
  const swapFeeByPool: { [pool: string]: number } = {}
  activePools.forEach((pool, i) => { swapFeeByPool[pool] = Number(swapFees[i] ?? 0) / 1e18 })

  for (const swap of cleanSwaps) {
    const swapFee = swapFeeByPool[swap.pool]
    if (NUMERAIRES.has(swap.tokenIn)) {
      dailyVolume.add(swap.tokenIn, swap.amountIn)
      if (swapFee > 0 && swapFee < 1)
        dailyFees.add(swap.tokenIn, Number(swap.amountIn) * swapFee, LABELS.SwapFees)
    } else if (NUMERAIRES.has(swap.tokenOut)) {
      dailyVolume.add(swap.tokenOut, swap.amountOut)
      // fee was taken on tokenIn; tokenOut is a post-fee amount, so gross it up
      if (swapFee > 0 && swapFee < 1)
        dailyFees.add(swap.tokenOut, Number(swap.amountOut) * swapFee / (1 - swapFee), LABELS.SwapFees)
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: "0",
    dailyProtocolRevenue: "0",
    dailySupplySideRevenue: dailyFees.clone(1, LABELS.SwapFeesToLPs),
  }
};

const methodology = {
  Volume: "Value of swaps in Balancer V1 pools, counted on the side that is WETH, DAI, USDC, USDT, WBTC or BAL; swaps between two other tokens and wash trades are not counted",
  UserFees: "Trading fees paid by users, set per pool by the pool creator (0.0001% to 10%)",
  Fees: "Swap fees paid by traders on the counted swaps, at each pool's own swap fee",
  Revenue: "Balancer V1 takes no protocol fee, so protocol revenue is zero",
  ProtocolRevenue: "Balancer V1 takes no protocol fee, so protocol revenue is zero",
  SupplySideRevenue: "All swap fees are distributed to pool liquidity providers",
}

const breakdownMethodology = {
  UserFees: {
    [LABELS.SwapFees]: "Swap fees paid by users on each trade",
  },
  Fees: {
    [LABELS.SwapFees]: "Swap fees paid by traders on the counted swaps, at each pool's own swap fee",
  },
  SupplySideRevenue: {
    [LABELS.SwapFeesToLPs]: "100% of swap fees are distributed to pool liquidity providers",
  },
}

const adapter: SimpleAdapter = {
  methodology,
  breakdownMethodology,
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch,
      start: '2020-02-27',
    },
  },
};

export default adapter;
