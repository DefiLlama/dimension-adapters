import { CHAIN } from '../helpers/chains'
import type { SimpleAdapter } from '../adapters/types'
import { httpGet } from '../utils/fetchURL'

const fetch = async () => {
  // Match the 30-second market snapshot timeout in open-interest/hypernova.ts.
  const { contracts } = await httpGet('https://beta.perp.travix.finance/api/v1/contract/pairs', { timeout: 30_000 })
  if (!Array.isArray(contracts) || !contracts.length) throw new Error('Missing Travix markets')
  const seen = new Set<number>()
  let openInterestAtEnd = 0
  for (const market of contracts) {
    const gross = market.open_interest_gross_notional_usd
    const age = Date.now() - Number(market.open_interest_updated_at_ms)
    if (!Number.isInteger(market.id) || seen.has(market.id) ||
        typeof gross !== 'string' || !/^\d+(\.\d+)?$/.test(gross) ||
        !Number.isFinite(Number(gross)) || !Number.isFinite(age) || age < -60000 || age > 900000)
      throw new Error('Invalid, duplicate or stale Travix OI snapshot')
    seen.add(market.id)
    openInterestAtEnd += Number(gross) / 2
  }
  return { openInterestAtEnd }
}

const adapter: SimpleAdapter = {
  chains: [CHAIN.TRAVIX],
  runAtCurrTime: true,
  fetch,
  methodology: {
    OpenInterest: 'Current USD open interest across Travix perpetual markets. Divide the combined long and short notional by two to count each matched position once.',
  },
}
export default adapter
