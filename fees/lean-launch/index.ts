import * as sdk from '@defillama/sdk'
import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import ADDRESSES from '../../helpers/coreAssets.json'
import { base58Encode, decodeTokenAccount, getAccountBuffers, getProgramAccounts } from '../../helpers/solana'

// Mainnet sale programs: https://github.com/Lean-Client/lean-amm/blob/9acd7232eea050263329b9b3f7309263ff983bee/web/src/presaleWire.js
const SOL_USDC_PROGRAMS = [
  'FgaGBnR2mw3Yjqifmb78JXBpDXHH2FkxbCxutHBdx44N',
  'Hg6wmthzWZcsZAK2iq4kRSxYxVKLpyCgQGsfhbd3XLgd',
  'C6ajA8V37cYSuDwxaiegExSAZ5CZNghs2ToXQwDLYFsj',
  '3dpY9YvXzBcJSJyd5WVVZTuGb62JAx8jrzeEXh5gjzsx',
  '8tuBuzJUJmZJoio3ABmb72hK3BqtiVwoVkZbaADjWQZk',
  'DgQE5a31dfH57LTQhQQqRSfbTtoeCdmGPw3cWPXBiQL7',
  'AAkKydMUJ2yYQ2dp2Tog4rjFzFVUokvDeZCBgZC2XHBM',
  'H8dEFBTsKrrSBcxUwi41XUKaMnm4DYvmTsinxtRX6xZe',
  'Dux8qZcmKKnuwZ2Jkvo9Q11Qzm9HLVopgmUzUiqDGX87',
  '8KDmVqCoA5XdPvr47KvAuLNkKk5mBjAQ7PCrYRj5aas9',
  '72djvBXHUyKVocCWVBXY1FXheruWignF3tUD9NDVyWcV',
  '2VVacvTkd2up2KryCvdzcv4PVgnVgqnF3ZFvYukR94Y7',
  'GCck9xGUuG2ywejB7KAcP6uxtosDe5rnJKw6vJyS8JaF',
  '5yWdcV6zERowB67UScWYwjSuv5UxXunZKccfEgHHuLi9',
  '9B4bhHEJaPpV1YQNfuR7SrXN3TweugAso1t95wR8TXKH',
  'CcTZirMgNUhuwqC8Z8MjUB1LiW6v7cgrUNym9mGvLuyP',
  '67zSVtU5rhNDFMgDqFxuUeLHsdKMmLW5hbTZoPVi9jwt',
  '37AZS8wv4YfvnLSbNXwwsNJqSzPfT9ce5nQD67TgH15Z',
  '9NEgTJH6AD3deyLiWstiSPJ81whV5FArjpXXmkV83fbs',
  'EzainJbdmVDDM7Kryf9NY9BBBP3By43Xs3XQM4tBxdsh',
  'BWLiF79J2z9xPyeeqwW9nuC6pytSEJ6goCcT8idsVw9B',
  'GxWQ4FTw6kgvrz159aeK3MEf7wHmUPyn3WEp2ffZTG6C',
  '5QF8ShqABQuYEyA1WESXtKYKVmvAVTD1cBgQtJAUbyDq',
  'FpnV6qn7CRAUhQc4Fg5mQD3yUMQtfFF12tQz1FUuynuy',
  'ArnRnxywPpBsQSKDJK2qZ7R9N4ejL7A3aASnNGfPwnAQ',
]
// Token-only releases: the raise token is the mint of the sale's quote vault
const CUSTOM_QUOTE_PROGRAMS = [
  '5XiJXq8mK4BEfEwg5RwFi2TgbA1XSAMbFntVpTxMHmAo',
  '88gNoDFRZaEYUuif8oXqbeAF8gxtNgQBqwyMSZvwNZFn',
  'CFwz4jvPshhhRHYw2ZjcKHyis9k3kwtypdqUAWhuBgES',
  '4YKAW6raRYzvARoMnQJYatactzJza19CfQadfmgijKTp',
  '3c9LT6hB32ddjXBZTsYM5rRKK2A3s7YCTCz8VtDYYtKU',
]

// Sale account layout and feeOf / treasuryCut: https://github.com/Lean-Client/lean-launch/blob/main/LeanLaunch/Program.lean
const SALE_SIZE = 744
const SALE_MAGIC = 'DmBj7UCX2BA' // base58("LLAUNCH1")
const FINALIZED = 2
const FEE_RATE = 0.05

const SETTLEMENT_FEES = 'Fair Launch Settlement Fees'
const TREASURY = 'Settlement Fees To Treasury'
const BUYBACK_RESERVE = 'Settlement Fees To Buyback Reserve'

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()

  const getSettledSales = async (programId: string) => {
    const accounts = await getProgramAccounts({ programId, filters: [{ dataSize: SALE_SIZE }, { memcmp: { offset: 0, bytes: SALE_MAGIC } }] })
    return accounts
      .map(({ account }) => Buffer.from(account.data[0], 'base64'))
      .filter(sale => {
        const settledAt = Number(sale.readBigUInt64LE(280))
        return sale[11] === FINALIZED && settledAt >= options.startTimestamp && settledAt < options.endTimestamp
      })
  }
  const getAllSettledSales = async (programs: string[]): Promise<Buffer[]> =>
    (await sdk.util.runInPromisePool({ items: programs, concurrency: 4, processor: getSettledSales })).flat()

  const addFee = (token: string, sale: Buffer) => {
    const fee = Number(sale.readBigUInt64LE(272)) * FEE_RATE
    dailyFees.add(token, fee, SETTLEMENT_FEES)
    dailyRevenue.add(token, fee / 2, TREASURY)
    dailyRevenue.add(token, fee / 2, BUYBACK_RESERVE)
  }

  const solUsdcSales = await getAllSettledSales(SOL_USDC_PROGRAMS)
  solUsdcSales.forEach(sale => addFee(sale[9] === 0 ? ADDRESSES.solana.SOL : ADDRESSES.solana.USDC, sale))

  const customQuoteSales = await getAllSettledSales(CUSTOM_QUOTE_PROGRAMS)
  if (customQuoteSales.length) {
    const vaults = await getAccountBuffers({ accounts: customQuoteSales.map(sale => base58Encode(sale.subarray(80, 112))) })
    customQuoteSales.forEach((sale, i) => addFee(decodeTokenAccount(vaults[i]!).mint, sale))
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue }
}

const feesBreakdown = { [SETTLEMENT_FEES]: '5% of the accepted raise of each successful Fair Launch, taken at settlement in the raise token.' }
const revenueBreakdown = {
  [TREASURY]: 'Half of the settlement fee goes to the protocol treasury.',
  [BUYBACK_RESERVE]: 'The other half goes to the protocol buyback reserve.',
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.SOLANA],
  start: '2026-12-14',
  fetch,
  methodology: {
    Fees: '5% of the accepted raise of each successful Fair Launch, taken at settlement. Contributions above the hard cap are refunded and failed sales pay no fee.',
    UserFees: 'The settlement fee is deducted from the accepted raise before liquidity is seeded.',
    Revenue: 'The protocol keeps the whole settlement fee. Pool liquidity, token issuer taxes and AMM swap fees are excluded.',
    ProtocolRevenue: 'The fee is split between the treasury and the buyback reserve. Reserve funding is not counted as holders revenue.',
  },
  breakdownMethodology: {
    Fees: feesBreakdown,
    UserFees: feesBreakdown,
    Revenue: revenueBreakdown,
    ProtocolRevenue: revenueBreakdown,
  },
}

export default adapter
