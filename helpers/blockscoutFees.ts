import { Adapter, FetchOptions, ProtocolType } from '../adapters/types';
import { httpGet } from '../utils/fetchURL';
import { CHAIN } from './chains';
import { getEnv } from './env';
import { getFees, getFeesFromVaultCounters } from './ethereum-l2';

// OP-stack SequencerFeeVault, L1FeeVault, BaseFeeVault predeploys
const OP_STACK_FEE_VAULTS = [
  '0x4200000000000000000000000000000000000011',
  '0x420000000000000000000000000000000000001a',
  '0x4200000000000000000000000000000000000019',
]

export const chainConfigMap: any = {
  [CHAIN.FANTOM]: { explorer: 'https://ftmscout.com', CGToken: 'fantom', },
  [CHAIN.CELO]: { explorer: 'https://celo.blockscout.com', CGToken: 'celo', allStatsApi: 'https://celo.blockscout.com/stats-service', burnRatio: 0 }, // legacy totalfees returns null; old k8s-prod-2 stats host is gone
  [CHAIN.AURORA]: { explorer: 'https://aurorascan.dev', allStatsApi: 'https://stats.explorer.mainnet.aurora.dev', CGToken: 'ethereum' },
  [CHAIN.XDAI]: { explorer: 'https://blockscout.com/xdai/mainnet', CGToken: 'dai', allStatsApi: 'https://stats-gnosis-mainnet.k8s-prod-1.blockscout.com', start: '2018-11-01', burnRatio: 0 },
  [CHAIN.CANTO]: { explorer: 'https://explorer.plexnode.wtf', CGToken: 'canto', },
  [CHAIN.CRONOS]: { explorer: 'https://cronos.org/explorer', CGToken: 'crypto-com-chain', },
  [CHAIN.MIXIN]: { explorer: 'https://scan.mvm.dev', CGToken: 'mixin' },
  [CHAIN.ENERGYWEB]: { explorer: 'https://explorer.energyweb.org', CGToken: 'energy-web-token', burnRatio: 0 },
  [CHAIN.FLOW]: { explorer: 'https://evm.flow.com', CGToken: 'flow', allStatsApi: 'https://evm.flow.com/stats-service', statsApiOnly: true },
  [CHAIN.IMX]: { explorer: 'https://explorer.immutable.com', CGToken: 'immutable-x', allStatsApi: 'https://explorer.immutable.com/stats-service', statsApiOnly: true }, // explorer /api sits behind a Cloudflare challenge (403) since 2026-11-03; the stats service still answers
  [CHAIN.ZETA]: { explorer: 'https://zetachain.blockscout.com', CGToken: 'zetachain' },
  [CHAIN.ETHERLINK]: { explorer: 'https://explorer.etherlink.com', CGToken: 'tezos', allStatsApi: 'https://explorer.etherlink.com/stats-service', statsApiOnly: true },
  [CHAIN.REDSTONE]: { explorer: 'https://explorer.redstone.xyz', CGToken: 'ethereum', allStatsApi: 'https://stats-redstone.k8s.blockscout.com' },
  [CHAIN.SHIMMER_EVM]: { explorer: 'https://explorer.evm.shimmer.network', CGToken: 'shimmer', deadFrom: '2026-07-28' }, // ShimmerEVM sunset: explorer redirects to explorer.shimmer.network, RPCs stopped; last fees 2026-07-27
  [CHAIN.FLARE]: { explorer: 'https://flare-explorer.flare.network', CGToken: 'flare-networks' },
  [CHAIN.KARDIA]: { explorer: 'https://explorer.kardiachain.io', CGToken: 'kardiachain', deadFrom: '2026-01-15', },
  [CHAIN.ROOTSTOCK]: { explorer: 'https://rootstock.blockscout.com', CGToken: 'rootstock', allStatsApi: 'https://stats-rsk-mainnet.k8s-prod-2.blockscout.com', burnRatio: 0 },
  // [CHAIN.TELOS]: moved to fees/telos.ts (RPC receipts), teloscan.io daily stats end at 2026-12-01
  // [CHAIN.]: { explorer: 'https://explorer.execution.mainnet.lukso.network', CGToken: ''},
  [CHAIN.ETHEREUM_CLASSIC]: { explorer: 'https://etc.blockscout.com', CGToken: 'ethereum-classic', allStatsApi: 'https://etc.blockscout.com/stats-service', statsApiOnly: true },
  [CHAIN.SYSCOIN]: { explorer: 'https://explorer.syscoin.org', CGToken: 'syscoin', },

  // [CHAIN.Z]: { explorer: 'https://zyxscan.com', CGToken: ''},
  [CHAIN.VELAS]: { explorer: 'https://evmexplorer.velas.com', CGToken: 'velas' },
  [CHAIN.NULS]: { explorer: 'https://evmscan.nuls.io', CGToken: 'nuls' },
  [CHAIN.FUSE]: { explorer: 'https://explorer.fuse.io', CGToken: 'fuse-network-token', allStatsApi: 'https://explorer.fuse.io/stats-service', statsApiOnly: true },
  [CHAIN.POLYGON]: { explorer: 'https://polygon.blockscout.com', CGToken: 'matic-network', allStatsApi: 'https://stats-polygon-mainnet.k8s-prod-3.blockscout.com' },
  // [CHAIN.MANTA]: { explorer: 'https://pacific-explorer.manta.network', CGToken: 'ethereum' },
  [CHAIN.MINT]: { explorer: 'https://explorer.mintchain.io', CGToken: 'ethereum', allStatsApi: 'https://explorer-mint-mainnet-0.t.conduit.xyz' },
  [CHAIN.OAS]: { explorer: 'https://explorer.oasys.games', CGToken: 'oasys' },
  [CHAIN.KROMA]: { explorer: 'https://blockscout.kroma.network', CGToken: 'ethereum', allStatsApi: 'https://blockscout.kroma.network' },
  // [CHAIN.DER]: { explorer: 'https://explorer.derive.xyz', CGToken: ''},
  [CHAIN.METIS]: { explorer: 'https://andromeda-explorer.metis.io', CGToken: 'metis-token' },
  [CHAIN.BLAST]: { explorer: 'https://blast.blockscout.com', CGToken: 'ethereum', allStatsApi: 'https://stats-blast-mainnet.k8s-prod-1.blockscout.com' },
  // [CHAIN.LINEA]: { explorer: 'https://explorer.linea.build', CGToken: 'ethereum' },
  [CHAIN.MANTLE]: { explorer: 'https://explorer.mantle.xyz', CGToken: 'mantle', allStatsApi: 'https://mantle-blockscout-stats.mantle.xyz' },
  [CHAIN.MODE]: { explorer: 'https://explorer.mode.network', CGToken: 'ethereum', opStackFeeVaults: true }, // Conduit RPC-only explorer since 2026-11-29, every /api path answers 404
  [CHAIN.SCROLL]: { explorer: 'https://scroll.blockscout.com', CGToken: 'ethereum' },
  [CHAIN.SEI]: { explorer: 'https://sei.blockscout.com', CGToken: 'sei-network' },
  [CHAIN.UNICHAIN]: { explorer: 'https://unichain.blockscout.com', CGToken: 'ethereum', allStatsApi: 'https://stats-uniswap-mainnet.k8s-prod-2.blockscout.com' },
  [CHAIN.LISK]: { explorer: 'https://blockscout.lisk.com', CGToken: 'ethereum', allStatsApi: 'https://stats-lisk-mainnet.k8s.blockscout.com' },
  [CHAIN.STORY]: { explorer: 'https://www.datanetscan.io', CGToken: 'story-2', start: '2025-01-26', allStatsApi: 'https://www.datanetscan.io/stats-service', statsApiOnly: true },
  // [CHAIN.APECHAIN]: moved to fees/apechain.ts (RPC receipts), apechain.calderaexplorer.xyz is no longer Blockscout
  [CHAIN.HEMI]: { explorer: 'https://explorer.hemi.xyz', CGToken: 'ethereum', allStatsApi: 'https://explorer.hemi.xyz' },
  // [CHAIN.ZKFAIR]: { explorer: 'https://scan.zkfair.io', CGToken: 'ethereum' },
  [CHAIN.HARMONY]: { explorer: 'https://explorer.harmony.one', CGToken: 'harmony' },
  [CHAIN.THUNDERCORE]: { explorer: 'https://explorer-mainnet.thundercore.com', CGToken: 'thunder-token' },
  [CHAIN.CHILIZ]: { explorer: 'https://scan-api.chiliz.com', CGToken: 'chiliz', start: '2025-11-02' },
  [CHAIN.SUPERPOSITION]: { explorer: 'https://explorer.superposition.so', CGToken: 'ethereum', allStatsApi: 'https://explorer-superposition-1v9rjalnat.t.conduit.xyz', },
  [CHAIN.BOB]: { explorer: 'https://explorer.gobob.xyz', CGToken: 'ethereum', allStatsApi: 'https://explorer-bob-mainnet-0.t.conduit.xyz' },
  [CHAIN.REYA]: { explorer: 'https://explorer.reya.network', CGToken: 'ethereum', allStatsApi: 'https://explorer.reya.network/stats-service', statsApiOnly: true },
  [CHAIN.SWELLCHAIN]: { explorer: 'https://explorer.swellnetwork.io/', CGToken: 'ethereum', allStatsApi: 'https://explorer.swellnetwork.io' },
  [CHAIN.ZORA]: { explorer: 'https://explorer.zora.co', CGToken: 'ethereum', allStatsApi: 'https://explorer.zora.co' },
  [CHAIN.WC]: { explorer: 'https://worldchain-mainnet.explorer.alchemy.com', CGToken: 'ethereum', allStatsApi: 'https://worldchain-mainnet.explorer.alchemy.com/stats-service', statsApiOnly: true },
  // [CHAIN.ASSETCHAIN]: { explorer: 'https://scan.assetchain.org', CGToken: 'ethereum', allStatsApi: 'https://stats.assetchain.org' },
  [CHAIN.ANCIENT8]: { explorer: 'https://scan.ancient8.gg', CGToken: 'ethereum', allStatsApi: 'https://explorer-ancient8-mainnet-0.t.conduit.xyz' },

  [CHAIN.CORN]: { explorer: 'https://maizenet-explorer.usecorn.com', CGToken: 'wrapped-bitcoin', allStatsApi: 'https://explorer-corn-maizenet.t.conduit.xyz' },
  // [CHAIN.LUKSO]: {    explorer: 'https://explorer.execution.mainnet.lukso.network', CGToken: 'lukso-token-2', allStatsApi: 'https://stats-explorer.execution.mainnet.lukso.network'  },
  [CHAIN.LIGHTLINK_PHOENIX]: { explorer: 'https://phoenix.lightlink.io', CGToken: 'lightlink', allStatsApi: 'https://stats-lightlink-phoenix.k8s.blockscout.com' },
  [CHAIN.IOTAEVM]: { CGToken: 'iota', explorer: 'https://explorer.evm.iota.org', allStatsApi: 'https://stats-iota-evm.k8s.blockscout.com' },
  [CHAIN.HASHKEY]: { CGToken: 'hashkey-ecopoints', explorer: 'https://hashkey.blockscout.com', allStatsApi: 'https://stats-hashkey-mainnet.k8s.blockscout.com', start: '2025-03-09' },
  [CHAIN.KARAK]: { CGToken: 'ethereum', explorer: 'https://explorer.karak.network', deadFrom: '2026-09-18' },
  [CHAIN.WINR]: { CGToken: 'winr-protocol', explorer: 'https://explorer.winr.games' },
  [CHAIN.SOMNIA]: { CGToken: 'somnia', explorer: 'https://explorer.somnia.network', start: '2025-07-01', burnRatio: 0.5 },
  [CHAIN.GOAT]: { CGToken: 'bitcoin', explorer: 'https://explorer.goat.network', start: '2024-12-22', },
  [CHAIN.ASTAR]: { CGToken: 'astar', explorer: 'https://astar.blockscout.com/', start: '2021-12-18', burnRatio: 0.8 },
  [CHAIN.PLUME]: { CGToken: 'plume', explorer: 'https://explorer.plume.org', start: '2025-02-20', allStatsApi: 'https://explorer.plume.org/stats-service', statsApiOnly: true },
  [CHAIN.SX]: { CGToken: 'sx-network-2', explorer: 'https://explorerl2.sx.technology/', start: '2024-12-05' },
  [CHAIN.ALEPH_ZERO_EVM]: { CGToken: 'aleph-zero', explorer: "https://evm-explorer.alephzero.org", start: '2024-07-30' },
  [CHAIN.RARI]: { CGToken: 'ethereum', explorer: "https://mainnet.explorer.rarichain.org/", start: '2024-01-20' },
  [CHAIN.XRPL_EVM]: { CGToken: 'ripple', explorer: 'https://explorer.xrplevm.org' },
  // [CHAIN.APPCHAIN]: moved to fees/appchain.ts (RPC receipts), explorer.appchain.xyz 404 since Dec 2026
  [CHAIN.CAPX]: { CGToken: 'capx-ai', explorer: "https://www.capxscan.com/", deadFrom: '2026-07-31' },
  [CHAIN.BSQUARED]: { CGToken: 'bitcoin', explorer: 'https://backend-blockscout.bsquared.network', start: '2025-07-06' },
  [CHAIN.ALIENX]: { CGToken: 'ethereum', explorer: 'https://explorer.alienxchain.io/api' },
  [CHAIN.ADVENTURE_LAYER]: { CGToken: 'adventure-gold', explorer: 'https://advlayer-mainnet.cloud.blockscout.com/' },
  // [CHAIN.DERI_CHAIN]: moved to fees/deri-chain.ts (RPC receipts), explorer stats api 404 since Dec 2026
  [CHAIN.EARNM]: { CGToken: 'earnm', explorer: 'https://earnm-mainnet.explorer.alchemy.com/', deadFrom: '2026-12-04' }, // L3 shut down: last batch to its Arbitrum SequencerInbox 0x38d41Ac2fbc3f13FcA7838F6638D8FbDb189e807 on 2026-12-02, RPC and explorer offline
  [CHAIN.EDU_CHAIN]: { CGToken: 'EDU', explorer: 'https://educhain.blockscout.com/' },
  [CHAIN.ETHEREAL]: { CGToken: 'ethena-usde', explorer: 'https://explorer.ethereal.trade/', deadFrom: '2026-08-25' },
  [CHAIN.EVENTUM]: { CGToken: 'ethereum', explorer: 'https://explorer.evedex.com/' },
  [CHAIN.EVERCLEAR]: { CGToken: 'ethereum', explorer: 'https://scan.everclear.org/', deadFrom: '2026-05-21' },
  [CHAIN.HPP]: { CGToken: 'ethereum', explorer: 'https://explorer.hpp.io/' },
  [CHAIN.MIND_NETWORK]: { CGToken: 'ethereum', explorer: 'https://explorer.mindnetwork.xyz/' },
  [CHAIN.MOLTEN_NETWORK]: { CGToken: 'molten-2', explorer: 'https://molten.calderaexplorer.xyz/', deadFrom: '2026-05-12' }, // L3 shut down: last batch to its Arbitrum SequencerInbox 0x0fFe9ACC296ddd4De5F616Aa482C99fA4b41A3E2 at 2026-05-11 19:47 UTC (block 461809700, batchCount frozen at 104873), L2BEAT archived it 2026-05-18; Caldera explorer and RPC now 404 and moltennetwork.com is squatted
  [CHAIN.SYNDICATE]: { CGToken: 'syndicate-3', explorer: 'https://explorer.syndicate.io/', deadFrom: '2026-05-21' },
  [CHAIN.XCHAIN]: { CGToken: 'ethereum', explorer: 'https://xchain-explorer.kuma.bid/', deadFrom: '2026-01-24' },
  // [CHAIN.SHIBARIUM]: moved to fees/shibarium.ts (RPC receipts), shibariumscan.io down since Dec 2026
  [CHAIN.VANA]: { CGToken: 'vana', explorer: 'https://vanascan.io/' },
  [CHAIN.NEO_X_MAINNET]: { CGToken: "gas", explorer: "https://xexplorer.neo.org/" },
  [CHAIN.BITKUB]: { CGToken: 'bitkub-coin', explorer: 'https://www.kubscan.com/' },
  [CHAIN.SSEED]: { CGToken: 'ethereum', explorer: 'https://explorer.superseed.xyz/', opStackFeeVaults: true }, // Conduit RPC-only explorer, no stats API
  [CHAIN.NEON]: { CGToken: 'neon', explorer: 'https://neon.blockscout.com/' },
  [CHAIN.SHAPE]: { CGToken: 'ethereum', explorer: 'https://shapescan.xyz/' },
  [CHAIN.JOC]: { CGToken: 'japan-open-chain', explorer: 'https://explorer.japanopenchain.org/' },
  [CHAIN.DOMA]: { CGToken: 'ethereum', explorer: 'https://explorer.doma.xyz/', allStatsApi: 'https://explorer.doma.xyz/stats-service', statsApiOnly: true },
  [CHAIN.EXSAT]: { CGToken: 'bitcoin', explorer: 'https://scan.exsat.network/' },
  [CHAIN.CROSS]: { CGToken: 'cross-2', explorer: 'https://www.crossscan.io/' },
  [CHAIN.NUMBERS]: { CGToken: 'numbers-protocol', explorer: 'https://mainnet.num.network/' },
  [CHAIN.ORDERLY]: { CGToken: 'ethereum', explorer: 'https://explorer.orderly.network/', opStackFeeVaults: true }, // Conduit RPC-only explorer, no stats API
  [CHAIN.BITGERT]: { CGToken: 'bitrise-token', explorer: 'https://brisescan.com/' },
  [CHAIN.PROM]: { CGToken: 'prometeus', explorer: 'https://promscan.io/' },
  [CHAIN.UNIT0]: { CGToken: 'unit0', explorer: 'https://explorer.unit0.dev/' },
  [CHAIN.GRX]: { CGToken: 'grx-chain', explorer: 'https://grxscan.io/', allStatsApi: 'https://stats.grxscan.io', deadFrom: '2026-11-25' }, // chain stopped: last transaction 2026-11-24 11:55 UTC (block 13825230), RPC and explorer offline since Dec 2026
  [CHAIN.ZILLIQA]: { CGToken: 'zilliqa', explorer: 'https://zilliqa.blockscout.com/', deadFrom: '2026-12-19' }, // chain shut down by its team, ZIL moved to Ethereum: last transaction 2026-12-18 18:55 UTC (block 42938443)
  [CHAIN.TOMOCHAIN]: { CGToken: 'tomochain', explorer: 'https://viction.blockscout.com/' },
  [CHAIN.SONGBIRD]: { CGToken: 'songbird', explorer: 'https://songbird-explorer.flare.network/' },
  [CHAIN.ONUS]: { CGToken: 'onus', explorer: 'https://explorer.onuschain.io/' },
  [CHAIN.SVM]: { CGToken: 'bitcoin', explorer: 'https://www.svmscan.io/' },
  [CHAIN.ACALA]: { CGToken: 'acala', explorer: 'https://blockscout.acala.network/', burnRatio: 0.2, deadFrom: '2025-09-22' }, // legacy totalfees endpoint returns null for every date; last nonzero fees 2025-09-21
  //[CHAIN.KARURA]: { CGToken: 'karura', explorer: 'https://blockscout.karura.network/' },
  // matchscan.io dropped Blockscout in Oct 2026 (stats api 503, last row 2026-10-15) and rpc.matchain.io rejects getLogs
  // over even 10k blocks (~40 min of 250ms blocks), so fees come from the OP-stack vault counters; the operator fee vault
  // 0x420...1b is an uninitialized proxy here
  [CHAIN.MATCHAIN]: { CGToken: 'binancecoin', explorer: 'https://matchscan.io/', opStackFeeVaults: true, readVaultCounters: true },
  [CHAIN.SAAKURU]: { CGToken: 'oasys', explorer: 'https://explorer.saakuru.network/' },
  [CHAIN.GENESYS]: { CGToken: 'genesys', explorer: 'https://gchainexplorer.genesys.network/' },
  [CHAIN.ROLLUX]: { CGToken: 'rollux', explorer: 'https://explorer.rollux.com/', allStatsApi: 'https://stats-api-explorer.rollux.com' }, // legacy totalfees returns null
  [CHAIN.TAC]: { CGToken: 'tac', explorer: 'https://explorer.tac.build/', deadFrom: '2026-12-22' }, // chain halted at block 30689463 (2026-12-21 11:21 UTC), all RPCs down
  [CHAIN.ACE]: { CGToken: 'endurance', explorer: 'https://explorer-endurance.fusionist.io/' },
  [CHAIN.SWAN]: { CGToken: 'ethereum', explorer: 'https://mainnet-explorer.swanchain.io/' },
  [CHAIN.BITCICHAIN]: { CGToken: 'bitcicoin', explorer: 'https://v3.bitciexplorer.com/' },
  [CHAIN.PERENNIAL]: { CGToken: 'ethereum', explorer: 'https://explorer.perennial.foundation/' },
  [CHAIN.LOOP]: { CGToken: 'loopnetwork', explorer: 'https://explorer.mainnetloop.com/' },
  [CHAIN.STRATIS]: { CGToken: 'stratis', explorer: 'https://explorer.xertra.com/' },
  [CHAIN.OMAX]: { CGToken: 'omax-token', explorer: 'https://omaxscan.com/', verifyEmptyDays: true },
  [CHAIN.Q_PROTOCOL]: { CGToken: 'q-protocol', explorer: 'https://explorer.q.org/' },
  [CHAIN.VINUCHAIN]: { CGToken: 'vinuchain', explorer: 'https://vinuexplorer.org/' },
  [CHAIN.ENI]: { CGToken: 'wrapped-egas', explorer: 'https://scan.eniac.network/' },
  // [CHAIN.COTI]: moved to fees/coti.ts (RPC receipts), explorer api 503 since Dec 2026
  [CHAIN.MERLIN]: { CGToken: 'bitcoin', explorer: 'https://scan.merlinchain.io', start: '2024-10-03' },
  [CHAIN.MEZO]: { CGToken: 'bitcoin', explorer: 'https://api.explorer.mezo.org', start: '2025-05-06' },
  [CHAIN.WORLD_MOBILE]: { CGToken: 'world-mobile-token', explorer: 'https://explorer.worldmobile.io', start: '2025-06-01' },
  // [CHAIN.RISE]: moved to fees/rise.ts to account for Ethereum settlement costs
  [CHAIN.CITREA]: { CGToken: 'bitcoin', explorer: 'https://explorer.mainnet.citrea.xyz', url: 'https://explorer-api.mainnet.citrea.xyz/api?module=stats&action=totalfees', start: '2025-11-25' },
  [CHAIN.MOCA]: { CGToken: 'mocaverse', explorer: 'https://scan.mocachain.org', start: '2026-01-26' },
  [CHAIN.FLUENT]: { CGToken: 'ethereum', explorer: 'https://fluentscan.xyz', allStatsApi: 'https://fluentscan.xyz/node-api/proxy' },
  [CHAIN.LUKSO]: { CGToken: 'lukso-token-2', explorer: 'https://explorer.execution.mainnet.lukso.network', allStatsApi: 'https://stats-explorer.execution.mainnet.lukso.network' },
  [CHAIN.KASPLEX]: { CGToken: 'kaspa', explorer: 'https://explorer.kasplex.org/node-api/proxy', start: '2026-03-28' },
  [CHAIN.GATE_LAYER]: { CGToken: 'gatechain-token', explorer: 'https://www.gatescan.org/gatelayer' },
  [CHAIN.IGRA]: { CGToken: 'kaspa', explorer: 'https://explorer.igralabs.com', start: '2026-03-03' },
  [CHAIN.SHIDO]: { CGToken: 'shido-2', explorer: 'https://shidoscan.net', start: '2024-04-22' },
  [CHAIN.B3]: { explorer: 'https://blockscout.b3.fun', CGToken: 'ethereum', start: '2024-07-30', opStackFeeVaults: true, deadFrom: '2026-09-24' },
  [CHAIN.DEGEN]: { explorer: 'https://explorer.degen.tips', CGToken: 'degen-base', allStatsApi: 'https://explorer.degen.tips/stats-service', start: '2025-06-16' },
  [CHAIN.EDEN]: { explorer: 'https://eden.blockscout.com', CGToken: 'celestia', allStatsApi: 'https://eden.blockscout.com/stats-service', start: '2026-01-16', burnRatio: 0 },
}

function getTimeString(timestamp: number) {
  return new Date(timestamp * 1000).toISOString().slice(0, '2011-10-05'.length)
}

async function getLastBlockAt(explorer: string, timestamp: number, requestConfig: any) {
  const { result } = await httpGet(`${explorer}/api?module=block&action=getblocknobytime&timestamp=${timestamp}&closest=before`, requestConfig)
  return result.blockNumber
}

async function sleep(time: number) {
  return new Promise((resolve) => setTimeout(resolve, time))
}

// true when the explorer has indexed every block past the end of the day and its newest transaction is older than the day
async function explorerHasNoTransactionsSince(explorer: string, startOfDay: number, requestConfig: any) {
  const indexing = await httpGet(`${explorer}/api/v2/main-page/indexing-status`, requestConfig)
  if (indexing.finished_indexing_blocks !== true) return false
  const blocks = await httpGet(`${explorer}/api/v2/blocks?type=block`, requestConfig)
  const latestBlockTimestamp = Date.parse(blocks.items?.[0]?.timestamp) / 1000
  if (!(latestBlockTimestamp >= startOfDay + 86400)) return false
  const transactions = await httpGet(`${explorer}/api/v2/transactions?filter=validated`, requestConfig)
  const latestTransactionTimestamp = Date.parse(transactions.items?.[0]?.timestamp) / 1000
  return latestTransactionTimestamp < startOfDay
}

export function blockscoutFeeAdapter2(chain: string) {
  let config = chainConfigMap[chain]
  if (!config) throw new Error(`No blockscout config for chain ${chain}`)
  let { url, CGToken, explorer, start, allStatsApi, requestConfig, deadFrom, } = config
  if (explorer && explorer.endsWith('/')) explorer = explorer.slice(0, -1)
  if (!url && explorer) url = `${explorer}/api?module=stats&action=totalfees`

  if (config.opStackFeeVaults) {
    // explorer has no stats API anymore (e.g. Conduit RPC-only explorers): read the OP-stack fee vaults on-chain
    return {
      version: 2,
      pullHourly: true,
      deadFrom,
      fetch: async (options: FetchOptions) => {
        const dailyFees = config.readVaultCounters
          ? await getFeesFromVaultCounters(options, { feeVaults: OP_STACK_FEE_VAULTS, CGToken })
          : await getFees(options, { feeVaults: OP_STACK_FEE_VAULTS })
        if (config.burnRatio !== undefined && config.burnRatio !== null) {
          const dailyRevenue = dailyFees.clone(config.burnRatio)
          return { dailyFees, dailyRevenue, dailyHoldersRevenue: dailyRevenue }
        }
        return { dailyFees }
      },
      chains: [[chain, { start }]],
      protocolType: ProtocolType.CHAIN,
    } as Adapter
  }

  async function validateZeroFees(startOfDay: number, fees: number[], rowIndex: number) {
    const dateString = getTimeString(startOfDay)
    // the stats service writes zero placeholders when indexing stops
    const { chart: blocks } = await httpGet(`${allStatsApi}/api/v1/lines/newBlocks?resolution=DAY`, requestConfig)
    const dayBlocks = Number(blocks?.find((row: any) => row.date === dateString)?.value)
    if (!(dayBlocks > 0))
      throw new Error(`${chain}: stats service counted no blocks on ${dateString}, its 0 fees row is a placeholder`)

    // a trailing zero after paid days needs confirmation from the explorer
    const isNonZero = (value: number) => value > 0
    const recentNonZero = fees.slice(Math.max(0, rowIndex - 7), rowIndex).some(isNonZero)
    const laterNonZero = fees.slice(rowIndex + 1).some(isNonZero)
    if (recentNonZero && !laterNonZero && !(await explorerHasNoTransactionsSince(explorer, startOfDay, requestConfig)))
      throw new Error(`${chain}: stats service has not computed fees for ${dateString} yet`)
  }

  const adapter: Adapter = {
    version: 1,
    deadFrom,
    adapter: {
      [chain]: {
        fetch: async (options: FetchOptions) => {
          const { chain, createBalances, startOfDay, } = options

          const dateString = getTimeString(startOfDay)
          let todayData = undefined
          let todayPrice = undefined



          if (getEnv('BLOCKSCOUT_BULK_MODE')) {
            if (allStatsApi && !gasData[chain]) {
              console.log('pulling chain data for', chain)
              const { chart } = await httpGet(`${allStatsApi}/api/v1/lines/txnsFee?resolution=DAY`, requestConfig)
              gasData[chain] = {}
              for (const { date, value } of chart) {
                gasData[chain][date] = +value
              }

            }


            if (CGToken && !bulkStoreCGData[CGToken] && !attemptedToPullCGTokenPrice[CGToken]) {
              attemptedToPullCGTokenPrice[CGToken] = true
              console.log('pulling CG data for', CGToken)
              const { prices } = await httpGet(`https://pro-api.coingecko.com/api/v3/coins/${CGToken}/market_chart?vs_currency=usd&days=max&interval=daily`, {
                headers: {
                  'x-cg-pro-api-key': getEnv('CG_KEY'),
                }
              })
              bulkStoreCGData[CGToken] = {}
              for (const [date, value] of prices) {
                bulkStoreCGData[CGToken][getTimeString(date / 1000)] = +value
              }
              // console.log(bulkStoreCGData[CGToken], gasData[chain])
            }

            todayData = gasData[chain]?.[dateString]
            todayPrice = bulkStoreCGData[CGToken][dateString]
            if (todayData === 0 && allStatsApi) {
              const dates = Object.keys(gasData[chain]).sort()
              await validateZeroFees(startOfDay, dates.map(date => gasData[chain][date]), dates.indexOf(dateString))
            }
            if (todayData === undefined && !config.statsApiOnly) {
              const fees = await httpGet(`${url}&date=${dateString}`, requestConfig)
              todayData = (fees.result?.total_fees ?? fees.result) / 1e18
            }

            if (todayPrice === undefined || todayData === undefined) {
              console.log({ chain, todayPrice, todayData, dateString })
              throw new Error('Issue fetching data')

            }

            if (config.burnRatio !== undefined && config.burnRatio !== null) {
              const dailyFees = todayPrice * todayData;
              const dailyRevenue = todayPrice * todayData * config.burnRatio;

              return {
                timestamp: startOfDay,
                dailyFees,
                dailyRevenue,
                dailyHoldersRevenue: dailyRevenue
              }
            }

            return { timestamp: startOfDay, dailyFees: todayPrice * todayData }
          }




          const dailyFees = createBalances()
          // statsApiOnly: the legacy endpoint is unreachable, read the stats service txnsFee line directly
          const fees = config.statsApiOnly ? undefined : await httpGet(`${url}&date=${dateString}`)
          let feesWei: number | undefined = fees?.result?.total_fees ?? fees?.result ?? undefined
          if (config.verifyEmptyDays && fees?.status === '1' && fees?.result === null) {
            const indexing = await httpGet(`${explorer}/api/v2/main-page/indexing-status`, requestConfig)
            if (indexing.finished_indexing === true && indexing.finished_indexing_blocks === true) {
              const blocks = await httpGet(`${explorer}/api/v2/blocks?type=block`, requestConfig)
              const latestBlockTimestamp = Date.parse(blocks.items?.[0]?.timestamp) / 1000
              if (latestBlockTimestamp >= startOfDay + 86400) {
                const transactions = await httpGet(`${explorer}/api/v2/transactions?filter=validated`, requestConfig)
                const latestTransactionTimestamp = Date.parse(transactions.items?.[0]?.timestamp) / 1000
                if (latestTransactionTimestamp < startOfDay) feesWei = 0
                else {
                  const [lastBlockBeforeDay, lastBlockOfDay] = await Promise.all(
                    [startOfDay - 1, startOfDay + 86399].map((timestamp) => getLastBlockAt(explorer, timestamp, requestConfig)))
                  if (lastBlockBeforeDay === lastBlockOfDay) feesWei = 0
                }
              }
            }
          }
          if ((feesWei === undefined || feesWei === null) && allStatsApi) {
            // newer blockscout deployments return result: null from the legacy totalfees endpoint;
            // fall back to the stats service daily txnsFee series (values are in the native coin)
            const { chart } = await httpGet(`${allStatsApi}/api/v1/lines/txnsFee?resolution=DAY`, requestConfig)
            const rowIndex = chart?.findIndex((c: any) => c.date === dateString) ?? -1
            const row = rowIndex >= 0 ? chart[rowIndex] : undefined
            if (row) {
              // the newest row is a partial sum until the stats service finishes the day
              if (row.is_approximate) throw new Error(`${chain}: stats service has not finished ${dateString} yet`)
              if (Number(row.value) === 0)
                await validateZeroFees(startOfDay, chart.map((row: any) => Number(row.value)), rowIndex)
              feesWei = Number(row.value) * 1e18
            }
          }
          if (feesWei === undefined || feesWei === null) {
            console.log(chain, ' Error fetching fees', fees)
            throw new Error('Error fetching fees')
          }
          if (CGToken) dailyFees.addCGToken(CGToken, feesWei / 1e18)
          else dailyFees.addGasToken(feesWei)

          if (config.burnRatio !== undefined && config.burnRatio !== null) {
            const dailyRevenue = dailyFees.clone(config.burnRatio);
            return {
              timestamp: startOfDay,
              dailyFees,
              dailyRevenue,
              dailyHoldersRevenue: dailyRevenue
            }
          }

          return {
            timestamp: startOfDay, dailyFees,
          };
        },
        start,
      },
    },
    protocolType: ProtocolType.CHAIN
  }

  return adapter
}

const attemptedToPullCGTokenPrice: any = {}


export const bulkStoreCGData: any = {}
export const gasData: any = {}
