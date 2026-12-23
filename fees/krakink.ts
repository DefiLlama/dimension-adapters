import { SimpleAdapter } from '../adapters/types'
import { config, measure } from '../helpers/krakink'

const Fees = {
  'Classic curve': 'Fee and tax emitted on filled curve buys and sells.',
  'Classic graduated': 'Fees collected by the registered Classic hook.',
  'Instant V2': 'Base and extra fees collected by the Instant V2 hook.',
  'Token creation': 'Historical native launch fee per successful creation.',
}
const split = 'The treasury receives 20% of base trading fees. It receives 100% of token creation fees and 100% of Classic and Instant V2 buy-side opening surcharges. The residual goes to creators and token-specific programs. Base shares are attributed at accrual with integer rounding.'
const adapter: SimpleAdapter = {
  ...config, fetch: options => measure(options, true),
  methodology: { Fees: 'Actual curve and hook charges, plus creation fees. Token-denominated charges are valued at the originating swap execution price.', Revenue: split, ProtocolRevenue: split, SupplySideRevenue: split },
  breakdownMethodology: { Fees, Revenue: Fees, ProtocolRevenue: Fees, SupplySideRevenue: Fees },
}
export default adapter
