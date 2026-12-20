import { aaveLiquidationsExport } from '../helpers/aave/liquidations'
import { CHAIN } from '../helpers/chains'

// Neverland Aave V3 lending pool on Monad (same lendingPoolProxy as fees/neverland.ts)
export default aaveLiquidationsExport({
  [CHAIN.MONAD]: {
    pools: ['0x80F00661b13CC5F6ccd3885bE7b4C9c67545D585'],
    start: '2025-11-23',
  },
})
