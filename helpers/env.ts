const BOOL_KEYS = [
  'LLAMA_DEBUG_MODE',
]

const DEFAULTS: any = {
  ANKR_API_KEY: '79258ce7f7ee046decc3b5292a24eb4bf7c910d7e39b691384c7ce0cfb839a01',
  SPACESCAN_API_KEY: 'tkn1qqqhsdmkq3pzrcvt24sgpstsndz2z95qsetg4zchsdmkq3p9wqqqdr2u6a', // free-plan key for api.spacescan.io (Chia block lookups)
  ALTHEA_RPC: "https://althea-l1-archive.althea.systems:8545",
  BSC_RPC: 'https://bsc.rpc.sentio.xyz', // historical eth_call; public dataseed nodes prune state
  BSC_ARCHIVAL_RPC: 'https://bsc.rpc.sentio.xyz', // eth_getLogs; the SDK splits ranges over its 10,000-block limit
  // eth_getLogs: full archive, 10,000-block ranges. evm.cronos.org caps ranges at 2,000 blocks, so hourly windows fell
  // back to a random SDK RPC, and cronos-evm-rpc.publicnode.com is pruned: it answers older ranges with [] instead of an error.
  CRONOS_ARCHIVAL_RPC: 'https://cronos.rpc.sentio.xyz',
  // the SDK batches only 10 calls per multicall request on cronos. 300 returns the same results (7,500 calls on
  // mm-finance pairs at a 12h old block: 750 requests -> 25, same checksum) and a batch that is too heavy is split
  // and retried by the SDK. The uni-v2 forks here (mm-finance, cronaswap, crodex, ebisus-bay) sent 500-3,500 requests per run.
  CRONOS_MULTICALL_CHUNK_SIZE: '300',
  CRONOS_ZKEVM_ARCHIVAL_RPC: 'https://mainnet.zkevm.cronos.org', // eth_getLogs: cronos-zkevm.drpc.org answers 400 and 388.rpc.thirdweb.com 429s
  // eth_getLogs: sentry is the only endpoint with complete logs; polkachu and thirdweb answer [] for ranges that hold logs.
  INJECTIVE_ARCHIVAL_RPC: 'https://sentry.evm-rpc.injective.network',
  INJECTIVE_RPC: 'https://1776.rpc.thirdweb.com',
  JASPERVAULT_RPC: 'https://rpc.jaspervault.io',
  TEMPO_RPC: 'https://rpc.mainnet.tempo.xyz',
  TEMPO_ARCHIVAL_RPC: 'https://rpc.mainnet.tempo.xyz', // dRPC rejects even a 1,000-block fee-log window
  ETLK_RPC: 'https://node.mainnet.etherlink.com',
  // eth_getLogs: sentio serves 1,000-block ranges, the smallest chunk the SDK splits down to (999). node.mainnet.etherlink.com
  // and ankr cap ranges at 500 blocks, thirdweb at 112, and the explorer proxy 429s, so ~2,800-block hourly windows failed.
  ETLK_ARCHIVAL_RPC: 'https://etherlink.rpc.sentio.xyz,https://rpc.sentio.xyz/etherlink',
  // plasma is not on the logs indexer, and concurrent adapters exhausted every SDK default with 429s. onfinality 429s every request and
  // tatum allows 5 req/min (100-block getLogs), so both are dropped. rpc.plasma.to: archive, 25 req/s, 10,000-block getLogs;
  // tenderly: archive, getLogs has no block cap (20k results); thirdweb: archive, 1,000-block getLogs; swiftnodes: 2 req/s demo plan
  PLASMA_WHITELISTED_RPC: 'https://rpc.plasma.to,https://plasma.gateway.tenderly.co,https://9745.rpc.thirdweb.com,https://rpc.swiftnodes.io/rpc/plasma',
  PLASMA_RPC_MAX_PARALLEL: '5',
  PLASMA_RPC_GET_LOGS_CONCURRENCY_LIMIT: '2',
  ZETA_RPC: "https://zetachain-evm.blockpi.network/v1/rpc/public,https://zetachain-mainnet-archive.allthatnode.com:8545",
  SOMNIA_ARCHIVAL_RPC: 'https://explorer.somnia.network/api/eth-rpc',
  CAMP_RPC: 'https://rpc-mainnet.campnetwork.xyz',
  ERA_RPC: 'https://mainnet.era.zksync.io,https://zksync.drpc.org,https://1rpc.io/zksync2-era',
  SVM_RPC: "https://rpc.cosvm.net",
  XLAYER_RPC: "https://xlayerrpc.okx.com",
  '0G_ARCHIVAL_RPC': "https://0g.drpc.org,https://16661.rpc.thirdweb.com",
  '0G_RPC': "https://0g.drpc.org,https://16661.rpc.thirdweb.com",
  BITLAYER_RPC: "https://rpc.bitlayer.org,https://rpc.ankr.com/bitlayer,https://rpc.bitlayer-rpc.com,https://rpc-bitlayer.rockx.com",
  // eth_call at a past block: rpc.coredao.org, zan and the other SDK defaults prune state ("missing trie node"), and drpc/thirdweb
  // 429 under load. rpcar.coredao.org is Core's own archive node, so it leads (the sdk sends past-block calls to the first RPC first).
  CORE_RPC: 'https://rpcar.coredao.org',
  // merlin has no multicall contract in the sdk, so every call is its own request (avalon: ~120 per hourly run) and rpc.merlinchain.io
  // and drpc answer 429 under the sdk's default 100 parallel requests. The explorer proxy serves past-block state as a second endpoint.
  MERLIN_RPC: 'https://rpc.merlinchain.io,https://scan.merlinchain.io/api/eth-rpc',
  MERLIN_RPC_MAX_PARALLEL: '10',
  PLANQ_RPC: "https://planq-rpc.nodies.app,https://jsonrpc.planq.nodestake.top",
  VELAS_RPC: 'https://evmexplorer.velas.com/rpc', // the /api/eth-rpc proxy stopped serving eth_getBlockByNumber ("Action not found")
  HARMONY_RPC: 'https://explorer.harmony.one/api/eth-rpc',
  SMARTBCH_RPC: 'https://smartscout.cash//api/eth-rpc',
  HYPERLIQUID_RPC: 'https://rpc.purroofgroup.com',
  FUSE_RPC: 'https://explorer-node.fuse.io',
  SWELLCHAIN_ARCHIVAL_RPC: 'https://explorer.swellnetwork.io/api/eth-rpc',
  PULSECHAIN_ARCHIVAL_RPC: 'https://api.scan.pulsechain.com/api/eth-rpc',
  // nodes with full log history: rpc.degenprotocol.io in the sdk list answers older ranges with 0 logs and no error
  PULSE_RPC: 'https://rpc.pulsechain.com,https://369.rpc.thirdweb.com,https://rpc.pulseheartbeat.com',
  XRPL_EVM_RPC: 'https://explorer.xrplevm.org/api/eth-rpc',
  MANTLE_ARCHIVAL_RPC: 'https://rpc.mantle.xyz,https://mantle.api.pocket.network', // full log history; most public Mantle RPCs reject eth_getLogs without an address
  GATELAYER_RPC: 'https://www.gatescan.org/gatelayer/api/eth-rpc',
  // the dataseed hosts, rpc.kubchain.io and kubscan all answer 403 to the production runner, so rpc.bitkubchain.io
  // (5,000-block getLogs) leads
  BITKUB_WHITELISTED_RPC: 'https://rpc.bitkubchain.io,https://dataseed.bitkubchain.org,https://dataseed.bitkubchain.io,https://rpc.kubchain.io,https://www.kubscan.com/api/eth-rpc',
  BITKUB_RPC_MAX_PARALLEL: '10',
  BITKUB_RPC_GET_LOGS_CONCURRENCY_LIMIT: '10',
  // the SDK only knows 8822.rpc.thirdweb.com for IOTA EVM, which 429s under hourly load; the chain's own RPC is an archive node
  IOTAEVM_RPC: 'https://json-rpc.evm.iotaledger.net',
  XDC_RPC: 'https://rpc.xdc.network,https://rpc.ankr.com/xdc', // xinfin.network endpoints 403, rpc.xdc.org stale ~2 months, xdcrpc.com load-balances onto stale/rate-limited backends
  XDC_ARCHIVAL_RPC: 'https://rpc.xdc.network', // archival + answers eth_getLogs over 5000 blocks
  // blockscout proxy first: it is the only public endpoint still serving historical state (eth_call at a past block).
  // songbird-api.flare.network, rpc.au.cc and thirdweb now answer "missing trie node" even 100 blocks back, tatum gates eth_call behind a paid plan, sgb.ftso.com.au times out
  SONGBIRD_RPC: 'https://songbird-explorer.flare.network/api/eth-rpc,https://songbird-api.flare.network/ext/C/rpc',
  SONGBIRD_ARCHIVAL_RPC: 'https://rpc.au.cc/songbird,https://songbird-explorer.flare.network/api/eth-rpc', // for getLogs: rpc.au.cc handles 5000-block ranges uncapped, blockscout proxy as fallback (caps at 1000 logs)
  FLARE_WHITELISTED_RPC: 'https://rpc.ankr.com/flare,https://flare.rpc.thirdweb.com',
  FLARE_RPC_MAX_PARALLEL: '10', // thirdweb and rpc.au.cc answer 429 under the sdk's default 100 parallel requests (hourly runs fire 24 windows at once)
  FLARE_RPC_GET_LOGS_CONCURRENCY_LIMIT: '5',
  ENI_RPC: 'https://rpc2.eniac.network,https://rpc1.eniac.network',
  IOTEX_WHITELISTED_RPC: 'https://archive-mainnet.iotex.io,https://babel-api.mainnet.iotex.io,https://babel-api.mainnet.iotex.one',
  SHIBARIUM_WHITELISTED_RPC: 'https://rpc.shibarium.shib.io,https://shibariumscan.io/api/eth-rpc',
  LUKSO_WHITELISTED_RPC: 'https://rpc.mainnet.lukso.network,https://explorer.execution.mainnet.lukso.network/api/eth-rpc',
  VECHAIN_WHITELISTED_RPC: 'https://mainnet.rpc.vechain.org,https://rpc-mainnet.vechain.energy',
  CONFLUX_WHITELISTED_RPC: 'https://evm.confluxrpc.com,https://evmmain-global.confluxrpc.com', // drops the SDK's blockpi fallback, which prunes history and lags behind head
  CONFLUX_RPC_MAX_PARALLEL: '5', // both hosts reject bursts over 5 requests
  CONFLUX_RPC_GET_LOGS_CONCURRENCY_LIMIT: '2',
  DOMA_ARCHIVAL_RPC: 'https://rpc.doma.xyz',
  DOMA_RPC_GET_LOGS_CONCURRENCY_LIMIT: '2',
  WEMIX_ARCHIVAL_RPC: 'https://api.wemix.com',
  // eth_getLogs without a contract address (topic-only scans): nodies caps ranges at 50 blocks, publicnode requires an address,
  // drpc answers 400 and onfinality/thirdweb/swiftnodes 429. The chain's own RPC serves them over 100,000+ block ranges.
  METIS_ARCHIVAL_RPC: 'https://andromeda.metis.io/?owner=1088',
  TOMOCHAIN_ARCHIVAL_RPC: 'https://rpc.viction.xyz',
  ROBINHOOD_RPC: 'https://rpc.mainnet.chain.robinhood.com',
  // Order matters. eth_call at the latest block is served well by all three, but an eth_call at a
  // PAST block is served only by drpc: blockdaemon answers "state at block N is pruned" and
  // rpc.mainnet.arc.io 429s every archival read, even a single batch of 50 after sitting idle.
  // drpc therefore leads, and is also the fastest of the three at the latest block.
  ARC_RPC: 'https://rpc.drpc.mainnet.arc.io,https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io',
  ARC_RPC_CHAIN_ID: '5042',
  // same value and reasoning as DefiLlama-Adapters projects/helper/env.js: 300 calls per batch return the same results
  // as the SDK default of 50 on drpc, rpc.mainnet.arc.io and blockdaemon, with 6x fewer requests (uniswap-v3 alone sent ~900 per run on arc)
  ARC_MULTICALL_CHUNK_SIZE: '300',
  ARC_ARCHIVAL_RPC: 'https://rpc.arc-scan.org,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.nodeflare.app/arc/public', // public archive fallbacks; use <=100k-block log ranges
  WORLD_MOBILE_RPC: 'https://worldmobilechain-mainnet.g.alchemy.com/public', // the sdk has no world_mobile provider; serves archive state
  ELYSIUM_RPC: 'https://rpc.elysium.kinetiq.xyz',
  ELYSIUM_RPC_CHAIN_ID: '99901',
  ELYSIUM_RPC_MAX_PARALLEL: '5',
  ELYSIUM_RPC_GET_LOGS_CONCURRENCY_LIMIT: '1',
  ELYSIUM_RPC_MULTICALL_V3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  QUAI_RPC_GET_LOGS_CONCURRENCY_LIMIT: '5', // rpc.quai.network answers "too many concurrent log queries" between 10 and 20 parallel getLogs
  RISE_ARCHIVAL_RPC: 'https://explorer.risechain.com/api/eth-rpc', // public rpc.risechain.com caps eth_getLogs at 5000 blocks
  RISE_RPC_MULTICALL_V3: '0xcA11bde05977b3631167028862bE2a173976CA11', // OP-stack preinstall, deployed at block 1; the sdk has no rise entry, so multiCalls ran as single calls and hit 429s
  STY_RPC: 'https://rpc.ankr.com/story_mainnet,https://1514.rpc.thirdweb.com', // storyrpc.io / datarpc.io prune state after ~5000 blocks; these two answer historical eth_call
  STRATO_RPC: 'https://app.strato.nexus/rpc', // noderpc.strato.nexus/rpc (SDK default) stalls hours behind head
  RONIN_RPC: 'https://ronin.gateway.tenderly.co,https://gateway.tenderly.co/public/ronin',
  RSK_RPC: 'https://rootstock.blockscout.com/api/eth-rpc', // the rsk hosts in providers.json have no eth_getLogs, this blockscout proxy does
  GENSYN_RPC: 'https://gensyn-mainnet.explorer.alchemy.com/api/eth-rpc', // blockscout eth-rpc proxy
  SHIDO_RPC: 'https://shidoscan.net/api/eth-rpc,https://evm.shidoscan.net', // second host added: shido block lookups fail intermittently in production with only the first
  BITCICHAIN_RPC: 'https://rpc.bitci.com', // chainId 1907; the sdk only knows this chain as "bitci"
  SAGA_RPC: "https://sagaevm.jsonrpc.sagarpc.io",
  SAGA_WHITELISTED_RPC: 'https://sagaevm-archive.jsonrpc.sagarpc.io',
  MERLIN_RPC_MULTICALL_V3: '0x46063722c010AF39E465d286B84936A12aFb81F0',
  CANTO_RPC: 'https://canto.gravitychain.io', // tuber.build/api/eth-rpc now 403s; chain halted 2026-08-10 (no blocks since)
  APTOS_RPC: 'https://aptos-rest.publicnode.com,https://fullnode.mainnet.aptoslabs.com', // aptoslabs 429s after a few hundred requests per 5 min
  // Viction: canonical Multicall3 is deployed (since block 87169904) but missing from the SDK deployment map, so every call
  // went out as a single eth_call (rabbitswap-v3: ~5k calls per run). Drop this once the SDK map carries tomochain.
  TOMOCHAIN_RPC_MULTICALL_V3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  SOLANA_RPC: "https://api.mainnet-beta.solana.com",
  NEAR_RPC: "https://free.rpc.fastnear.com,https://rpc.mainnet.near.org", // near.lava.build answers 410 (discontinued)
  STARKNET_RPC: "https://api.zan.top/public/starknet-mainnet",
  VIRTUS_BACKEND_BASE: 'https://back.virtus-protocol.com/api',
  // the previous default token is rejected by Blockfrost ("Invalid project token", 403); this is the one the TVL adapters repo uses
  BLOCKFROST_PROJECT_ID: 'mai'+'nnetkI9zWvNxCmBGj2o3'+'afH8b0MYqkmX4xJS',
  SAUCERSWAP_API_KEY: 'api262369f52fef0cf082bc1a24d89c5',
  HYDRADX_BLOCK_LOW: '7036666',
  DERIVE_API_KEY: '0485a970adfdf963bca' + '126b3ddbc52eb6570aa3' + '5169fa6a2157dd76cbfacd1bb',
  DEBUG_BREAKDOWN_FEES: true,
  SUI_GRAPH_RPC: 'https://graphql.mainnet.sui.io/graphql',
  QOM_CHAIN_RPC: 'https://evm.qomswap.io,https://rpc.qomx.io',
}

export const ENV_KEYS = new Set([
  ...BOOL_KEYS,
  ...Object.keys(DEFAULTS),
  'DUNE_API_KEYS',
  'DUNE_RESTRICTED_MODE',
  'ALLIUM_API_KEY',
  'BIT_QUERY_API_KEY',
  'SMARDEX_SUBGRAPH_API_KEY',
  'PROD_VYBE_API_KEY',
  'PERENNIAL_V2_SUBGRAPH_API_KEY',
  'LEVANA_API_KEY',
  'ZEROx_API_KEY',
  'ZEROX_API_KEY',
  'AGGREGATOR_0X_API_KEY',
  'SUI_RPC',
  'OKX_API_KEY',
  'ALCHEMIX_KEY',
  'RELAY_API_KEY',
  'CCIP_API_KEY',
  'ALCHEMIX_SECRET',
  'STARBASE_API_KEY',
  'ENSO_API_KEY',
  'NUMIA_API_KEY',
  'CAMELOT_API_KEY',
  'TRADERJOE_API_KEY',
  'MULTIVERSX_USERS_API_KEY',
  'BLOCKSCOUT_BULK_MODE',
  'CG_KEY',
  'METAPLEX_API_KEY',
  'DEFIAPP_API_KEY',
  'GATESWAP_DEFILLAMA_API_KEY',
  'SMARDEX_SUBGRAPH_API_KEY',
  'VIRTUS_BACKEND_BASE',
  'DUNE_BULK_MODE',
  'DUNE_BULK_MODE_BATCH_TIME',
  'LLAMA_HL_INDEXER',
  'SAUCERSWAP_API_KEY',
  'VOLO_VAULT_API_KEY',
  'TREADTOOLS_API_KEY',
  'PROXY_AUTH',
  'DERIVE_API_KEY',
  'DECIBEL_API_KEY',
  'SPACESCOPE_API_KEY',
  'DEEPTRADE_API_KEY',
  'HYPERSWAP_API_KEY',
  'MIRACLETRADE_API_KEY',
  'FRED_API_KEY',
  'SUBSCAN_API_KEY',
  'PEARL_BLOCKBOOK_API',
  'OKLINK_API_KEY',
  'TRONSCAN_API_KEY',
  'ROBINHOOD_RPC',
  'INTERNAL_API_KEY',
  'DE1_API_KEY',
  'MERKL_API_KEY',
])

// This is done to support both ZEROx_API_KEY and ZEROX_API_KEY
if (!process.env.ZEROX_API_KEY) process.env.ZEROX_API_KEY = process.env.ZEROx_API_KEY

// RPC providers that shut down for good. A url on one of these hosts fails every call (Blast API answers 403 "no longer available"),
// and the sdk still tries it first, so it is dropped from any <CHAIN>_RPC / <CHAIN>_ARCHIVAL_RPC the runner env still carries.
const DEAD_RPC_HOSTS = ['blastapi.io']
Object.keys(process.env).forEach(key => {
  if (!key.endsWith('_RPC')) return
  const urls = String(process.env[key]).split(',')
  const alive = urls.filter(url => !DEAD_RPC_HOSTS.some(host => url.includes(host)))
  if (alive.length === urls.length) return
  if (alive.length) process.env[key] = alive.join(',')
  else delete process.env[key] // falls back to DEFAULTS below, then to the sdk's own list
})

Object.keys(DEFAULTS).forEach(i => {
  if (!process.env[i]) process.env[i] = DEFAULTS[i] // this is done to set the chain RPC details in @defillama/sdk
})


export function getEnv(key: string): any {
  if (!ENV_KEYS.has(key)) throw new Error(`Unknown env key: ${key}`)
  const value = process.env[key] ?? DEFAULTS[key]
  return BOOL_KEYS.includes(key) ? !!value : value
}
