import { Balances } from "@defillama/sdk";
import { Adapter, Dependencies, FetchOptions } from "../adapters/types";
import { fetch as fetchEvmBase, configs, SOLANA_FEE_WALLETS } from "../aggregators/metamask";
import { getSolanaReceived } from "../helpers/token";
import { CHAIN } from "../helpers/chains";

const LABEL = 'Wallet Service Fees'

// Bridges and cross-chain swaps do not go through the swap router. MetaMask's Bridge API
// (bridge.api.cx.metamask.io/getQuote) quotes them with trade.to = a per-chain MetaBridge contract and
// feeData.metabridge {quoteBpsFee: 87.5, recipient}. The MetaBridge hands the user's tokens to its spender (its
// spender() view), which in the same transaction pays the fee and emits Fee(token, recipient, amount), then sends the
// rest to the bridge provider and emits Bridge(..., srcToken, ..., amount). The events cover native fees too, which
// leave no Transfer log. e.g. Base 0x46f75c490e5deeb608a64a14b5a6d76de7ebfd55a249c9edcc8b2d40819890ca: 4,375 of
// 500,000 USDC (0.875%) to the recipient. On gas-included bridges the fee goes to MetaMask's swap fee wallet instead,
// topped up with the network gas, e.g. Ethereum 0x0a3e7a4fca516adfdba84ce2aabe939606004053a33495cef37182b3e01179df;
// there only 87.5 bps of what the spender received (fee + bridged amount) is counted.
// On Linea the spender paid 0xb87644b0bd6af792c022dc4958b3faaa84d74d08 until 2026 and pays the Bridge API's
// recipient 0x5a3482713051b71f1daeb532567121546ff650f9 now. Fees the spender pays to any other address are not counted.
// Spenders created 2023-09-15 (Base 2023-10-04, Linea 2023-10-04).
const METABRIDGE: Record<string, { spender: string, recipients: string[], start: string }> = {
  [CHAIN.ETHEREUM]: { spender: '0x9a47f3289794e9bbc6a3c571f6d96ad4e7baed16', recipients: ['0xe6b738da243e8fa2a0ed5915645789add5de5152'], start: '2023-09-15' },
  [CHAIN.BSC]: { spender: '0xdc9a3a73bb728cd540a0e16accfa20c88e69c28b', recipients: ['0x3f3b5145744bf7bdd9db75b1ff81364698cd38be'], start: '2023-09-15' },
  [CHAIN.ARBITRUM]: { spender: '0x7a70cb77a12fa2dc3fa1bc1dcbca4c79db71a289', recipients: ['0x56ca675c3633cc16bd6849e2b431d4e8de5e23bf'], start: '2023-09-15' },
  [CHAIN.BASE]: { spender: '0xa5c1ce365ddb5a91ff466774ec4bdf8f97cb9f55', recipients: ['0x675d5cebae87ecb8acc7f057e95156f7be9697d1'], start: '2023-10-04' },
  [CHAIN.POLYGON]: { spender: '0xfb7c744da69aef11dfb54f31d9db12a3b086b025', recipients: ['0xf2446da67fe63efcd0179275937800f0a3828616'], start: '2023-09-15' },
  [CHAIN.OPTIMISM]: { spender: '0x1d3960155fc7aeec56fed24b109a21fcdf78a21e', recipients: ['0x716a8b9dd056055c84b7a2ba0a016099465a5187'], start: '2023-09-15' },
  [CHAIN.LINEA]: { spender: '0x3913a8aca88c946284abbe7ab2ed671c6603de20', recipients: ['0x5a3482713051b71f1daeb532567121546ff650f9', '0xb87644b0bd6af792c022dc4958b3faaa84d74d08'], start: '2023-10-04' },
  [CHAIN.AVAX]: { spender: '0xf3e6bb4227c0040e0e274388269ee3cec1de8447', recipients: ['0x68e21357555a15cd9df624f3bfb7aed0eae167e9'], start: '2023-09-15' },
}
const GAS_INCLUDED_FEE_WALLET = '0xe3478b0bb1a5084567c319096437924948be1964'
const FEE_EVENT = 'event Fee(address token, address recipient, uint256 amount)'
const BRIDGE_EVENT = 'event Bridge(address user, address adapter, uint256 destChainId, address srcToken, address destToken, uint256 amount)'

async function addMetaBridgeFees(options: FetchOptions, dailyFees: Balances) {
  const config = METABRIDGE[options.chain]
  if (!config || options.endTimestamp <= Date.parse(config.start) / 1e3) return
  const { spender, recipients } = config

  const [fees, bridges] = await Promise.all([
    options.getLogs({ target: spender, eventAbi: FEE_EVENT, onlyArgs: false }),
    options.getLogs({ target: spender, eventAbi: BRIDGE_EVENT, onlyArgs: false }),
  ])
  const bridgesByTx: Record<string, any[]> = {}
  for (const log of bridges) (bridgesByTx[log.transactionHash.toLowerCase()] ??= []).push(log)

  for (const log of fees) {
    const { token, recipient: to, amount } = log.args
    const wallet = to.toLowerCase()
    if (recipients.includes(wallet)) {
      dailyFees.add(token, amount, LABEL)
    } else if (wallet === GAS_INCLUDED_FEE_WALLET) {
      // the Bridge event that follows this Fee in the same transaction carries the amount sent on to the provider
      const index = Number(log.logIndex ?? log.index)
      const bridge = (bridgesByTx[log.transactionHash.toLowerCase()] ?? [])
        .filter((b: any) => Number(b.logIndex ?? b.index) > index && b.args.srcToken.toLowerCase() === token.toLowerCase())
        .sort((a: any, b: any) => Number(a.logIndex ?? a.index) - Number(b.logIndex ?? b.index))[0]
      if (!bridge) throw new Error(`MetaBridge fee without a Bridge event on ${options.chain}: ${log.transactionHash}`)
      const fee = BigInt(amount)
      const cap = (BigInt(bridge.args.amount) + fee) * 875n / 100000n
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
    [LABEL]: 'Fees paid by users for trading, swapping and bridging in the MetaMask wallet: 0.875% of swaps through the MetaMask router, and on Ethereum, BSC, Arbitrum, Base, Polygon, Optimism, Linea and Avalanche the 0.875% fee the MetaBridge spender pays MetaMask on bridges and cross-chain swaps (on gas-included bridges, the part above 0.875% that covers network gas is not counted).',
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
