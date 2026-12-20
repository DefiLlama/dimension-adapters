import { FetchOptions, SimpleAdapter } from '../adapters/types'
import { CHAIN } from '../helpers/chains'
import { capConfig } from '../fees/cap/config'

// Lender LiquidationLogic.sol (impl 0x68c4f03b8640c0393a832987147bae7a0b27aaa7)
// `value` is the USD value of delegated collateral slashed (8 decimals, capped at totalSlashableCollateral, including liquidation bonus)
const LiquidateEvent = 'event Liquidate(address indexed agent, address indexed liquidator, address asset, uint256 amount, uint256 value)'

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances()
  const lender = capConfig[options.chain].infra.lender.address

  const logs = await options.getLogs({
    target: lender,
    eventAbi: LiquidateEvent,
  })

  for (const log of logs) {
    dailyCollateralLiquidated.addUSDValue(Number(log.value) / 1e8)
  }

  return { dailyCollateralLiquidated }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: capConfig[CHAIN.ETHEREUM].fromDate,
  methodology: {
    CollateralLiquidated: 'Total USD value of delegated restaker collateral slashed in Cap Lender Liquidate events.',
  },
}

export default adapter
