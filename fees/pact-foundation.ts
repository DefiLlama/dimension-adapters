import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { getVersionFromTimestamp, view } from "../helpers/aptos";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// https://forum.pact.foundation/t/proposal-pip-003-update-voting-is-live/87
const BUYBACK_VAULT = '0x68375e12ef94b5fcb2945745f1cd85a543d286b2ca8542c343bde19d1e197aa4'
// PACT fungible asset on Aptos, https://forum.pact.foundation/t/pact-is-going-live-on-ethereum/88
const PACT = '0xc546cc2dd26d9e9a4516b4514288bedf1085259fcb106b84b6469337f527fb92'

const getVaultBalance = async (timestamp: number) => {
  const version = await getVersionFromTimestamp(new Date(timestamp * 1000))
  const [balance] = await view<[string]>('0x1::primary_fungible_store::balance', ['0x1::fungible_asset::Metadata'], [BUYBACK_VAULT, PACT], version)
  return BigInt(balance)
}

const fetch = async (options: FetchOptions) => {
  const dailyHoldersRevenue = options.createBalances()
  const balanceBefore = await getVaultBalance(options.startTimestamp)
  const balanceAfter = await getVaultBalance(options.endTimestamp)
  dailyHoldersRevenue.add(PACT, balanceAfter - balanceBefore, METRIC.TOKEN_BUY_BACK)

  return { dailyHoldersRevenue }
}

const methodology = {
  HoldersRevenue: 'PACT bought back with protocol revenue and deposited into the DAO buyback vault on Aptos.',
}

const breakdownMethodology = {
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: `PACT received by the DAO buyback vault ${BUYBACK_VAULT} on Aptos, funded by the share of protocol revenue allocated to buybacks under PIP-003.`,
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.APTOS],
  start: '2026-10-07',
  methodology,
  breakdownMethodology,
}

export default adapter
