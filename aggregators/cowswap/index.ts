import PromisePool from "@supercharge/promise-pool";
import { FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { base58Decode, getSignaturesForAddress, getSlotAtTimestamp, getTransaction, solanaRpc } from "../../helpers/solana";

const abis = {
  "Trade": "event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)", // gnosis
}

const NATIVE = new Set([
  ADDRESSES.null.toLowerCase(),
  ADDRESSES.GAS_TOKEN_2.toLowerCase(),
]);

const fetch = async ({ createBalances, getLogs, }: FetchOptions) => {
  const dailyVolume = createBalances()

  const logs = await getLogs({ target: '0x9008d19f58aabd9ed0d60971565aa8510560ab41', eventAbi: abis.Trade, })
  logs.forEach((log: any) => {
    if (NATIVE.has(log.buyToken.toLowerCase())) dailyVolume.addGasToken(log.buyAmount)
    else dailyVolume.add(log.buyToken, log.buyAmount)
  })
  return { dailyVolume }
};

// CoW Protocol's Solana settlement program: begin_settle (instruction data 0x00) moves each order's sell token from the user to the solver,
// e.g. https://solscan.io/tx/4fZGBGayry4DFpm9eTBtXTgn6FbkQCczCMkTJvYJZz83gq3BptZgHCae7U8QpVCCx2bGuY86ERytSYVRo2jyWQ2D
const SOLANA_SETTLEMENT = 'Moook87DzJ25dELx3LXJ3dnu5a4ERVFwKo1PWWF4p7Y'
const BEGIN_SETTLE = 0

// Signatures page back from `before`, so anchoring it on a block just after the window skips the newer pages.
const settlementSignatures = async (fromTimestamp: number, toTimestamp: number) => {
  const anchorSlot = await getSlotAtTimestamp(toTimestamp + 60)
  const [blockSlot] = await solanaRpc('getBlocks', [anchorSlot, anchorSlot + 100])
  const block = await solanaRpc('getBlock', [blockSlot, { transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 1 }])
  const signatures: string[] = []
  let before: string = block.signatures[0]
  while (true) {
    const page = await getSignaturesForAddress({ address: SOLANA_SETTLEMENT, limit: 1000, before })
    page.forEach((s: any) => { if (!s.err && s.blockTime >= fromTimestamp && s.blockTime < toTimestamp) signatures.push(s.signature) })
    if (page.length < 1000 || page[page.length - 1].blockTime! < fromTimestamp) break
    before = page[page.length - 1].signature
  }
  return signatures
}

const addSellAmounts = async (signature: string, dailyVolume: any) => {
  const tx = await getTransaction({ signature, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 })
  if (!tx?.meta) throw new Error(`cowswap: no Solana transaction ${signature}`)
  const { accountKeys, instructions } = tx.transaction.message
  const mints: Record<string, string> = {}
  for (const { accountIndex, mint } of [...tx.meta.preTokenBalances, ...tx.meta.postTokenBalances]) mints[accountKeys[accountIndex].pubkey] = mint

  instructions.forEach((ix: any, index: number) => {
    if (ix.programId !== SOLANA_SETTLEMENT || base58Decode(ix.data)[0] !== BEGIN_SETTLE) return
    const inner = tx.meta.innerInstructions.find((i: any) => i.index === index)?.instructions ?? []
    for (const { program, parsed } of inner) {
      if (!program?.startsWith('spl-token')) continue
      if (parsed.type === 'transferChecked') dailyVolume.add(parsed.info.mint, parsed.info.tokenAmount.amount)
      if (parsed.type === 'transfer') {
        const mint = mints[parsed.info.source]
        if (!mint) throw new Error(`cowswap: no mint for ${parsed.info.source} in ${signature}`)
        dailyVolume.add(mint, parsed.info.amount)
      }
    }
  })
}

const fetchSolana = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const signatures = await settlementSignatures(options.startTimestamp, options.endTimestamp)
  const { errors } = await PromisePool.withConcurrency(5).for(signatures).process((signature) => addSellAmounts(signature, dailyVolume))
  if (errors.length) throw errors[0]
  return { dailyVolume }
};

const adapter: any = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.ETHEREUM]: { start: '2023-05-31', },
    [CHAIN.XDAI]: { start: '2023-05-31', },
    [CHAIN.ARBITRUM]: { start: '2024-04-26', },
    [CHAIN.BASE]: { start: '2024-12-10', },
    [CHAIN.POLYGON]: { start: '2023-12-10', },
    [CHAIN.AVAX]: { start: '2025-03-10', },
    [CHAIN.LENS]: { start: '2025-06-16', },
    [CHAIN.BSC]: { start: '2025-09-04', },
    [CHAIN.LINEA]: { start: '2025-10-23', },
    [CHAIN.PLASMA]: { start: '2025-12-05', },
    [CHAIN.INK]: { start: '2026-02-06', },
    [CHAIN.ROBINHOOD]: { start: '2026-11-10', },
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: '2026-11-16', },
  },
  methodology: {
    Volume: "Volume of CoW Protocol orders settled. EVM chains: the buy amount of every Trade event of the settlement contract. Solana: the sell amount each order moves from the user to the solver in the settlement program's begin_settle instruction.",
  },
};

export default adapter;
