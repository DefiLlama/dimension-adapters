import { Adapter, FetchOptions, FetchResultV2 } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const methodology = {
  Fees: 'Total swap fees paid by users from yETH pool',
  SupplySideRevenue: 'Total fees are distributed to liquidity providers',
  Revenue: 'The amount of fees go Yearn treasury',
  ProtocolRevenue: 'The amount of fees go Yearn treasury',
}

const yETHPools: Array<string> = [
  '0x2cced4ffa804adbe1269cdfc22d7904471abde63',
  '0x0ca1bd1301191576bea9b9afcfd4649dd1ba6822',
  '0xCcd04073f4BdC4510927ea9Ba350875C3c65BF81',
]

const SwapFeesRate = 0.0003 // 0.03%

const ContractAbis = {
  assets: 'function assets(uint256) view returns (address)',
  SwapEvent: 'event Swap(address indexed account, address receiver, uint256 indexed asset_in, uint256 indexed asset_out, uint256 amount_in, uint256 amount_out)',
}

const CoinIndexs: Array<number> = []
for (let i = 0; i < 20; i++) {
  CoinIndexs.push(i)
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances()

  const swapEventsByPool = await options.getLogs({
    eventAbi: ContractAbis.SwapEvent,
    targets: yETHPools,
    flatten: false,
  })

  const activePools = yETHPools.filter((_, i) => swapEventsByPool[i].length > 0)
  if (activePools.length) {
    const assetCalls = activePools.flatMap((pool) => CoinIndexs.map((idx) => ({ target: pool, params: [idx] })))
    const allAssets: Array<string> = await options.api.multiCall({
      abi: ContractAbis.assets,
      calls: assetCalls,
      permitFailure: true,
    })
    const assetsByPool = new Map<string, Array<string>>()
    activePools.forEach((pool, i) => {
      assetsByPool.set(pool, allAssets.slice(i * CoinIndexs.length, (i + 1) * CoinIndexs.length))
    })

    yETHPools.forEach((pool, i) => {
      const assets = assetsByPool.get(pool)
      if (!assets) return
      for (const event of swapEventsByPool[i]) {
        const assetIn = assets[Number(event.asset_in)]
        if (!assetIn) continue // assets() call failed for this index
        dailyFees.add(assetIn, Number(event.amount_in) * SwapFeesRate)
      }
    })
  }

  return {
    dailyFees,
    dailySupplySideRevenue: dailyFees.clone(),
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
  }
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  methodology,
  fetch,
  start: '2023-09-07',
  chains: [CHAIN.ETHEREUM],
};

export default adapter;
