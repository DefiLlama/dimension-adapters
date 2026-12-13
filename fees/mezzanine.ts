import ADDRESSES from "../helpers/coreAssets.json"
import { FetchOptions, SimpleAdapter } from "../adapters/types"
import { CHAIN } from "../helpers/chains"
import { METRIC } from "../helpers/metrics"

const WYLDS = "0x6aD038cA6C04e885630851278ca0a856Ad9a66Cc"

// IssuanceVaults of deployer 0x92405F3A35F19C8AB4c7892da0250A4ded886E8B, base = vault.usdc()
const VAULTS = [
  { vault: "0xbb03549117e38103589774ae1d6338d1b237ffa2", lossManager: "0xD068f54EC22726ba7102Aa425B7845752BEd46E4", base: WYLDS }, // Hastra Optimizer
  { vault: "0x55a0cb0CACBaDD0fe92571768cc256E92F1b857d", lossManager: "0xbAdC70696eA5a737fA5562FDC592C6d106edfE8b", base: ADDRESSES.ethereum.USDC }, // PRIME
  { vault: "0x54B4E2d07e260d7d3e07842CD6612a139440bdcb", lossManager: "0xfeD2BAA6d4C6413f44Cb4FAbA9671C1B796E4010", base: ADDRESSES.ethereum.USDC }, // Huma
  { vault: "0x09d1477c602DfC9420D6E9c9929a1Cd7B4158eF1", lossManager: "0xEAAd8c1a1aA2d2601E09dbABd1D63a555557CA19", base: ADDRESSES.ethereum.USDC }, // OnRe
  { vault: "0x0C823D8074b3c5b1BF39A49007c6459fF2b5f24e", lossManager: "0xF50f3072AA7F06Bd03a9ECE482887a28E925aD69", base: ADDRESSES.ethereum.USDG }, // OnRe USDG
]

// mzUSD has 18 decimals, base tokens 6
const MZUSD_PER_BASE = 10n ** 12n

const FEES_PAID = "event FeesPaid(uint256 performanceMZUSD, uint256 protocolMZUSD, uint256 epochId)"
const YIELD_DISTRIBUTED = "event YieldDistributed(uint256 usdcUsed, uint256 mintedMZUSD, uint256 epochId)"
const LOSS_APPLIED = "event LossApplied(uint256 usdcLoss, uint256 requestedMZ, uint256 burnedMZ, uint256 uncoveredMZ)"

const LABELS = {
  PROTOCOL_FEES: "Protocol Fees On Yield",
  CURATOR_FEES: "Performance Fees To Curator",
  TRANCHE_YIELD: "Assets Yields To Tranches",
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const vaults = VAULTS.map((v) => v.vault)
  const [feeLogs, yieldLogs, lossLogs] = await Promise.all([
    options.getLogs({ targets: vaults, eventAbi: FEES_PAID, flatten: false }),
    options.getLogs({ targets: vaults, eventAbi: YIELD_DISTRIBUTED, flatten: false }),
    options.getLogs({ targets: VAULTS.map((v) => v.lossManager), eventAbi: LOSS_APPLIED, flatten: false }),
  ])

  VAULTS.forEach(({ base }, i) => {
    // YieldDistributed is the gross yield, FeesPaid its fee cut
    let gross = 0n
    let performanceFee = 0n
    let protocolFee = 0n
    for (const distribution of yieldLogs[i]) gross += BigInt(distribution.usdcUsed)
    for (const fees of feeLogs[i]) {
      performanceFee += BigInt(fees.performanceMZUSD) / MZUSD_PER_BASE
      protocolFee += BigInt(fees.protocolMZUSD) / MZUSD_PER_BASE
    }
    dailyFees.add(base, gross, METRIC.ASSETS_YIELDS)
    dailyRevenue.add(base, protocolFee, LABELS.PROTOCOL_FEES)
    dailySupplySideRevenue.add(base, performanceFee, LABELS.CURATOR_FEES)
    dailySupplySideRevenue.add(base, gross - performanceFee - protocolFee, LABELS.TRANCHE_YIELD)

    // losses are burned from the tranches, fees are not refunded
    for (const loss of lossLogs[i]) {
      dailyFees.add(base, -BigInt(loss.usdcLoss), METRIC.ASSETS_YIELDS)
      dailySupplySideRevenue.add(base, -BigInt(loss.usdcLoss), LABELS.TRANCHE_YIELD)
    }
  })

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: "Gross yield of the Mezzanine strategy vaults, booked at each weekly distribution when the NAV oracle reports vault NAV above the mzUSD supply, less any loss the vault applies when NAV falls below it. The Hastra Optimizer NAV covers its Ethereum and Solana positions and is net of Morpho and Kamino borrow costs. The Hastra PRIME and AUTO rewards behind it are also counted in Hastra's fees.",
  Revenue: "Protocol fee that Mezzanine takes out of gross yield at each distribution, minted as mzUSD to the Mezzanine protocol fee Safe.",
  ProtocolRevenue: "Protocol fee that Mezzanine takes out of gross yield at each distribution, minted as mzUSD to the Mezzanine protocol fee Safe.",
  SupplySideRevenue: "Yield after fees paid to the Senior and Junior tranche depositors, plus the performance fee minted to the external vault curator, less any loss burned from the tranches.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Yield the NAV oracle reports above the mzUSD supply at each weekly distribution, including the withdrawal fees left in the vault, less losses applied by the vault's loss manager.",
  },
  Revenue: {
    [LABELS.PROTOCOL_FEES]: "Protocol fee taken from gross yield at the vault's current rate, minted as mzUSD to the Mezzanine protocol fee Safe.",
  },
  ProtocolRevenue: {
    [LABELS.PROTOCOL_FEES]: "Protocol fee taken from gross yield at the vault's current rate, minted as mzUSD to the Mezzanine protocol fee Safe.",
  },
  SupplySideRevenue: {
    [LABELS.CURATOR_FEES]: "Performance fee taken from gross yield at the vault's current rate, minted as mzUSD to the performance fee Safe of the external vault curator.",
    [LABELS.TRANCHE_YIELD]: "Yield after fees, split into a base reward by tranche size and a risk premium for the Junior tranche, then streamed into tranche share prices over the next epoch. Losses burned from the tranches are subtracted.",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-09-22",
  methodology,
  breakdownMethodology,
  allowNegativeValue: true, // NAV losses book as negative yield
  doublecounted: true, // vault yield comes from Hastra, Huma and OnRe, already counted in their adapters
}

export default adapter
