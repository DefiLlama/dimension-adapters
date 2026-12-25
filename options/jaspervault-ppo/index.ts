import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { JVUSD, getJasperLogs, isExploitOrder, orderInfo } from "../../helpers/jaspervault"

// Jasper Vault issuer of expiring protection options (PPO) attached to perpetual orders.
const issuer = "0xc074129df24aa2cb5422b3d86f84e3e0f491139d"
const optionIssuedEvent = `event CreatePerpsOption((${orderInfo} _info, uint64 _orderId) _createData, (uint64 orderID, uint256 offerID, address underlyingAsset, address premiumAsset, uint256 premiumAmount, uint256 freePremiumAmount, uint256 expirationDate, uint8 optionType, uint8 status, uint64 productType, uint64 hedgeOrderID, uint256 lockAmount, uint256 strikeAmount) _optionData)`

async function fetch(options: FetchOptions) {
  const dailyNotionalVolume = options.createBalances()
  const dailyPremiumVolume = options.createBalances()
  let notional = 0n
  let premium = 0n

  for (const { _createData: { _info, _orderId }, _optionData } of await getJasperLogs(options, issuer, optionIssuedEvent)) {
    if (_optionData.premiumAsset.toLowerCase() !== JVUSD || isExploitOrder(_orderId, _info.recipient)) continue
    const strikeInJVUSD = _info.premiumSign.lockAsset.toLowerCase() === JVUSD ? _optionData.lockAmount : _optionData.strikeAmount
    notional += BigInt(_info.quantity) * BigInt(strikeInJVUSD)
    premium += BigInt(_optionData.premiumAmount) - BigInt(_optionData.freePremiumAmount)
  }

  // quantity has 18 decimals and JVUSD 6
  dailyNotionalVolume.addUSDValue(Number(notional) / 1e24)
  dailyPremiumVolume.addUSDValue(Number(premium) / 1e6)
  return { dailyNotionalVolume, dailyPremiumVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.JASPERVAULT],
  start: "2026-11-14",
  methodology: {
    NotionalVolume: "Protection options issued with Jasper perpetual orders, quantity times the JVUSD strike per contract. One JVUSD is valued at one USD.",
    PremiumVolume: "Option premium paid in JVUSD, net of free credits granted by Jasper. One JVUSD is valued at one USD.",
  },
}

export default adapter
