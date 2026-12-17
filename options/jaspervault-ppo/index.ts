import { formatUnits } from "ethers"
import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { JVUSD, logs, orderInfo } from "../../helpers/jaspervault"

const optionEvent = `event CreatePerpsOption((${orderInfo} _info, uint64 _orderId) _createData, (uint64 orderID, uint256 offerID, address underlyingAsset, address premiumAsset, uint256 premiumAmount, uint256 freePremiumAmount, uint256 expirationDate, uint8 optionType, uint8 status, uint64 productType, uint64 hedgeOrderID, uint256 lockAmount, uint256 strikeAmount) _optionData)`

// Jasper expiring protection option issuer.
const issuer = "0xc074129df24aa2cb5422b3d86f84e3e0f491139d"
const transfer = "event Transfer(address indexed from, address indexed to, uint256 value)"

async function fetch(options: FetchOptions) {
  const dailyNotionalVolume = options.createBalances()
  const dailyPremiumVolume = options.createBalances()
  const optionsIssued = await logs(options, issuer, optionEvent)
  const payments = new Map<string, number>()
  if (optionsIssued.length) {
    for (const { transactionHash, args } of await logs(options, JVUSD, transfer)) {
      const key = [transactionHash, args.from, args.to, args.value].join("/")
      payments.set(key, (payments.get(key) ?? 0) + 1)
    }
  }

  let notional = 0n
  let paid = 0n
  for (const { transactionHash, args } of optionsIssued) {
    const data = args._optionData
    const info = args._createData._info
    if (data.premiumAsset.toLowerCase() !== JVUSD || info.holder === info.writer) continue
    const sign = info.premiumSign
    const quoteLocked = sign.lockAsset.toLowerCase() === JVUSD
    if (quoteLocked === (sign.strikeAsset.toLowerCase() === JVUSD) || !BigInt(data.expirationDate))
      throw new Error("Invalid Jasper option quote or expiry")
    const quote = BigInt(quoteLocked ? data.lockAmount : data.strikeAmount)
    notional += BigInt(info.quantity) * quote

    // The buyer account funds the holder vault. Subsidies arrive from a separate account.
    const premium = BigInt(data.premiumAmount) - BigInt(data.freePremiumAmount)
    if (!premium) continue
    const key = [transactionHash, info.recipient, info.holder, premium].join("/")
    const matches = payments.get(key) ?? 0
    if (premium < 0n || !matches) throw new Error("Unmatched Jasper option premium")
    payments.set(key, matches - 1)
    paid += premium
  }

  // Contract quantity has 18 decimals and JVUSD has 6.
  dailyNotionalVolume.addUSDValue(Number(formatUnits(notional, 24)))
  dailyPremiumVolume.addUSDValue(Number(formatUnits(paid, 6)))
  return { dailyNotionalVolume, dailyPremiumVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.JASPERVAULT],
  fetch,
  methodology: {
    NotionalVolume: "Expiring PPO contracts issued times their JVUSD strike per unit. One JVUSD is valued at one USD.",
    PremiumVolume: "JVUSD premiums net of free credits, matched to buyer payments into holder vaults on issuance.",
  },
}
export default adapter
