import ADDRESSES from './coreAssets.json'
import { BaseAdapter, FetchOptions, IJSON, SimpleAdapter, } from "../adapters/types";
import { createFactoryExports } from "../factory/registry";
import { CHAIN } from "./chains";
import { filterPools2 } from './uniswap';
import { METRIC } from './metrics';

const TOPIC_Notify = 'event NotifyReward(address indexed from, address indexed reward, uint indexed epoch, uint amount)';
const INDEX_PRECISION = 10n ** 18n;

type TABI = {
  [k: string]: string;
}
const ABIs: TABI = {
  "allPairsLength": "uint256:allPairsLength",
  "allPairs": "function allPairs(uint256) view returns (address)"
}

const VOTER_ABI: TABI = {
  "length": "uint256:length",
  "pools": "function pools(uint256) view returns (address)",
  "gauges": "function gauges(address) view returns (address)",
  "bribes": "function bribes(address) view returns (address)"
}

const POOL_ABI: TABI = {
  "index0": "uint256:index0",
  "index1": "uint256:index1",
  "supplyIndex0": "function supplyIndex0(address) view returns (uint256)",
  "supplyIndex1": "function supplyIndex1(address) view returns (uint256)",
  "claimable0": "function claimable0(address) view returns (uint256)",
  "claimable1": "function claimable1(address) view returns (uint256)",
  "balanceOf": "function balanceOf(address) view returns (uint256)",
}

type GaugedPool = {
  pool: string;
  gauge: string;
  token0: string;
  token1: string;
}

function toBigInt(value: any) {
  return value === null || value === undefined ? 0n : BigInt(value.toString())
}

function clamp(value: bigint, min: bigint, max: bigint) {
  return value < min ? min : value > max ? max : value
}

// Fees accrued to the gauge as an LP of each pool up to the snapshot block, per token.
// The pool stores the fee index globally; pending fees are claimable + balance * index delta.
async function getGaugeAccrued(api: FetchOptions['api'], pools: GaugedPool[], allowMissing: boolean) {
  if (!pools.length) return []
  const poolCalls = pools.map(({ pool }) => pool)
  const gaugeCalls = pools.map(({ pool, gauge }) => ({ target: pool, params: [gauge] }))
  const [index0, index1, supplyIndex0, supplyIndex1, claimable0, claimable1, balances] = await Promise.all([
    api.multiCall({ abi: POOL_ABI.index0, calls: poolCalls, permitFailure: allowMissing }),
    api.multiCall({ abi: POOL_ABI.index1, calls: poolCalls, permitFailure: allowMissing }),
    api.multiCall({ abi: POOL_ABI.supplyIndex0, calls: gaugeCalls, permitFailure: allowMissing }),
    api.multiCall({ abi: POOL_ABI.supplyIndex1, calls: gaugeCalls, permitFailure: allowMissing }),
    api.multiCall({ abi: POOL_ABI.claimable0, calls: gaugeCalls, permitFailure: allowMissing }),
    api.multiCall({ abi: POOL_ABI.claimable1, calls: gaugeCalls, permitFailure: allowMissing }),
    api.multiCall({ abi: POOL_ABI.balanceOf, calls: gaugeCalls, permitFailure: allowMissing }),
  ])
  return pools.map((_, i) => {
    const balance = toBigInt(balances[i])
    const indexDelta0 = toBigInt(index0[i]) - toBigInt(supplyIndex0[i])
    const indexDelta1 = toBigInt(index1[i]) - toBigInt(supplyIndex1[i])
    return {
      accrued0: toBigInt(claimable0[i]) + (indexDelta0 > 0n ? balance * indexDelta0 / INDEX_PRECISION : 0n),
      accrued1: toBigInt(claimable1[i]) + (indexDelta1 > 0n ? balance * indexDelta1 / INDEX_PRECISION : 0n),
    }
  })
}

export function getFeesExport({ VOTER_ADDRESS, FACTORY_ADDRESS,  }: { VOTER_ADDRESS: string, FACTORY_ADDRESS: string, }) {
  return async (fetchOptions: FetchOptions) => {
    const { api, fromApi, getLogs, createBalances, } = fetchOptions

    const dailyFees = createBalances()
    const dailyRevenue = createBalances()

    let lpTokens = await api.fetchList({ lengthAbi: ABIs.allPairsLength, itemAbi: ABIs.allPairs, target: FACTORY_ADDRESS });

    let [token0s, token1s] = await Promise.all(
      ['address:token0', 'address:token1'].map((method) => api.multiCall({ abi: method, calls: lpTokens, }))
    );

    const res = await filterPools2({ fetchOptions, pairs: lpTokens, token0s, token1s })
    lpTokens = res.pairs
    token0s = res.token0s
    token1s = res.token1s


    const poolsGauges = await api.multiCall({ abi: VOTER_ABI.gauges, target: VOTER_ADDRESS, calls: lpTokens, });
    const gaugedPools = lpTokens
      .map((pool, index) => ({ pool, gauge: poolsGauges[index], token0: token0s[index], token1: token1s[index] }))
      .filter(({ gauge }) => gauge && gauge !== ADDRESSES.null);

    const voterGauges = gaugedPools.map(({ gauge }) => gauge);

    const voterBribes = voterGauges.length
      ? await api.multiCall({ abi: VOTER_ABI.bribes, target: VOTER_ADDRESS, calls: voterGauges, })
      : [];

    const [tradefeeLogs, bribeAndFeeLogs, accruedStart, accruedEnd] = await Promise.all([
      getLogs({
        targets: lpTokens,
        flatten: false,
        eventAbi: 'event Fees (address indexed sender, uint256 amount0, uint256 amount1)'
      }),
      voterBribes.length
        ? getLogs({ targets: voterBribes, eventAbi: TOPIC_Notify, flatten: false, })
        : Promise.resolve([]),
      getGaugeAccrued(fromApi, gaugedPools, true),
      getGaugeAccrued(api, gaugedPools, false),
    ]);

    const poolFees = new Map<string, { fee0: bigint; fee1: bigint }>();
    lpTokens.forEach((pool, index) => {
      let fee0 = 0n;
      let fee1 = 0n;
      for (const fees of tradefeeLogs[index]) {
        fee0 += toBigInt(fees.amount0);
        fee1 += toBigInt(fees.amount1);
      }
      poolFees.set(pool.toLowerCase(), { fee0, fee1 });
      if (fee0 > 0n) dailyFees.add(token0s[index], fee0, METRIC.SWAP_FEES);
      if (fee1 > 0n) dailyFees.add(token1s[index], fee1, METRIC.SWAP_FEES);
    });

    const claimedByPool = new Map<string, { claimed0: bigint; claimed1: bigint }>();
    bribeAndFeeLogs.forEach((logs: any[], index: number) => {
      const { pool, gauge, token0, token1 } = gaugedPools[index]
      const claimed = { claimed0: 0n, claimed1: 0n };
      for (const log of logs) {
        if (log.from.toLowerCase() !== gauge.toLowerCase()) {
          dailyFees.add(log.reward, log.amount, "Bribes from other protocols")
          dailyRevenue.add(log.reward, log.amount, "Bribes from other protocols")
        } else {
          // The gauge forwards claimed pair fees to voters. The accrual snapshots below
          // use these claims to align dailyRevenue with the swap-time dailyFees.
          const reward = log.reward.toLowerCase();
          if (reward === token0.toLowerCase()) claimed.claimed0 += toBigInt(log.amount);
          else if (reward === token1.toLowerCase()) claimed.claimed1 += toBigInt(log.amount);
        }
      }
      claimedByPool.set(pool.toLowerCase(), claimed);
    });

    gaugedPools.forEach(({ pool, token0, token1 }, index) => {
      const fees = poolFees.get(pool.toLowerCase());
      if (!fees) return;
      const claimed = claimedByPool.get(pool.toLowerCase()) ?? { claimed0: 0n, claimed1: 0n };
      const accrued0 = accruedEnd[index].accrued0 - accruedStart[index].accrued0 + claimed.claimed0;
      const accrued1 = accruedEnd[index].accrued1 - accruedStart[index].accrued1 + claimed.claimed1;
      // The per-LP fee index rounds down; keep the gauge share within the pool's fees.
      const revenue0 = clamp(accrued0, 0n, fees.fee0);
      const revenue1 = clamp(accrued1, 0n, fees.fee1);
      if (revenue0 > 0n) dailyRevenue.add(token0, revenue0, METRIC.SWAP_FEES);
      if (revenue1 > 0n) dailyRevenue.add(token1, revenue1, METRIC.SWAP_FEES);
    });

    return { dailyFees, dailyRevenue, dailyHoldersRevenue: dailyRevenue, };
  }
}

type SolidlyChainConfig = {
  voterAddress: string;
  factoryAddress: string;
  start?: string;
}

function solidlyFeesExports(config: IJSON<SolidlyChainConfig>, overrides?: Partial<SimpleAdapter>) {
  const exportObject: BaseAdapter = {}
  Object.entries(config).map(([chain, chainConfig]) => {
    exportObject[chain] = {
      fetch: getFeesExport({ VOTER_ADDRESS: chainConfig.voterAddress, FACTORY_ADDRESS: chainConfig.factoryAddress }),
      start: chainConfig.start,
    }
  })
  return { version: 2, adapter: exportObject, pullHourly: true, ...overrides } as SimpleAdapter
}

const solidlyEntries: Record<string, any> = {
  "equalizer-exchange": {
    [CHAIN.FANTOM]: { voterAddress: '0xE3D1A117dF7DCaC2eB0AC8219341bAd92f18dAC1', factoryAddress: '0xc6366EFD0AF1d09171fe0EBF32c7943BB310832a', start: '2022-12-09' },
    [CHAIN.SONIC]: { voterAddress: '0x17fa9dA6e01aD59513707F92033a6eb03CcB10B4', factoryAddress: '0xDDD9845Ba0D8f38d3045f804f67A1a8B9A528FcC', start: '2024-12-11' },
  },
  "Scale": {
    [CHAIN.BASE]: { voterAddress: '0x46ABb88Ae1F2a35eA559925D99Fdc5441b592687', factoryAddress: '0xEd8db60aCc29e14bC867a497D94ca6e3CeB5eC04', start: '2023-09-23' },
  },
}

const protocols = {} as any;
Object.entries(solidlyEntries).forEach(([protocolName, entry]: [string, any]) => {
  if (entry.chainConfig) {
    const { chainConfig, ...overrides } = entry
    protocols[protocolName] = solidlyFeesExports(chainConfig, overrides)
  } else {
    protocols[protocolName] = solidlyFeesExports(entry)
  }
})

export const { protocolList, getAdapter } = createFactoryExports(protocols);
