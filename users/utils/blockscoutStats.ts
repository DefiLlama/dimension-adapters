import { httpGet } from "../../utils/fetchURL";
import { CHAIN } from "../../helpers/chains";

// Some Blockscout stats hosts sit behind Cloudflare and 403 datacenter IPs
// unless a browser User-Agent is sent.
const headers = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" };

type ChainConfig = {
  chain: string;
  baseUrl: string;
  statsUrl?: string;
  version: 1 | 2;
  start?: string;
  deadFrom?: string;
};

const blockscoutStatsChains: Record<string, ChainConfig> = {
  ancient8: { chain: CHAIN.ANCIENT8, baseUrl: "https://explorer-ancient8-mainnet-0.t.conduit.xyz", version: 1, deadFrom: "2026-07-24" },
  astar: { chain: CHAIN.ASTAR, baseUrl: "https://astar.blockscout.com", version: 2 },
  aurora: { chain: CHAIN.AURORA, baseUrl: "https://aurorascan.dev", version: 2 },
  boba: { chain: CHAIN.BOBA, baseUrl: "https://blockscout.boba.network", version: 2 },
  bsquared: { chain: CHAIN.BSQUARED, baseUrl: "https://explorer.bsquared.network", statsUrl: "https://stats-blockscout.bsquared.network", version: 1, start: "2024-04-15" },
  celo: { chain: CHAIN.CELO, baseUrl: "https://celo.blockscout.com", version: 2 },
  corn: { chain: CHAIN.CORN, baseUrl: "https://explorer-corn-maizenet.t.conduit.xyz", version: 1 },
  // coti: { chain: CHAIN.COTI, baseUrl: "https://mainnet.cotiscan.io", version: 2 }, // explorer api 503 since Dec 2026; moved to RPC metrics in helpers/evmChainFees.ts
  cross: { chain: CHAIN.CROSS, baseUrl: "https://www.crossscan.io", version: 2 },
  doma: { chain: CHAIN.DOMA, baseUrl: "https://explorer.doma.xyz", version: 2 },
  earnm: { chain: CHAIN.EARNM, baseUrl: "https://earnm-mainnet.explorer.alchemy.com", version: 2, deadFrom: "2026-12-04" }, // L3 shut down: last batch to its Arbitrum SequencerInbox 0x38d41Ac2fbc3f13FcA7838F6638D8FbDb189e807 on 2026-12-02, no active accounts after 2026-12-03, RPC and explorer offline
  endurance: { chain: CHAIN.ACE, baseUrl: "https://explorer-endurance.fusionist.io", version: 2 },
  energyweb: { chain: CHAIN.ENERGYWEB, baseUrl: "https://explorer.energyweb.org", version: 2 },
  eni: { chain: CHAIN.ENI, baseUrl: "https://scan.eniac.network", version: 1 },
  ethereumclassic: { chain: CHAIN.ETHEREUM_CLASSIC, baseUrl: "https://etc.blockscout.com", version: 2,  },
  etherlink: { chain: CHAIN.ETHERLINK, baseUrl: "https://explorer.etherlink.com", version: 2 },
  ethereal: { chain: CHAIN.ETHEREAL, baseUrl: "https://explorer.ethereal.trade", version: 1, deadFrom: "2026-08-25" },
  eventum: { chain: CHAIN.EVENTUM, baseUrl: "https://explorer.evedex.com", version: 2 },
  everclear: { chain: CHAIN.EVERCLEAR, baseUrl: "https://scan.everclear.org", version: 2, deadFrom: "2026-05-21" },
  filecoin: { chain: CHAIN.FILECOIN, baseUrl: "https://filecoin.blockscout.com", version: 2 },
  flare: { chain: CHAIN.FLARE, baseUrl: "https://flare-explorer.flare.network", version: 1 },
  flow: { chain: CHAIN.FLOW, baseUrl: "https://evm.flow.com", version: 2, start: "2024-09-04" },
  fuse: { chain: CHAIN.FUSE, baseUrl: "https://explorer.fuse.io", version: 2 },
  harmony: { chain: CHAIN.HARMONY, baseUrl: "https://explorer.harmony.one", statsUrl: "https://stats.explorer.harmony.one", version: 1 },
  // hemi: { chain: CHAIN.HEMI, baseUrl: "https://explorer.hemi.xyz", version: 1 }, // stats service stopped updating on 2026-12-17; moved to RPC metrics in helpers/evmChainFees.ts
  "hashkey": { chain: CHAIN.HASHKEY, baseUrl: "https://hashkey.blockscout.com", version: 2 },
  hpp: { chain: CHAIN.HPP, baseUrl: "https://explorer.hpp.io", version: 2 },
  igra: { chain: CHAIN.IGRA, baseUrl: "https://explorer.igralabs.com", statsUrl: "https://stats.explorer.igralabs.com", version: 1 },
  "immutablex": { chain: CHAIN.IMX, baseUrl: "https://explorer.immutable.com", version: 2 },
  ink: { chain: CHAIN.INK, baseUrl: "https://explorer.inkonchain.com", version: 2 },
  "iota_evm": { chain: CHAIN.IOTAEVM, baseUrl: "https://explorer.evm.iota.org", version: 2 },
  kub: { chain: CHAIN.BITKUB, baseUrl: "https://www.kubscan.com", version: 1 },
  lightlink: { chain: CHAIN.LIGHTLINK_PHOENIX, baseUrl: "https://phoenix.lightlink.io", version: 2 },
  lisk: { chain: CHAIN.LISK, baseUrl: "https://blockscout.lisk.com", version: 2 },
  lumia: { chain: CHAIN.LUMIA, baseUrl: "https://explorer.lumia.org", version: 1 },
  // matchain: { chain: CHAIN.MATCHAIN, baseUrl: "https://matchscan.io", version: 2 }, // explorer no longer runs blockscout (lite mode, stats api 503 since Oct 2026); moved to RPC metrics in feeHistoryUsers.ts
  // mode: { chain: CHAIN.MODE, baseUrl: "https://explorer.mode.network", version: 2 }, // explorer no longer runs blockscout (every /api path 404 since 2026-11-29); no replacement: 15,818 of 43,200 blocks a day hold user txs, so the feeHistoryUsers route is ~1,300 receipt batches a day and did not finish in 15 minutes on the public RPCs
  neon: { chain: CHAIN.NEON, baseUrl: "https://neon.blockscout.com", version: 2 },
  "orderly-network": { chain: CHAIN.ORDERLY, baseUrl: "https://explorer.orderly.network", version: 2, start: "2023-10-06" },
  perennial: { chain: CHAIN.PERENNIAL, baseUrl: "https://explorer.perennial.foundation", version: 1 },
  plume: { chain: CHAIN.PLUME, baseUrl: "https://explorer.plume.org", version: 2 },
  prom: { chain: CHAIN.PROM, baseUrl: "https://promscan.io", version: 2 },
  redstone: { chain: CHAIN.REDSTONE, baseUrl: "https://explorer.redstone.xyz", version: 2 },
  reyachain: { chain: CHAIN.REYA, baseUrl: "https://explorer.reya.network", version: 2 },
  rootstock: { chain: CHAIN.ROOTSTOCK, baseUrl: "https://rootstock.blockscout.com", version: 2 },
  shape: { chain: CHAIN.SHAPE, baseUrl: "https://shapescan.xyz", version: 2 },
  shido: { chain: CHAIN.SHIDO, baseUrl: "https://www.shidoscan.com", version: 1 },
  shimmerevm: { chain: CHAIN.SHIMMER_EVM, baseUrl: "https://explorer.evm.shimmer.network", version: 2, deadFrom: "2026-09-30" },
  songbird: { chain: CHAIN.SONGBIRD, baseUrl: "https://songbird-explorer.flare.network", version: 1 },
  soneium: { chain: CHAIN.SONEIUM, baseUrl: "https://soneium.blockscout.com", version: 2 },
  // somnia: { chain: CHAIN.SOMNIA, baseUrl: "https://explorer.somnia.network", statsUrl: "https://stats.mainnet.somnia.w3us.site", version: 1, start: "2025-07-01" }, // stats host offline; moved to explorer charts page in somniaStats.ts
  superposition: { chain: CHAIN.SUPERPOSITION, baseUrl: "https://explorer-superposition-1v9rjalnat.t.conduit.xyz", version: 1 },
  // superseed: { chain: CHAIN.SSEED, baseUrl: "https://explorer.superseed.xyz", version: 1 }, // explorer no longer runs blockscout, no stats api
  story: { chain: CHAIN.STORY, baseUrl: "https://www.datanetscan.io", version: 2 },
  swellchain: { chain: CHAIN.SWELLCHAIN, baseUrl: "https://explorer.swellnetwork.io", version: 1 },
  syndicate: { chain: CHAIN.SYNDICATE, baseUrl: "https://explorer.syndicate.io", version: 2, deadFrom:  "2026-05-21" },
  syscoin: { chain: CHAIN.SYSCOIN, baseUrl: "https://explorer.syscoin.org", version: 1 },
  tac: { chain: CHAIN.TAC, baseUrl: "https://explorer.tac.build", version: 2, deadFrom: "2026-12-22" }, // chain halted at block 30689463 (2026-12-21 11:21 UTC), all RPCs down
  unichain: { chain: CHAIN.UNICHAIN, baseUrl: "https://unichain.blockscout.com", version: 2 },
  worldchain: { chain: CHAIN.WC, baseUrl: "https://worldchain-mainnet.explorer.alchemy.com", version: 2 },
  gnosis: { chain: CHAIN.XDAI, baseUrl: "https://blockscout.com/xdai/mainnet", version: 2 },
  zetachain: { chain: CHAIN.ZETA, baseUrl: "https://zetachain.blockscout.com", version: 2 },
  zilliqa: { chain: CHAIN.ZILLIQA, baseUrl: "https://zilliqa.blockscout.com", version: 2, deadFrom: "2026-12-19" }, // chain shut down by its team, ZIL moved to Ethereum: last transaction 2026-12-18 18:55 UTC (block 42938443)
  "zksync-era": { chain: CHAIN.ZKSYNC, baseUrl: "https://zksync.blockscout.com", version: 2 },
  fluent: { chain: CHAIN.FLUENT, baseUrl: "https://fluentscan.xyz", statsUrl: "https://fluentscan.xyz/node-api/proxy", version: 1 },
  citrea: { chain: CHAIN.CITREA, baseUrl: "https://explorer.mainnet.citrea.xyz", statsUrl: "https://explorer-stats.mainnet.citrea.xyz", version: 1, start: "2025-11-25" },
  gatelayer: { chain: CHAIN.GATE_LAYER, baseUrl: "https://www.gatescan.org/gatelayer", statsUrl: "https://gl-exp-api-m.gatescan.org/stats", version: 1, start: "2025-09-17" },
  lukso: { chain: CHAIN.LUKSO, baseUrl: "https://explorer.execution.mainnet.lukso.network", statsUrl: "https://stats-explorer.execution.mainnet.lukso.network", version: 1, start: "2023-05-29" },
  // "bifrost-network": { chain: CHAIN.BFC, baseUrl: "https://explorer.mainnet.bifrostnetwork.com", statsUrl: "https://explorer-stats.mainnet.thebifrost.io", version: 1 }, // stats host 403s our servers (routing it through the shared proxy did not help) and newAccounts counts receive-only addresses; moved to RPC metrics in helpers/evmChainFees.ts
  // b3: { chain: CHAIN.B3, baseUrl: "https://blockscout.b3.fun", statsUrl: "https://b3.calderaexplorer.xyz/stats", version: 1, start: "2024-07-30" }, // stats host and explorers offline
  degen: { chain: CHAIN.DEGEN, baseUrl: "https://explorer.degen.tips", version: 2, start: "2024-03-10" },
  robinhood: { chain: CHAIN.ROBINHOOD, baseUrl: "https://robinhoodchain.blockscout.com", version: 2, start: "2026-04-30" },
};

async function fetchLine(config: ChainConfig, line: string, date: string) {
  const path = config.version === 1 ? "/api/v1/lines" : "/stats-service/api/v1/lines";
  const baseUrl = (config.statsUrl ?? config.baseUrl).replace(/\/$/, "");
  const data = await httpGet(`${baseUrl}${path}/${line}?from=${date}&to=${date}&resolution=DAY`, { headers });
  const entry = data.chart.find((item: any) => item.date === date);
  if (!entry) throw new Error(`No Blockscout ${line} data for ${config.chain} on ${date}`);
  return Number(entry.value);
}

function getBlockscoutUsers(config: ChainConfig) {
  return async (start: number, end: number) => {
    const date = new Date(start * 1e3).toISOString().slice(0, 10);
    const [txcount, usercount] = await Promise.all([
      fetchLine(config, "newTxns", date),
      fetchLine(config, "activeAccounts", date),
    ]);
    return [{
      usercount,
      txcount,
    }];
  };
}

function getBlockscoutNewUsers(config: ChainConfig) {
  return async (start: number, end: number) => {
    return [{
      usercount: await fetchLine(config, "newAccounts", new Date(start * 1e3).toISOString().slice(0, 10)),
    }];
  };
}

export const blockscoutStatsExports = Object.entries(blockscoutStatsChains).map(([id, config]) => ({
  name: id,
  id,
  chain: config.chain,
  type: "chain",
  start: config.start,
  deadFrom: config.deadFrom,
  getUsers: getBlockscoutUsers(config),
  getNewUsers: getBlockscoutNewUsers(config),
}));
