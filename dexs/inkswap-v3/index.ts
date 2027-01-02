import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addUp, breakdownMethodology, getBribes, getGauges, getShare, Swap } from "../inkswap-v2/utils";

// https://inkswap.org/docs/contracts
const FACTORY = "0xAFeB066273E493552Ae422d0BBfeBE9EA96069ab";
const FACTORY_BLOCK = 65310420;

const poolCreatedEvent = "event PoolCreated(address indexed token0, address indexed token1, int24 indexed tickSpacing, address pool)";
const swapEvent = "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)";
// Sent when the gauge takes the fees that wait for it in the pool
const collectFeesEvent = "event CollectFees(address indexed recipient, uint128 amount0, uint128 amount1)";
// Fees that wait for the gauge: those of the staked liquidity, and the part taken on the unstaked one
const gaugeFeesAbi = "function gaugeFees() view returns (uint128 token0, uint128 token1)";

const fetch = async (options: FetchOptions) => {
  const { api, fromApi, getLogs } = options;
  const swaps: Swap[] = [];

  const pools = await getLogs({ target: FACTORY, fromBlock: FACTORY_BLOCK, eventAbi: poolCreatedEvent, cacheInCloud: true });

  if (pools.length) {
    const targets = pools.map(({ pool }) => pool);
    const fees = await api.multiCall({ abi: "uint24:fee", calls: targets });
    // A pool created during the period does not exist at its start, and nothing waited in it
    const waitingBefore = await fromApi.multiCall({ abi: gaugeFeesAbi, calls: targets, permitFailure: true });
    const waitingAfter = await api.multiCall({ abi: gaugeFeesAbi, calls: targets });
    const swapLogs = await getLogs({ targets, eventAbi: swapEvent, flatten: false });
    const collectLogs = await getLogs({ targets, eventAbi: collectFeesEvent, flatten: false });

    pools.forEach(({ token0, token1 }, i) => {
      const feeRate = Number(fees[i]) / 1e6;
      // The fee is taken from the token that comes in, which has the positive amount
      const votersShare = [0, 1].map((side) => {
        const paid = swapLogs[i].reduce((total: number, log: any) => total + Math.max(Number(log[`amount${side}`]), 0), 0) * feeRate;
        const collected = collectLogs[i].reduce((total: number, log: any) => total + Number(log[`amount${side}`]), 0);
        return getShare(Number(waitingAfter[i][`token${side}`]) - Number(waitingBefore[i]?.[`token${side}`] ?? 0) + collected, paid);
      });
      swapLogs[i].forEach((log: any) => swaps.push({
        token0,
        token1,
        amount0: Math.abs(Number(log.amount0)),
        amount1: Math.abs(Number(log.amount1)),
        feeRate,
        votersShare: votersShare[Number(log.amount0) > 0 ? 0 : 1],
      }));
    });
  }

  return addUp(options, swaps, await getBribes(options, await getGauges(options, FACTORY)));
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2027-01-01",
  methodology: {
    Volume: "Volume of every InkSwap V3 (concentrated liquidity) pool, counted once per swap.",
    Fees: "Fees paid by traders, at the fee of each pool, plus the bribes deposited for the voters.",
    UserFees: "Fees paid by traders on every swap. Bribes are not paid by traders and are left out.",
    Revenue: "Swap fees of the liquidity staked in gauges, 10% of the other swap fees in the pools that have a gauge, and bribes. All of it goes to the INKS lockers who vote, InkSwap keeps nothing.",
    HoldersRevenue: "Swap fees of the liquidity staked in gauges, 10% of the other swap fees in the pools that have a gauge, and bribes, for the INKS lockers who vote.",
    SupplySideRevenue: "Swap fees of the liquidity that is not staked, kept by its providers, after the 10% that goes to the voters in the pools that have a gauge.",
  },
  breakdownMethodology,
};

export default adapter;
