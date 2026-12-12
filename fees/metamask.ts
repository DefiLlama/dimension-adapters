import { Balances } from "@defillama/sdk";
import { Adapter, Dependencies, FetchOptions } from "../adapters/types";
import { fetch as fetchEvmBase, configs, SOLANA_FEE_WALLETS } from "../aggregators/metamask";
import { getSolanaReceived } from "../helpers/token";
import { CHAIN } from "../helpers/chains";
import { getDefaultDexTokensBlacklisted } from "../helpers/lists";
import { formatAddress } from "../utils/utils";

const LABEL = 'Wallet Service Fees'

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
// gas-included bridges pay the fee plus the network gas here, e.g. Ethereum 0x0a3e7a4fca516adfdba84ce2aabe939606004053a33495cef37182b3e01179df
const GAS_INCLUDED_FEE_WALLET = '0xe3478b0bb1a5084567c319096437924948be1964'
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

// EVM path reuses the shared aggregator fetch, then relabels the fee as a
// wallet trading fee (kept here so the shared aggregator output is untouched).
async function fetchEvm(options: FetchOptions) {
  const res: any = await fetchEvmBase(options)
  const dailyFees = res.dailyFees.clone(1, LABEL)
  await addMetaBridgeFees(options, dailyFees)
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
  Fees: 'All fees paid by users for trading, swapping, bridging in Metamask wallet.',
  Revenue: 'Fees collected by Metamask paid by users for trading, swapping, bridging in Metamask wallet.',
  ProtocolRevenue: 'Fees collected by Metamask paid by users for trading, swapping, bridging in Metamask wallet.',
}

const breakdownMethodology = {
  Fees: {
    [LABEL]: 'Fee users pay MetaMask on swaps, and on bridges and cross-chain swaps on Solana, Ethereum, BSC, Arbitrum, Base, Polygon, Optimism, Linea and Avalanche; the network gas added on gas-included bridges is excluded. On Linea swaps it is the fee each swap pays MetaMask (reduced or waived for some programs and promotions), and on gasless swaps, whose fee includes the network gas, it is capped at the standard 0.875%; on the other EVM chains swaps are counted at the standard 0.875% of the amount sold.',
  },
  Revenue: {
    [LABEL]: 'Trading and bridging fees collected by MetaMask.',
  },
  ProtocolRevenue: {
    [LABEL]: 'Trading and bridging fees collected by MetaMask.',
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
