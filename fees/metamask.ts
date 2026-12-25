import { Balances } from "@defillama/sdk";
import { Adapter, Dependencies, FetchOptions } from "../adapters/types";
import { fetch as fetchEvmBase, configs, SOLANA_FEE_WALLETS, GAS_INCLUDED_FEE_WALLET, SWAP_EVENT, DELEGATION_MANAGER, retry } from "../aggregators/metamask";
import { getSolanaReceived } from "../helpers/token";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getDefaultDexTokensBlacklisted } from "../helpers/lists";
import { formatAddress } from "../utils/utils";

const LABEL = 'Wallet Service Fees'
const GAS_INCLUDED_LABEL = 'Gas-Included Transaction Fees'

// Spenders and 87.5 bps fee recipients per chain from MetaMask's Bridge API (bridge.api.cx.metamask.io/getQuote, feeData.metabridge),
// e.g. Base 0x46f75c490e5deeb608a64a14b5a6d76de7ebfd55a249c9edcc8b2d40819890ca. Linea's recipient moved from 0xb87644b0 to 0x5a348271 on 2026-11-20.
const METABRIDGE: Record<string, { spenders: string[], recipients: string[] }> = {
  [CHAIN.ETHEREUM]: { spenders: ['0x9a47f3289794e9bbc6a3c571f6d96ad4e7baed16'], recipients: ['0xe6b738da243e8fa2a0ed5915645789add5de5152'] },
  [CHAIN.BSC]: { spenders: ['0xdc9a3a73bb728cd540a0e16accfa20c88e69c28b'], recipients: ['0x3f3b5145744bf7bdd9db75b1ff81364698cd38be'] },
  [CHAIN.ARBITRUM]: { spenders: ['0x7a70cb77a12fa2dc3fa1bc1dcbca4c79db71a289'], recipients: ['0x56ca675c3633cc16bd6849e2b431d4e8de5e23bf'] },
  [CHAIN.BASE]: { spenders: ['0xa5c1ce365ddb5a91ff466774ec4bdf8f97cb9f55'], recipients: ['0x675d5cebae87ecb8acc7f057e95156f7be9697d1'] },
  [CHAIN.POLYGON]: { spenders: ['0xfb7c744da69aef11dfb54f31d9db12a3b086b025'], recipients: ['0xf2446da67fe63efcd0179275937800f0a3828616'] },
  [CHAIN.OPTIMISM]: { spenders: ['0x1d3960155fc7aeec56fed24b109a21fcdf78a21e'], recipients: ['0x716a8b9dd056055c84b7a2ba0a016099465a5187'] },
  [CHAIN.LINEA]: { spenders: ['0x3913a8aca88c946284abbe7ab2ed671c6603de20'], recipients: ['0x5a3482713051b71f1daeb532567121546ff650f9', '0xb87644b0bd6af792c022dc4958b3faaa84d74d08'] },
  [CHAIN.AVAX]: { spenders: ['0xf3e6bb4227c0040e0e274388269ee3cec1de8447'], recipients: ['0x68e21357555a15cd9df624f3bfb7aed0eae167e9'] },
}
const FEE_EVENT = 'event Fee(address token, address recipient, uint256 amount)'
const BRIDGE_EVENT = 'event Bridge(address user, address adapter, uint256 destChainId, address srcToken, address destToken, uint256 amount)'

async function addMetaBridgeFees(options: FetchOptions, dailyFees: Balances) {
  const config = METABRIDGE[options.chain]
  if (!config) return
  const blacklistTokens = getDefaultDexTokensBlacklisted(options.chain)

  const [fees, bridges] = await Promise.all([FEE_EVENT, BRIDGE_EVENT].map((eventAbi) =>
    options.getLogs({ targets: config.spenders, eventAbi, onlyArgs: false })))
  const bridgedAmount: Record<string, bigint> = {}
  for (const { transactionHash, args } of bridges) bridgedAmount[`${transactionHash}-${args.srcToken.toLowerCase()}`] ??= BigInt(args.amount)

  for (const log of fees) {
    const { token, recipient, amount } = log.args
    if (blacklistTokens.includes(formatAddress(token))) continue
    const wallet = recipient.toLowerCase()
    if (config.recipients.includes(wallet)) {
      dailyFees.add(token, amount, LABEL)
    } else if (wallet === GAS_INCLUDED_FEE_WALLET) {
      const bridged = bridgedAmount[`${log.transactionHash}-${token.toLowerCase()}`]
      if (bridged === undefined) continue
      const fee = BigInt(amount)
      const cap = (bridged + fee) * 875n / 100000n
      dailyFees.add(token, fee < cap ? fee : cap, LABEL)
    }
  }
}

// MetaMask gas stations, funded by GAS_INCLUDED_FEE_WALLET: they prefund the user's gas or relay the user's redeemDelegations call,
// e.g. Ethereum 0x97d9918b6de6d02ab2d2442516294441ef44467dfd0e90301964938233fa9c5a prefunds, 0x3c43e76d5d64aa0257e4656d55f64f97213aed556dec9b15d3f9ee57f72fbf31 pays
const GAS_STATIONS = ['0xc066ac5d385419b1a8c43a0e146fa439837a8b8c', '0xb42f812a44c22cc6b861478900401ee759ebead6', '0xb01caea8c6c47bbf4f4b4c5080ca642043359c2e']
// https://support.metamask.io/manage-crypto/transactions/metamask-gas-station/
const GAS_INCLUDED_CHAINS: string[] = [CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.ARBITRUM, CHAIN.POLYGON, CHAIN.BASE, CHAIN.LINEA]
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

// the indexer rejects address lookups over more than 10,000 blocks
async function getTransactions(chain: string, addresses: string[], transactionType: 'from' | 'to', fromBlock: number, toBlock: number) {
  const limit = configs[chain].getTrasnactionLimit
  const txs: any[] = []
  for (let from_block = fromBlock; from_block <= toBlock; from_block += limit) {
    const to_block = Math.min(from_block + limit - 1, toBlock)
    txs.push(...(await retry({ chain, addresses, from_block, to_block, transactionType }) ?? []))
  }
  return txs
}

// Gas-included sends and dapp transactions: what the payer sends to GAS_INCLUDED_FEE_WALLET minus the gas a station fronted for it
async function addGasIncludedFees(options: FetchOptions, dailyFees: Balances) {
  const { chain } = options
  if (!GAS_INCLUDED_CHAINS.includes(chain)) return
  const blacklistTokens = getDefaultDexTokensBlacklisted(chain)
  const [from_block, to_block] = (await Promise.all([options.getFromBlock(), options.getToBlock()])).map(Number)
  const [transfers, stationTxs, nativeTxs, swaps, ...bridgeLogs] = await Promise.all([
    options.getLogs({ noTarget: true, eventAbi: 'event Transfer (address indexed from, address indexed to, uint256 value)', topics: [TRANSFER_TOPIC, null as any, '0x' + GAS_INCLUDED_FEE_WALLET.slice(2).padStart(64, '0')], entireLog: true }),
    getTransactions(chain, GAS_STATIONS, 'from', from_block, to_block),
    getTransactions(chain, [GAS_INCLUDED_FEE_WALLET], 'to', from_block, to_block),
    options.getLogs({ target: configs[chain].routerAddress, eventAbi: SWAP_EVENT, entireLog: true }),
    ...[FEE_EVENT, BRIDGE_EVENT].map((eventAbi) => options.getLogs({ targets: METABRIDGE[chain].spenders, eventAbi, entireLog: true })),
  ])
  // swap and bridge fees paid to this wallet are booked by the legs above
  const bookedTxs = new Set([swaps, ...bridgeLogs].flat().map((log: any) => log.transactionHash.toLowerCase()))

  // gas fronted per payment: the relay transaction's gas, or the prefund to the payer in the same block plus its gas
  const frontedGas: Record<string, bigint> = {}
  for (const tx of stationTxs) {
    const gas = BigInt(tx.gasUsed) * BigInt(tx.effectiveGasPrice ?? tx.gasPrice)
    const to = tx.to?.toLowerCase()
    if (to === DELEGATION_MANAGER) frontedGas[tx.hash.toLowerCase()] = gas
    else if (tx.status === 1 && BigInt(tx.value) > 0n) {
      const key = `${tx.blockNumber}-${to}`
      frontedGas[key] = (frontedGas[key] ?? 0n) + BigInt(tx.value) + gas
    }
  }

  const gasIncludedFees = options.createBalances()
  const paidKeys = new Set<string>()
  const addPayment = (hash: string, block: number, payer: string, token: string, amount: bigint) => {
    if (bookedTxs.has(hash)) return
    const key = frontedGas[hash] !== undefined ? hash : `${block}-${payer}`
    if (frontedGas[key] === undefined) return
    gasIncludedFees.add(token, amount, GAS_INCLUDED_LABEL)
    paidKeys.add(key)
  }
  for (const log of transfers) {
    const token = log.address.toLowerCase()
    if (log.data === '0x' || blacklistTokens.includes(formatAddress(token))) continue
    addPayment(log.transactionHash.toLowerCase(), Number(log.blockNumber), '0x' + log.topics[1].slice(26).toLowerCase(), token, BigInt(log.data))
  }
  for (const tx of nativeTxs) {
    if (tx.status === 1 && BigInt(tx.value) > 0n) addPayment(tx.hash.toLowerCase(), tx.blockNumber, tx.from.toLowerCase(), ADDRESSES.null, BigInt(tx.value))
  }
  for (const key of paidKeys) gasIncludedFees.subtractToken(ADDRESSES.null, frontedGas[key], GAS_INCLUDED_LABEL)

  // a window where the fronted gas exceeds the payments books nothing
  if (await gasIncludedFees.getUSDValue() > 0) dailyFees.addBalances(gasIncludedFees)
}

// EVM path reuses the shared aggregator fetch, then relabels the fee as a
// wallet trading fee (kept here so the shared aggregator output is untouched).
async function fetchEvm(options: FetchOptions) {
  const res: any = await fetchEvmBase(options)
  const dailyFees = res.dailyFees.clone(1, LABEL)
  await addMetaBridgeFees(options, dailyFees)
  await addGasIncludedFees(options, dailyFees)
  return {
    dailyVolume: res.dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

// The fee wallets and the 2026-09-30 move are documented in aggregators/metamask.ts. Their own sweeps are
// not fees: transfers sent by one of the wallets are excluded, and so are transfers in transactions one of
// them signed, because part of a sweep's swap output arrives straight from the pool.
async function fetchSol(options: FetchOptions) {
  const received = await getSolanaReceived({
    options,
    targets: SOLANA_FEE_WALLETS,
    blacklists: SOLANA_FEE_WALLETS,
    blacklist_signers: SOLANA_FEE_WALLETS,
  })
  const dailyFees = received.clone(1, LABEL)

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

const methodology = {
  Volume: 'Total token swap volumes by users using Metamask wallet.',
  Fees: 'All fees paid by users for trading, swapping, bridging and gas-included transactions in Metamask wallet.',
  Revenue: 'Fees collected by Metamask paid by users for trading, swapping, bridging and gas-included transactions in Metamask wallet.',
  ProtocolRevenue: 'Fees collected by Metamask paid by users for trading, swapping, bridging and gas-included transactions in Metamask wallet.',
}

const breakdownMethodology = {
  Fees: {
    [LABEL]: 'Fee users pay MetaMask on swaps, and on bridges and cross-chain swaps on Solana, Ethereum, BSC, Arbitrum, Base, Polygon, Optimism, Linea and Avalanche. Linea swaps count the fee each swap pays, which MetaMask reduces for some programs; swaps on the other EVM chains count the standard 0.875% of the amount sold. Network gas added to gasless swaps and gas-included bridges is excluded.',
    [GAS_INCLUDED_LABEL]: 'MetaMask fee included in the token network fee users pay for gas-included sends and dapp transactions on Ethereum, BSC, Arbitrum, Polygon, Base and Linea, net of the network gas MetaMask fronts for them.',
  },
  Revenue: {
    [LABEL]: 'Trading and bridging fees collected by MetaMask.',
    [GAS_INCLUDED_LABEL]: 'MetaMask fee on gas-included sends and dapp transactions, net of the network gas MetaMask fronts, collected by MetaMask.',
  },
  ProtocolRevenue: {
    [LABEL]: 'Trading and bridging fees collected by MetaMask.',
    [GAS_INCLUDED_LABEL]: 'MetaMask fee on gas-included sends and dapp transactions, net of the network gas MetaMask fronts, collected by MetaMask.',
  },
}

const adapter: Adapter = {
  version: 2,
  fetch: fetchEvm,
  pullHourly: true,
  dependencies: [Dependencies.ALLIUM],
  adapter: {
    ...configs,
    [CHAIN.SOLANA]: {
      fetch: fetchSol,
      start: '2025-08-12',
    },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
