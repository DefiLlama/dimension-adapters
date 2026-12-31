import { queryAllium } from "../helpers/allium";
import fetchURL, { httpGet } from "../utils/fetchURL";
import { ProtocolType } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createEvmChainNewUsersFetcher, createEvmChainUsersFetcher, createUrlRpcSenders, EVM_CHAIN_METRIC_CONFIGS } from "../helpers/evmChainFees";
import { blockscoutStatsExports } from "./utils/blockscoutStats";
import { feeHistoryUsersExports } from "./utils/feeHistoryUsers";
import { routescanStatsExports } from "./utils/routescanStats";
import { somniaStatsExports } from "./utils/somniaStats";
import { subscanStatsExports } from "./utils/subscanStats";

async function solanaUsers(start: number, end: number) {
  const queryId = await queryAllium(`select count(DISTINCT signer) as usercount, count(txn_id) as txcount from solana.raw.transactions where BLOCK_TIMESTAMP > TO_TIMESTAMP_NTZ(${start}) AND BLOCK_TIMESTAMP < TO_TIMESTAMP_NTZ(${end}) and success=true and is_voting=false`)
  return queryId
}


const toIso = (d: number) => new Date(d * 1e3).toISOString()
function coinmetricsData(assetID: string) {
  return async (start: number, end: number) => {
    const dayTimestamp = Math.floor((end - 1) / 86400) * 86400;
    const activeUsersResult = (await httpGet(`https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?page_size=10000&metrics=AdrActCnt&assets=${assetID}&start_time=${toIso(start - 24 * 3600)}&end_time=${toIso(end + 24 * 3600)}`)).data;
    const txcountResult = (await httpGet(`https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?page_size=10000&metrics=TxCnt&assets=${assetID}&start_time=${toIso(start - 24 * 3600)}&end_time=${toIso(end + 24 * 3600)}`)).data;

    const activeUsersDatapoint = activeUsersResult.find((item: any) => new Date(item.time).getTime() === dayTimestamp * 1e3)
    const txcountDatapoint = txcountResult.find((item: any) => new Date(item.time).getTime() === dayTimestamp * 1e3)

    if (!activeUsersDatapoint || !txcountDatapoint) {
      throw new Error(`Failed to fetch CoinMetrics data for ${assetID} on ${toIso(dayTimestamp)}, no exact-date data`);
    }

    const activeUsers = parseFloat(activeUsersDatapoint['AdrActCnt']);
    const txcount = parseFloat(txcountDatapoint['TxCnt']);

    return [{
      usercount: activeUsers,
      txcount: txcount,
    }];
  }
}

async function elrondUsers(start: number, end: number) {
  const usersResult = await fetchURL(`https://tools.multiversx.com/growth-api/explorer/analytics/active-users?range=all`)
  const usersDataToday = usersResult.data.find((d: any) => d.timestamp >= start && d.timestamp < end)
  const txcountResult = await fetchURL(`https://tools.multiversx.com/growth-api/explorer/analytics/token-transfers?range=all`)
  const txcountDataToday = txcountResult.data.find((d: any) => d.timestamp >= start && d.timestamp < end)
  return [{
    usercount: usersDataToday.value,
    txcount: txcountDataToday.value,
  }];
}

function getAlliumUsersChain(chain: string) {
  return async (start: number, end: number) => {
    let fromField = chain === "starknet" ? "sender_address" : "from_address"
    const queryId = await queryAllium(`select count(DISTINCT ${fromField}) as usercount, count(hash) as txcount from ${chain}.raw.transactions where BLOCK_TIMESTAMP > TO_TIMESTAMP_NTZ(${start}) AND BLOCK_TIMESTAMP < TO_TIMESTAMP_NTZ(${end})`)
    return queryId
  }
}

function getAlliumNewUsersChain(chain: string) {
  return async (start: number, end: number) => {
    let fromField = chain === "starknet" ? "sender_address" : "from_address"
    const queryId = await queryAllium(`select count(DISTINCT ${fromField}) as usercount from ${chain}.raw.transactions where nonce = 0 and BLOCK_TIMESTAMP > TO_TIMESTAMP_NTZ(${start}) AND BLOCK_TIMESTAMP < TO_TIMESTAMP_NTZ(${end})`)
    return queryId
  }
}

type ChainUserConfig = {
  name: string,
  id: string,
  chain: string,
  protocolType?: ProtocolType,
  start?: string,
  deadFrom?: string,
  getUsers?: (start: number, end: number) => Promise<any>,
  getNewUsers?: (start: number, end: number) => Promise<any>,
}

const alliumChainMap: Record<string, string> = {
  arbitrum: CHAIN.ARBITRUM,
  ethereum: CHAIN.ETHEREUM,
  optimism: CHAIN.OPTIMISM,
  polygon: CHAIN.POLYGON,
  tron: CHAIN.TRON,
  base: CHAIN.BASE,
  scroll: CHAIN.SCROLL,
  polygon_zkevm: CHAIN.POLYGON_ZKEVM,
  bsc: CHAIN.BSC,
  megaeth: CHAIN.MEGAETH,
  katana: CHAIN.KATANA,
  abstract: CHAIN.ABSTRACT,
  linea: CHAIN.LINEA,
  manta_pacific: CHAIN.MANTA,
  ronin: CHAIN.RONIN,
  sonic: CHAIN.SONIC,
  berachain: CHAIN.BERACHAIN,
  monad: CHAIN.MONAD,
  sei: CHAIN.SEI,
  core: CHAIN.CORE,
  tempo: CHAIN.TEMPO,
  stable: CHAIN.STABLE,
  x_layer: CHAIN.XLAYER,
  zora: CHAIN.ZORA,
  flynet: CHAIN.FLYNET,
  educhain: CHAIN.EDU_CHAIN,
  bob: CHAIN.BOB,
  apechain: CHAIN.APECHAIN,
  arbitrum_nova: CHAIN.ARBITRUM_NOVA,
  arc: CHAIN.ARC,
  plasma: CHAIN.PLASMA,
  metis: CHAIN.METIS,
}

const alliumDeadFrom: Record<string, string> = {
  educhain: "2026-12-23", // EDU Chain sunset
}

const alliumExports = Object.keys(alliumChainMap).map(c => ({ name: c, id: c, getUsers: getAlliumUsersChain(c), getNewUsers: getAlliumNewUsersChain(c), chain: alliumChainMap[c], type: 'chain', deadFrom: alliumDeadFrom[c] }))

const evmChainMetricConfigKeys = ["core", "bifrost-network", "coti", "hemi"] as const;
const evmChainNewUsersConfigKeys: string[] = ["bifrost-network", "coti", "hemi"];
const evmChainMetricExports = evmChainMetricConfigKeys.map((name) => {
  const config = EVM_CHAIN_METRIC_CONFIGS[name];
  return {
    name,
    chain: config.chain,
    getUsers: createEvmChainUsersFetcher(config),
    getNewUsers: evmChainNewUsersConfigKeys.includes(name) ? createEvmChainNewUsersFetcher(config) : undefined,
    start: config.start,
    id: name,
  };
});

export default [
  {
    name: "adi",
    id: "adi",
    chain: CHAIN.ADI,
    start: "2025-11-25",
    getUsers: createEvmChainUsersFetcher({
      chain: CHAIN.ADI,
      rpcSenders: createUrlRpcSenders(["https://rpc.adifoundation.ai"]), // adi.drpc.org free plan rejects JSON-RPC batches over 3 calls
    }),
  },
  {
    name: "solana",
    chain: CHAIN.SOLANA,
    getUsers: solanaUsers,
    id: "solana"
  },
  {
    name: "elrond",
    chain: CHAIN.ELROND,
    getUsers: elrondUsers,
    id: "elrond"
  },
  // https://coverage.coinmetrics.io/asset-metrics/AdrActCnt
  {
    name: "bitcoin",
    chain: CHAIN.BITCOIN,
    getUsers: coinmetricsData("btc"),
    id: "bitcoin"
  },
  {
    name: "litecoin",
    chain: CHAIN.LITECOIN,
    getUsers: coinmetricsData("ltc"),
    id: "litecoin"
  },
  {
    name: "cardano",
    chain: CHAIN.CARDANO,
    getUsers: coinmetricsData("ada"),
    id: "cardano"
  },
  {
    name: "algorand",
    chain: CHAIN.ALGORAND,
    getUsers: coinmetricsData("algo"),
    id: "algorand"
  },
  {
    name: "doge",
    chain: CHAIN.DOGE,
    getUsers: coinmetricsData("doge"),
    id: "doge"
  },
  {
    name: "bch",
    chain: CHAIN.BITCOIN_CASH,
    getUsers: coinmetricsData("bch"),
    id: "bch"
  },
  {
    name: "dash",
    chain: CHAIN.DASH,
    getUsers: coinmetricsData("dash"),
    id: "dash"
  },
  // {
  //     name: "bsv",
  //     chain: CHAIN.BITCOIN_SV,
  //     getUsers: coinmetricsData("bsv"),
  //     id: "bsv"
  // },
  {
    name: "xrpl",
    chain: CHAIN.RIPPLE,
    getUsers: coinmetricsData("xrp"),
    id: "xrpl"
  },
  {
    name: "icp",
    chain: CHAIN.ICP,
    getUsers: coinmetricsData("icp"),
    id: "icp"
  },
  {
    name: "zcash",
    chain: CHAIN.ZEC,
    getUsers: coinmetricsData("zec"),
    id: "zcash"
  },
].map(chain => ({
  name: chain.name,
  id: (chain as any).id ?? `chain#${chain.name}`,
  type: "chain",
  chain: chain.chain,
  getUsers: (start: number, end: number) => chain.getUsers(start, end).then(u => typeof u === "object" ? u : ({ all: { users: u } })),
} as ChainUserConfig)).concat(alliumExports, blockscoutStatsExports, feeHistoryUsersExports, routescanStatsExports, somniaStatsExports, subscanStatsExports, evmChainMetricExports)
