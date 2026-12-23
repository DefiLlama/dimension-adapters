import ADDRESSES from "../helpers/coreAssets.json"
import { FetchOptions, SimpleAdapter } from "../adapters/types"
import { CHAIN } from "../helpers/chains"
import { METRIC } from "../helpers/metrics"

// https://docs.superearn.io/en/developers/smart-contracts
// Super Vault (EarnUSDT), a Yearn v2 (0.4.6) vault whose token() is the CooldownVault share seCDV
const SUPER_VAULT = "0x2e4e573D86c70688cD97D76bc5DDc1Bb265bF5D6"
// CooldownVault (seCDV), ERC-4626 over Kaia USDT; seCDV has no historical price, so yield is converted to USDT
const COOLDOWN_VAULT = "0x4E4654cE4Ca7ff0ba66a0A4a588A4bd55A6f9A33"
const USDT = ADDRESSES.klaytn.USDT_1
const YIELD_TO_DEPOSITORS = "Assets Yields To Depositors"

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyRevenue = options.createBalances()

  // management and performance fees are 0% (https://docs.superearn.io/en/protocol/supervault, section 3.3)
  // the fee split below only holds while that is true
  const performanceFee = await options.toApi.call({ target: SUPER_VAULT, abi: "uint256:performanceFee" })
  const managementFee = await options.toApi.call({ target: SUPER_VAULT, abi: "uint256:managementFee" })
  if (Number(performanceFee) !== 0 || Number(managementFee) !== 0)
    throw new Error(`SuperEarn vault fees are no longer 0 (performance ${performanceFee}, management ${managementFee} bps): update the revenue split`)

  const ppsBefore = await options.fromApi.call({ target: SUPER_VAULT, abi: "uint256:pricePerShare" })
  const ppsAfter = await options.toApi.call({ target: SUPER_VAULT, abi: "uint256:pricePerShare" })
  // shares outstanding at the start of the period: shares minted later did not earn the earlier growth
  const totalSupply = await options.fromApi.call({ target: SUPER_VAULT, abi: "uint256:totalSupply" })
  const usdtPerShare = await options.toApi.call({ target: COOLDOWN_VAULT, abi: "function convertToAssets(uint256) view returns (uint256)", params: ["1000000"] })

  // share price growth on the share supply, both vault and seCDV have 6 decimals
  const yieldInShares = (BigInt(ppsAfter) - BigInt(ppsBefore)) * BigInt(totalSupply) / 10n ** 6n
  const yieldInUsdt = yieldInShares * BigInt(usdtPerShare) / 10n ** 6n

  dailyFees.add(USDT, yieldInUsdt, METRIC.ASSETS_YIELDS)
  dailySupplySideRevenue.add(USDT, yieldInUsdt, YIELD_TO_DEPOSITORS)

  return { dailyFees, dailyRevenue, dailySupplySideRevenue }
}

const methodology = {
  Fees: "Yield earned by USDT deposited in the SuperEarn EarnUSDT Super Vault on Kaia, measured as the growth of its share price on the shares outstanding at the start of the period. Excludes the fixed-rate EarnJPYC vault.",
  Revenue: "SuperEarn charges no management or performance fee on the Super Vault, so it keeps none of the yield.",
  SupplySideRevenue: "All the yield earned by the EarnUSDT Super Vault goes to its depositors.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Yield from the strategies of the EarnUSDT Super Vault (Morpho, Pendle, stUSDS and other venues on Kaia and Ethereum).",
  },
  SupplySideRevenue: {
    [YIELD_TO_DEPOSITORS]: "All the Super Vault yield, distributed to EarnUSDT holders through the share price.",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.KLAYTN],
  // Super Vault deployed in block 202651439 (2025-12-04) with the Yearn default fees (10% performance, 2% management),
  // set to 0 in block 202749058 (2025-12-05 10:27 UTC) before any harvest, while the share price was still 1
  start: "2025-12-06",
  methodology,
  breakdownMethodology,
  // reported strategy losses lower the share price and are booked as negative yield
  allowNegativeValue: true,
  // the yield comes from Morpho vaults, Pendle, Sky (stUSDS) and OpenEden, already counted in their adapters
  doublecounted: true,
}

export default adapter
