import type { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'

// https://github.com/oursmemeg-dev/ours-contracts/blob/main/contracts/memeperp/revenue/FeePool.sol
const pool = '0x0607ED668e17b8E53A475ce3B25831906DAd4A10'
const distribution = 'event FeesDistributed(address indexed project, address indexed asset, uint64 indexed version, uint256 gross, uint256 platformAmount, uint256 strategyAmount, uint256 roundingReserve)'
const stream = 'event StreamDistributed(address indexed project, address indexed asset, uint64 indexed version, uint8 stream, uint256 gross)'
const fees = 'Perpetual fees distributed'
const platform = 'Platform allocation'
const projects = 'Project allocation'

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const get = (eventAbi: string) => options.getLogs({ target: pool, eventAbi, entireLog: true, parseLog: true })
  const [distributions, streams] = await Promise.all([get(distribution), get(stream)])

  // _distributeStream emits these consecutively. A single transaction can distribute
  // both meme taxes (0) and perpetual fees (1) for the same project and asset.
  const byLog = new Map<string, any>()
  for (const log of distributions) {
    byLog.set(`${log.transactionHash}:${Number(log.logIndex ?? log.index)}`, log.args)
  }
  for (const log of streams) {
    const s = log.args
    if (Number(s.stream) !== 1) continue
    const key = `${log.transactionHash}:${Number(log.logIndex ?? log.index) - 1}`
    const d = byLog.get(key)
    if (!d || d.project !== s.project || d.asset !== s.asset || d.version !== s.version || d.gross !== s.gross)
      throw new Error('Unmatched Ours perpetual distribution')
    byLog.delete(key)
    const gross = BigInt(d.gross)
    const share = BigInt(d.platformAmount)
    if (share > gross) throw new Error('Ours platform allocation exceeds current fees')
    // A later unlock can allocate past fees to strategies with no new gross.
    if (!gross) continue
    dailyFees.add(d.asset, gross, fees)
    dailyRevenue.add(d.asset, share, platform)
    dailySupplySideRevenue.add(d.asset, gross - share, projects)
  }
  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }
}

const methodology = {
  Fees: 'Perpetual fees distributed by FeePool after referral deductions, on the distribution date. Excludes meme taxes, liquidations, reserve transfers and other flows outside this pool.',
  Revenue: 'Increment credited to the platform recipient by the perpetual stream.',
  ProtocolRevenue: 'Platform share of perpetual distributions.',
  SupplySideRevenue: 'Non-platform amount reserved for project participants, including locked allocations and rounding retained for future allocations. Project tokens are not protocol governance tokens.',
}

const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.BSC],
  start: '2026-12-23',
  pullHourly: true,
  fetch,
  methodology,
  breakdownMethodology: {
    Fees: { [fees]: methodology.Fees },
    Revenue: { [platform]: methodology.Revenue },
    ProtocolRevenue: { [platform]: methodology.ProtocolRevenue },
    SupplySideRevenue: { [projects]: methodology.SupplySideRevenue },
  },
}

export default adapter
