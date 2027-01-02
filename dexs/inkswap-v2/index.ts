import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addUp, breakdownMethodology, Gauge, getBribes, getGauges, getShare, Swap } from "./utils";

// https://inkswap.org/docs/contracts
const FACTORY = "0xC6d38651266a8C589D595477ef3C1eE91Cea9143";
const FACTORY_BLOCK = 65310370;

const poolCreatedEvent = "event PoolCreated(address indexed token0, address indexed token1, bool indexed stable, address pool, uint256)";
const swapEvent = "event Swap(address indexed sender, address indexed to, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out)";
// Sent by the pool on every swap, with the exact fee it took from the token that came in
const feesEvent = "event Fees(address indexed sender, uint256 amount0, uint256 amount1)";
// Sent when someone takes the fees of the liquidity they hold, which is what the gauge does for the voters
const claimEvent = "event Claim(address indexed sender, address indexed recipient, uint256 amount0, uint256 amount1)";

const sum = (logs: any[], key: string): number => logs.reduce((total, log) => total + Number(log[key]), 0);

// Fees that each gauge has earned and not taken yet, as the pool counts them: claimable + balance * (index - supplyIndex) / 1e18
const getWaiting = async (api: FetchOptions["api"], gauges: Gauge[], permitFailure = false) => {
  const calls = gauges.map(({ pool, gauge }) => ({ target: pool, params: gauge }));
  const balances = await api.multiCall({ abi: "erc20:balanceOf", calls, permitFailure });
  const waiting: number[][] = gauges.map(() => []);
  for (const side of [0, 1]) {
    const indexes = await api.multiCall({ abi: `uint256:index${side}`, calls: gauges.map(({ pool }) => pool), permitFailure });
    const supplyIndexes = await api.multiCall({ abi: `function supplyIndex${side}(address) view returns (uint256)`, calls, permitFailure });
    const claimables = await api.multiCall({ abi: `function claimable${side}(address) view returns (uint256)`, calls, permitFailure });
    waiting.forEach((sides, i) => sides.push(Number(
      BigInt(claimables[i] ?? 0) + BigInt(balances[i] ?? 0) * (BigInt(indexes[i] ?? 0) - BigInt(supplyIndexes[i] ?? 0)) / 10n ** 18n
    )));
  }
  return waiting;
};

const fetch = async (options: FetchOptions) => {
  const { api, fromApi, getLogs } = options;
  const swaps: Swap[] = [];

  const pools = await getLogs({ target: FACTORY, fromBlock: FACTORY_BLOCK, eventAbi: poolCreatedEvent, cacheInCloud: true });
  const gauges = await getGauges(options, FACTORY);

  if (pools.length) {
    // A pool created during the period does not exist at its start, and nothing waited in it
    const waitingBefore = await getWaiting(fromApi, gauges, true);
    const waitingAfter = await getWaiting(api, gauges);
    const targets = pools.map(({ pool }) => pool);
    const swapLogs = await getLogs({ targets, eventAbi: swapEvent, flatten: false });
    const feeLogs = await getLogs({ targets, eventAbi: feesEvent, flatten: false });
    const claimLogs = await getLogs({ targets, eventAbi: claimEvent, flatten: false });

    pools.forEach(({ token0, token1, pool }, i) => {
      const g = gauges.findIndex((gauge) => gauge.pool === pool.toLowerCase());
      const [side0, side1] = [0, 1].map((side) => {
        const paid = sum(feeLogs[i], `amount${side}`);
        const claimed = sum(claimLogs[i].filter((log: any) => log.sender.toLowerCase() === gauges[g]?.gauge), `amount${side}`);
        return {
          feeRate: paid / sum(swapLogs[i], `amount${side}In`),
          votersShare: g < 0 ? 0 : getShare(waitingAfter[g][side] - waitingBefore[g][side] + claimed, paid),
        };
      });
      swapLogs[i].forEach((log: any) => swaps.push({
        token0,
        token1,
        amount0: Number(log.amount0In) + Number(log.amount0Out),
        amount1: Number(log.amount1In) + Number(log.amount1Out),
        ...(Number(log.amount0In) > 0 ? side0 : side1),
      }));
    });
  }

  return addUp(options, swaps, await getBribes(options, gauges));
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2027-01-01",
  methodology: {
    Volume: "Volume of every InkSwap V2 pool, stable and volatile, counted once per swap.",
    Fees: "Fees paid by traders, read from the Fees event that the pool sends on every swap (by default 0.05% in a stable pool and 0.30% in a volatile one), plus the bribes deposited for the voters.",
    UserFees: "Fees paid by traders on every swap. Bribes are not paid by traders and are left out.",
    Revenue: "Swap fees of the liquidity staked in gauges, plus bribes. All of it goes to the INKS lockers who vote, InkSwap keeps nothing.",
    HoldersRevenue: "Swap fees of the liquidity staked in gauges, plus bribes, for the INKS lockers who vote.",
    SupplySideRevenue: "Swap fees of the liquidity that is not staked, kept by its providers.",
  },
  breakdownMethodology,
};

export default adapter;
