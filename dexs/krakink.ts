import { SimpleAdapter } from '../adapters/types'
import { config, measure } from '../helpers/krakink'

const Volume = {
  'Classic curve': 'Accepted quote input on buys and gross quote output on sells.',
  'Classic graduated': 'Absolute quote leg of each registered graduated Uniswap v4 pool swap.',
  'Instant V2': 'Absolute quote leg of each Instant V2 pool swap, including bundled buys.',
}
const adapter: SimpleAdapter = {
  ...config, fetch: options => measure(options, false),
  doublecounted: true, // PoolManager swaps also appear under Uniswap v4.
  methodology: { Volume: 'One quote leg per executed trade across Classic and Instant V2 on Ink.' },
  breakdownMethodology: { Volume },
}
export default adapter
