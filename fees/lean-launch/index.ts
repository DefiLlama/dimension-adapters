import { PromisePool } from '@supercharge/promise-pool'
import { FetchOptions, SimpleAdapter } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import { base58Decode, base58Encode, createProgramAddress, decodeTokenAccount, solanaRpc } from '../../helpers/solana'

// Sale program, settlement venue (Lean v1, Raydium, DAMM, Lean v2, DLMM), quote policy.
// All frozen releases, including the superseded programs with historical settlements.
// https://github.com/Lean-Client/lean-amm/blob/9acd7232eea050263329b9b3f7309263ff983bee/web/src/presaleWire.js
type Release = [string, number, 'sol' | 'fixed' | 'custom' | 'extended']
const releases: Release[] = [
  ['FgaGBnR2mw3Yjqifmb78JXBpDXHH2FkxbCxutHBdx44N', 1, 'sol'],
  ['Hg6wmthzWZcsZAK2iq4kRSxYxVKLpyCgQGsfhbd3XLgd', 2, 'sol'],
  ['C6ajA8V37cYSuDwxaiegExSAZ5CZNghs2ToXQwDLYFsj', 3, 'sol'],
  ['3dpY9YvXzBcJSJyd5WVVZTuGb62JAx8jrzeEXh5gjzsx', 1, 'sol'],
  ['8tuBuzJUJmZJoio3ABmb72hK3BqtiVwoVkZbaADjWQZk', 2, 'sol'],
  ['DgQE5a31dfH57LTQhQQqRSfbTtoeCdmGPw3cWPXBiQL7', 3, 'sol'],
  ['AAkKydMUJ2yYQ2dp2Tog4rjFzFVUokvDeZCBgZC2XHBM', 1, 'fixed'],
  ['H8dEFBTsKrrSBcxUwi41XUKaMnm4DYvmTsinxtRX6xZe', 1, 'fixed'],
  ['Dux8qZcmKKnuwZ2Jkvo9Q11Qzm9HLVopgmUzUiqDGX87', 2, 'fixed'],
  ['8KDmVqCoA5XdPvr47KvAuLNkKk5mBjAQ7PCrYRj5aas9', 2, 'fixed'],
  ['72djvBXHUyKVocCWVBXY1FXheruWignF3tUD9NDVyWcV', 3, 'fixed'],
  ['2VVacvTkd2up2KryCvdzcv4PVgnVgqnF3ZFvYukR94Y7', 3, 'fixed'],
  ['GCck9xGUuG2ywejB7KAcP6uxtosDe5rnJKw6vJyS8JaF', 4, 'fixed'],
  ['5yWdcV6zERowB67UScWYwjSuv5UxXunZKccfEgHHuLi9', 4, 'fixed'],
  ['9B4bhHEJaPpV1YQNfuR7SrXN3TweugAso1t95wR8TXKH', 4, 'fixed'],
  ['CcTZirMgNUhuwqC8Z8MjUB1LiW6v7cgrUNym9mGvLuyP', 4, 'fixed'],
  ['67zSVtU5rhNDFMgDqFxuUeLHsdKMmLW5hbTZoPVi9jwt', 5, 'fixed'],
  ['37AZS8wv4YfvnLSbNXwwsNJqSzPfT9ce5nQD67TgH15Z', 2, 'fixed'],
  ['9NEgTJH6AD3deyLiWstiSPJ81whV5FArjpXXmkV83fbs', 3, 'fixed'],
  ['EzainJbdmVDDM7Kryf9NY9BBBP3By43Xs3XQM4tBxdsh', 4, 'fixed'],
  ['BWLiF79J2z9xPyeeqwW9nuC6pytSEJ6goCcT8idsVw9B', 5, 'fixed'],
  ['GxWQ4FTw6kgvrz159aeK3MEf7wHmUPyn3WEp2ffZTG6C', 2, 'fixed'],
  ['5QF8ShqABQuYEyA1WESXtKYKVmvAVTD1cBgQtJAUbyDq', 3, 'fixed'],
  ['FpnV6qn7CRAUhQc4Fg5mQD3yUMQtfFF12tQz1FUuynuy', 4, 'fixed'],
  ['ArnRnxywPpBsQSKDJK2qZ7R9N4ejL7A3aASnNGfPwnAQ', 5, 'fixed'],
  ['5XiJXq8mK4BEfEwg5RwFi2TgbA1XSAMbFntVpTxMHmAo', 2, 'custom'],
  ['88gNoDFRZaEYUuif8oXqbeAF8gxtNgQBqwyMSZvwNZFn', 3, 'custom'],
  ['CFwz4jvPshhhRHYw2ZjcKHyis9k3kwtypdqUAWhuBgES', 4, 'custom'],
  ['4YKAW6raRYzvARoMnQJYatactzJza19CfQadfmgijKTp', 5, 'custom'],
  ['3c9LT6hB32ddjXBZTsYM5rRKK2A3s7YCTCz8VtDYYtKU', 4, 'extended'],
]

const SOL = 'So11111111111111111111111111111111111111112'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const NATIVE_2022 = '9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP'
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const SALE_SIZE = 744
const SALE_MAGIC = 'DmBj7UCX2BA' // base58("LLAUNCH1")
const SETTLEMENT = 'Fair Launch Settlement Fees'
const TREASURY = 'Settlement Fees To Treasury'
const RESERVE = 'Settlement Fees To Buyback Reserve'

type Account = { owner: string, executable: boolean, data: [string, string] }
type Sale = { release: Release, pubkey: string, data: Buffer, fee: bigint }

function bytes(account: Account) {
  if (!account || account.executable !== false || account.data?.[1] !== 'base64')
    throw Error('Lean Launch: missing or invalid account')
  return Buffer.from(account.data[0], 'base64')
}

// Only Lean v2 admits Token-2022 quotes. The original release allows ImmutableOwner.
// The extended release also allows TransferFeeAmount and an idle TransferHookAccount.
function validLayout([, venue, policy]: Release, owner: string, data: Buffer) {
  if (owner === TOKEN) return policy !== 'extended' && data.length === 165
  if (owner !== TOKEN_2022 || venue !== 4) return false
  if (data.length === 165) return true
  if (data[165] !== 2 || data.length > 187) return false
  if (policy !== 'extended') return data.length === 170 && data.readUInt32LE(166) === 7
  const seen = new Set<number>()
  for (let pos = 166; pos < data.length;) {
    if (pos + 4 > data.length) return false
    const type = data.readUInt16LE(pos), size = data.readUInt16LE(pos + 2)
    pos += 4
    if (seen.has(type) || pos + size > data.length) return false
    if (!(type === 7 && size === 0 || type === 2 && size === 8 || type === 15 && size === 1 && data[pos] === 0))
      return false
    seen.add(type)
    pos += size
  }
  return true
}

function quoteMint({ release, pubkey, data }: Sale, account: Account) {
  const vault = bytes(account)
  if (!validLayout(release, account.owner, vault)) throw Error('Lean Launch: invalid quote vault layout')
  const authority = createProgramAddress(['auth', base58Decode(pubkey)], release[0], data[8])
  const { mint, owner, state, delegate, isNative, closeAuthority } = decodeTokenAccount(vault)
  // The mint and custody are fixed. A post-settlement freeze or an empty vault cannot undo the fee.
  if (owner !== authority || ![1, 2].includes(state) || delegate || isNative || closeAuthority ||
      mint === base58Encode(data.subarray(16, 48)) || mint === SOL || mint === NATIVE_2022 ||
      mint === '11111111111111111111111111111111' || (mint === USDC && (account.owner !== TOKEN || data[13] !== 6)))
    throw Error('Lean Launch: mismatched quote vault')
  return mint
}

function snapshot(result: any, minSlot: number) {
  if (!Number.isSafeInteger(result?.context?.slot) || result.context.slot < minSlot || !Array.isArray(result.value))
    throw Error('Lean Launch: incomplete snapshot')
  return result.value
}

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options
  const dailyFees = options.createBalances(), dailyRevenue = options.createBalances()
  const commitment = 'finalized'
  const minContextSlot = await solanaRpc('getSlot', [{ commitment }])
  if (!Number.isSafeInteger(minContextSlot) || minContextSlot <= 0) throw Error('Lean Launch: invalid slot')
  const time = await solanaRpc('getBlockTime', [minContextSlot])
  if (!Number.isSafeInteger(time) || time < endTimestamp) throw Error('Lean Launch: settlement window not finalized')
  const config = { commitment, minContextSlot, encoding: 'base64' }

  // Finalization writes accepted proceeds and the opening timestamp once. Claims and
  // refunds never change them, so historical windows need no transaction replay.
  const { results, errors } = await PromisePool.withConcurrency(4).for(releases).process(async release => {
    const [program, venue, policy] = release
    const response = await solanaRpc('getProgramAccounts', [program, {
      ...config, withContext: true,
      filters: [{ dataSize: SALE_SIZE }, { memcmp: { offset: 0, bytes: SALE_MAGIC } }],
    }])
    const sales: Sale[] = []
    for (const { pubkey, account } of snapshot(response, minContextSlot)) {
      const data = bytes(account)
      if (account.owner !== program || base58Decode(pubkey).length !== 32 || data.length !== SALE_SIZE ||
          !data.subarray(0, 8).equals(Buffer.from('LLAUNCH1')) || data[10] !== venue || ![1, 2, 3].includes(data[11]) ||
          data[9] > 1 || (policy === 'sol' && data[9] !== 0) || (data[9] === 0 && data[13] !== 9) ||
          (policy === 'fixed' && data[9] === 1 && data[13] !== 6) ||
          ((policy === 'custom' || policy === 'extended') && data[9] !== 1))
        throw Error('Lean Launch: invalid sale record')
      if (data[11] !== 2) continue // announced or reclaimed
      const opened = data.readBigUInt64LE(280)
      if (!opened) throw Error('Lean Launch: missing settlement time')
      if (opened < BigInt(startTimestamp) || opened >= BigInt(endTimestamp)) continue
      const accepted = data.readBigUInt64LE(272), raised = data.readBigUInt64LE(256)
      const soft = data.readBigUInt64LE(208), hard = data.readBigUInt64LE(216)
      if (!accepted || accepted < soft || accepted !== (raised < hard ? raised : hard))
        throw Error('Lean Launch: inconsistent accepted amount')
      // feeOf, treasuryCut and buybackCut in https://github.com/Lean-Client/lean-launch/blob/main/LeanLaunch/Program.lean
      sales.push({ release, pubkey, data, fee: accepted / 20n })
    }
    return sales
  })
  if (errors.length) throw errors[0]

  const add = (mint: string, fee: bigint) => {
    if (!fee) return
    const treasury = fee / 2n
    dailyFees.add(mint, fee.toString(), SETTLEMENT)
    if (treasury) dailyRevenue.add(mint, treasury.toString(), TREASURY)
    dailyRevenue.add(mint, (fee - treasury).toString(), RESERVE)
  }

  const seen = new Set<string>(), custom: Sale[] = []
  for (const sale of results.flat()) {
    if (seen.has(sale.pubkey)) throw Error('Lean Launch: duplicate settlement')
    seen.add(sale.pubkey)
    if (sale.release[2] === 'custom' || sale.release[2] === 'extended') custom.push(sale)
    else add(sale.data[9] === 0 ? SOL : USDC, sale.fee)
  }

  // Only custom quotes require another lookup. Solana accepts up to 100 keys per request.
  for (let i = 0; i < custom.length; i += 100) {
    const batch = custom.slice(i, i + 100)
    const keys = batch.map(({ data }) => base58Encode(data.subarray(80, 112)))
    const accounts = snapshot(await solanaRpc('getMultipleAccounts', [keys, config]), minContextSlot)
    if (accounts.length !== batch.length) throw Error('Lean Launch: missing quote vaults')
    batch.forEach((sale, j) => add(quoteMint(sale, accounts[j]), sale.fee))
  }
  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() }
}

const fees = { [SETTLEMENT]: '5% of accepted proceeds, rounded down per finalized launch in its raise token.' }
const revenue = {
  [TREASURY]: 'Half the launch fee, rounded down in raw units, goes to the protocol treasury.',
  [RESERVE]: 'The remaining fee goes to the protocol buyback reserve. Funding this wallet does not prove a buyback.',
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.SOLANA],
  start: '2026-12-14', // first finalized sale, 9UZmMCY…
  fetch,
  methodology: {
    Fees: '5% of each successful Fair Launch’s accepted raise at settlement. Excess contributions and failed sales pay no launch fee.',
    UserFees: 'The settlement fee is deducted from accepted proceeds before liquidity is seeded.',
    Revenue: 'The protocol accrues the entire settlement fee. Pool funding, token issuer taxes and AMM swap fees are excluded.',
    ProtocolRevenue: 'The treasury and buyback reserve split the fee. No holder payout is inferred from reserve funding.',
  },
  breakdownMethodology: { Fees: fees, UserFees: fees, Revenue: revenue, ProtocolRevenue: revenue },
}

export default adapter
