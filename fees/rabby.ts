import { ethers } from "ethers";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getWindowTransactions } from "../helpers/getTxReceipts";
import { getETHReceived } from "../helpers/token";

const feeWallets = [
  '0x39041f1b366fe33f9a5a79de5120f2aee2577ebc',
  '0x9899f62ecf16b70bffc88677023026c47e48c218',
]
// EOA the fee wallets sweep collected fees to
const sweepWallet = '0x57036764c4de3c55ffa0b5c4091a3d85bd05dba6'
const ownWallets = [...feeWallets, sweepWallet]

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const toTopic = (address: string) => ethers.zeroPadValue(address, 32)

// Arc logs every USDC move from this precompile (18 decimals); a USDC facade transfer adds a duplicate 6-decimal log
const ARC_NATIVE_USDC = '0xfffffffffffffffffffffffffffffffffffffffe'

// Arc and Celo log native coin moves as Transfers and Tempo has no native coin, so Transfer logs alone catch every fee and own swap
const logsOnlyChains = new Set<string>([CHAIN.ARC, CHAIN.CELO, CHAIN.TEMPO])
// Allium has no HyperEVM, Morph or Kaia tables
const noAlliumChains = new Set<string>([CHAIN.HYPERLIQUID, CHAIN.MORPH, CHAIN.KLAYTN])

const SWAP_AND_BRIDGE_FEES = 'Swap And Bridge Fees'

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()

  // Celo RPCs return empty logs on wide ranges
  const maxBlockRange = options.chain === CHAIN.CELO ? 5_000 : undefined
  const [inLogs, outLogs] = await Promise.all([
    options.getLogs({ topics: [TRANSFER_TOPIC, null, feeWallets.map(toTopic)] as any, noTarget: true, entireLog: true, maxBlockRange }),
    options.getLogs({ topics: [TRANSFER_TOPIC, ownWallets.map(toTopic)] as any, noTarget: true, entireLog: true, maxBlockRange }),
  ])

  // Rabby moving or swapping its own fees: txs that send tokens out of its wallets or are sent by them
  const ownTxs = new Set<string>(outLogs.map((log: any) => log.transactionHash.toLowerCase()))
  const userLogs = inLogs.filter((log: any) => log.data !== '0x' && !ownTxs.has(log.transactionHash.toLowerCase()))
  if (!logsOnlyChains.has(options.chain)) {
    const hashes = [...new Set<string>(userLogs.map((log: any) => log.transactionHash.toLowerCase()))]
    const txs = await getWindowTransactions(options, hashes)
    if (txs.length !== hashes.length || txs.some((tx) => !tx)) throw new Error(`rabby: missing ${options.chain} transactions`)
    txs.filter((tx) => ownWallets.includes(tx.from.toLowerCase())).forEach((tx) => ownTxs.add(tx.hash.toLowerCase()))
  }

  for (const log of userLogs) {
    if (ownTxs.has(log.transactionHash.toLowerCase())) continue
    const token = log.address.toLowerCase()
    if (options.chain === CHAIN.ARC && token === ADDRESSES.arc.USDC.toLowerCase()) continue
    if (token === ARC_NATIVE_USDC) dailyFees.addGasToken(log.data, SWAP_AND_BRIDGE_FEES)
    else dailyFees.add(token, log.data, SWAP_AND_BRIDGE_FEES)
  }

  if (!logsOnlyChains.has(options.chain) && !noAlliumChains.has(options.chain)) {
    const nativeReceived = await getETHReceived({ options, targets: feeWallets, notTxFromSenders: ownWallets, notInTxs: [...ownTxs] })
    dailyFees.addBalances(nativeReceived, SWAP_AND_BRIDGE_FEES)
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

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
  [CHAIN.POLYGON_ZKEVM]: { start: '2024-10-21', deadFrom: '2026-07-02' }, // chain halted 2026-07-03
  [CHAIN.MANTA]: { start: '2024-10-21' },
  [CHAIN.ABSTRACT]: { start: '2025-01-27' },
  [CHAIN.BLAST]: { start: '2024-10-21', deadFrom: '2026-12-02' }, // chain halted 2026-12-02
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
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  adapter: chainConfig,
  pullHourly: true,
  isExpensiveAdapter: true,
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: 'Swap and bridge fees paid by Rabby Wallet users, excluding Rabby swapping or moving fees it already collected and native-coin fees on HyperEVM, Morph and Kaia.',
    Revenue: 'All swap and bridge fees paid by Rabby Wallet users, kept by Rabby.',
    ProtocolRevenue: "All swap and bridge fees paid by Rabby Wallet users, collected in Rabby's fee wallets.",
  },
  breakdownMethodology: {
    Fees: {
      [SWAP_AND_BRIDGE_FEES]: 'Fees Rabby Wallet charges on in-wallet swaps and bridges.',
    },
    Revenue: {
      [SWAP_AND_BRIDGE_FEES]: 'All swap and bridge fees, kept by Rabby.',
    },
    ProtocolRevenue: {
      [SWAP_AND_BRIDGE_FEES]: "All swap and bridge fees, collected in Rabby's fee wallets.",
    },
  },
}

export default adapter;
