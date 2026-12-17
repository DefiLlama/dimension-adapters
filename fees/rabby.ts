import * as sdk from "@defillama/sdk";
import PromisePool from "@supercharge/promise-pool";
import { ethers } from "ethers";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { addTokensReceived, getETHReceived, nullAddress } from "../helpers/token";

const feeWallets = [
  '0x39041f1b366fe33f9a5a79de5120f2aee2577ebc',
  '0x9899F62ecF16b70bFFC88677023026c47E48C218',
]
const feeWalletsLower = feeWallets.map((w) => w.toLowerCase())
// EOA the active fee wallet sweeps collected fees to; its own swaps pay the 0.25% fee back into the fee wallet
const sweepWallet = '0x57036764c4de3c55ffa0b5c4091a3d85bd05dba6'
// Fee wallets plus the sweep EOA: inflows they send or initiate are Rabby moving its own fees, not user fees
const ownWallets = [...feeWalletsLower, sweepWallet]
const ownWalletSet = new Set(ownWallets)

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const TRANSFER_EVENT = 'event Transfer(address indexed from, address indexed to, uint256 value)'
const feeWalletTopics = feeWallets.map((w) => ethers.zeroPadValue(w, 32))
const ownWalletTopics = ownWallets.map((w) => ethers.zeroPadValue(w, 32))
const INDEXER_MAX_BLOCK_RANGE = 10_000

// Arc's native USDC precompile emits 18-decimal Transfer logs for both native and ERC-20 USDC transfers;
// the 6-decimal ERC-20 interface emits a duplicate Transfer in the same tx, so skip it and map the precompile to gas token.
const ARC_NATIVE_USDC_PRECOMPILE = '0xfffffffffffffffffffffffffffffffffffffffe'
const ARC_ERC20_USDC = ADDRESSES.arc.USDC.toLowerCase()

const chainConfig: Record<string, { start: string; deadFrom?: string }> = {
  [CHAIN.ETHEREUM]: { start: '2024-10-21' },
  [CHAIN.BSC]: { start: '2024-10-21' },
  [CHAIN.BASE]: { start: '2024-10-21' },
  [CHAIN.ARBITRUM]: { start: '2024-10-21' },
  [CHAIN.SONIC]: { start: '2024-12-18' },
  [CHAIN.OPTIMISM]: { start: '2024-10-21' },
  [CHAIN.AVAX]: { start: '2024-10-21' },
  [CHAIN.POLYGON]: { start: '2024-10-21' },
  [CHAIN.UNICHAIN]: { start: '2025-02-11' },
  [CHAIN.ERA]: { start: '2024-10-21' },
  [CHAIN.SCROLL]: { start: '2024-10-21' },
  [CHAIN.XDAI]: { start: '2024-10-21' },
  [CHAIN.ARBITRUM_NOVA]: { start: '2024-10-21' },
  [CHAIN.BERACHAIN]: { start: '2025-02-06' },
  [CHAIN.MANTLE]: { start: '2024-10-21' },
  [CHAIN.LINEA]: { start: '2024-10-21' },
  [CHAIN.POLYGON_ZKEVM]: { start: '2024-10-21', deadFrom: '2026-07-02' }, // chain froze 2026-07-03 15:55 UTC (block 33391890); runner still runs the deadFrom day
  [CHAIN.MANTA]: { start: '2024-10-21' },
  [CHAIN.ABSTRACT]: { start: '2025-01-27' },
  [CHAIN.BLAST]: { start: '2024-10-21', deadFrom: '2026-10-28' }, // chain stopped 2026-10-29 15:36 UTC (block 42239181); runner still runs the deadFrom day
  [CHAIN.MONAD]: { start: '2025-11-24' },
  [CHAIN.HYPERLIQUID]: { start: '2025-09-01' },
  [CHAIN.ROBINHOOD]: { start: '2026-07-02' },
  [CHAIN.INK]: { start: '2025-02-13' },
  [CHAIN.ARC]: { start: '2026-09-16' },
  [CHAIN.PLASMA]: { start: '2025-10-22' },
  [CHAIN.MORPH]: { start: '2026-04-09' },
  [CHAIN.WC]: { start: '2025-09-26' },
  [CHAIN.SONEIUM]: { start: '2025-07-25' },
  [CHAIN.CELO]: { start: '2024-10-21' },
  [CHAIN.KATANA]: { start: '2026-04-09' },
  [CHAIN.RONIN]: { start: '2025-04-15' },
  [CHAIN.PLUME]: { start: '2026-04-08' },
  [CHAIN.KLAYTN]: { start: '2025-03-15' },
  [CHAIN.TEMPO]: { start: '2026-04-15' },
  [CHAIN.MEGAETH]: { start: '2026-04-08' },
  // [CHAIN.TAIKO]: { start: '2025-02-15' },
  // [CHAIN.CRONOS]: { start: '2024-10-21' },
}

// Chains that do not call getETHReceived:
// - ARC: native USDC is already counted via its 18-decimal Transfer precompile above
// - CELO: native CELO is an ERC-20 precompile that emits Transfer logs (getETHReceived would double-count)
// - TEMPO: no native gas token (gas is paid in TIP-20 stablecoins)
// - MORPH, KLAYTN (Kaia): not indexed by Allium
const noNativeAlliumChains = new Set<string>([CHAIN.ARC, CHAIN.CELO, CHAIN.TEMPO, CHAIN.MORPH, CHAIN.KLAYTN])

const fetchTokenFees = async (options: FetchOptions, dailyFees: sdk.Balances) => {
  // Celo RPCs reject large eth_getLogs ranges and fall through to a public node that returns []
  const maxBlockRange = options.chain === CHAIN.CELO ? 5_000 : undefined
  const outLogs = await options.getLogs({
    topics: [TRANSFER_TOPIC, ownWalletTopics] as any,
    noTarget: true,
    eventAbi: TRANSFER_EVENT,
    entireLog: true,
    maxBlockRange,
  })
  const excludedTxs = new Set<string>(outLogs.map((log: any) => String(log.transactionHash).toLowerCase()))

  if (sdk.indexer.isIndexerEnabled(options.chain)) {
    const fromBlock = await options.getFromBlock()
    const toBlock = await options.getToBlock()
    const ranges: Array<[number, number]> = []
    for (let start = fromBlock; start <= toBlock; start += INDEXER_MAX_BLOCK_RANGE) {
      ranges.push([start, Math.min(start + INDEXER_MAX_BLOCK_RANGE - 1, toBlock)])
    }
    const { errors } = await PromisePool.withConcurrency(5)
      .for(ranges)
      .process(async ([from_block, to_block]) => {
        const txs = await sdk.indexer.getTransactions({
          chain: options.chain,
          transactionType: 'from',
          addresses: ownWallets,
          from_block,
          to_block,
        })
        for (const tx of txs ?? []) excludedTxs.add(String(tx.hash).toLowerCase())
      })
    if (errors.length) throw errors[0]

    await addTokensReceived({
      options,
      targets: feeWallets,
      balances: dailyFees,
      tokenTransform: options.chain === CHAIN.ARC
        ? (token) => token.toLowerCase() === ARC_NATIVE_USDC_PRECOMPILE ? nullAddress : token
        : undefined,
      logFilter: (log: any) =>
        !ownWalletSet.has(log.from) &&
        !excludedTxs.has(String(log.transactionHash).toLowerCase()) &&
        !(options.chain === CHAIN.ARC && log.token === ARC_ERC20_USDC),
    })
  } else {
    const inLogs = await options.getLogs({
      topics: [TRANSFER_TOPIC, null, feeWalletTopics] as any,
      noTarget: true,
      eventAbi: TRANSFER_EVENT,
      entireLog: true,
      maxBlockRange,
    })

    const candidateHashes = [...new Set(
      (inLogs as any[])
        .filter((log) => {
          if (!log.data || log.data === '0x') return false
          const from = ('0x' + String(log.topics[1]).slice(-40)).toLowerCase()
          if (ownWalletSet.has(from)) return false
          return !excludedTxs.has(String(log.transactionHash).toLowerCase())
        })
        .map((log) => String(log.transactionHash).toLowerCase())
    )]

    if (candidateHashes.length) {
      const provider = sdk.getProvider(options.chain)
      const { errors } = await PromisePool.withConcurrency(5)
        .for(candidateHashes)
        .process(async (hash) => {
          // LlamaProvider rotates across public RPCs; retry if a pruned node returns null
          let tx: any = null
          for (let attempt = 0; attempt < 10 && !tx; attempt++) {
            tx = await provider.getTransaction(hash)
          }
          if (!tx) throw new Error(`rabby: transaction ${hash} not found on ${options.chain}`)
          if (ownWalletSet.has(tx.from.toLowerCase())) excludedTxs.add(hash)
        })
      if (errors.length) throw errors[0]
    }

    for (const log of inLogs as any[]) {
      if (!log.data || log.data === '0x') continue
      const from = ('0x' + String(log.topics[1]).slice(-40)).toLowerCase()
      if (ownWalletSet.has(from)) continue
      if (excludedTxs.has(String(log.transactionHash).toLowerCase())) continue
      const token = String(log.address).toLowerCase()
      if (options.chain === CHAIN.ARC) {
        if (token === ARC_ERC20_USDC) continue
        if (token === ARC_NATIVE_USDC_PRECOMPILE) {
          dailyFees.addGasToken(log.data)
          continue
        }
      }
      dailyFees.add(log.address, log.data)
    }
  }

  return excludedTxs
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const excludedTxs = await fetchTokenFees(options, dailyFees)

  if (!noNativeAlliumChains.has(options.chain)) {
    await getETHReceived({
      options,
      balances: dailyFees,
      targets: feeWallets,
      notFromSenders: [sweepWallet],
      notTxFromSenders: ownWallets,
      notInTxs: [...excludedTxs],
    })
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  adapter: chainConfig,
  pullHourly: true,
  isExpensiveAdapter: true,
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: 'Swap and bridge fees paid by users in Rabby Wallet into Rabby fee wallets across supported EVM chains, excluding tokens and native coins received in transactions initiated by or transferring out of a fee wallet or the EOA the fees are swept to.',
    Revenue: 'Swap and bridge fees paid by users in Rabby Wallet and retained by Rabby, excluding swaps Rabby makes with its own fee balances from the fee wallets or the sweep EOA.',
    ProtocolRevenue: 'All swap and bridge fees collected by Rabby Wallet go to the protocol treasury.',
  },
}

export default adapter;
