import { blockscoutFeeAdapter2 } from "../helpers/blockscoutFees";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { createFactoryExports } from "./registry";

// Maps protocol name -> chain string for blockscoutFeeAdapter2
const protocolChainMap: Record<string, string> = {
  "acala": CHAIN.ACALA,
  "ancient8": CHAIN.ANCIENT8,
  // "apechain": CHAIN.APECHAIN, moved to fees/apechain.ts: apechain.calderaexplorer.xyz is no longer Blockscout, fees now come from RPC receipts
  "aurora": CHAIN.AURORA,
  "bitcichain": CHAIN.BITCICHAIN,
  "bitgert": CHAIN.BITGERT,
  "canto": CHAIN.CANTO,
  // "celo": CHAIN.CELO, moved to fees/celo.ts to price gas paid in fee currencies
  "chiliz": CHAIN.CHILIZ,
  "corn": CHAIN.CORN,
  // "cronos": CHAIN.CRONOS, moved to fees/cronos.ts: cronos.org/explorer redirects to the Crypto.com explorer (404 on the Blockscout api), fees now come from RPC receipts
  "ethereumclassic": CHAIN.ETHEREUM_CLASSIC,
  "etherlink": CHAIN.ETHERLINK,
  "flare": CHAIN.FLARE,
  "flow": CHAIN.FLOW,
  "fuse": CHAIN.FUSE,
  "harmony": CHAIN.HARMONY,
  "hashkey": CHAIN.HASHKEY,
  "hemi": CHAIN.HEMI,
  // "imx": CHAIN.IMX, moved to fees/imx.ts to report revenue
  "iota_evm": CHAIN.IOTAEVM,
  "karak": CHAIN.KARAK,
  "kardia": CHAIN.KARDIA,
  "lightlink": CHAIN.LIGHTLINK_PHOENIX,
  "lisk": CHAIN.LISK,
  "merlin-chain": CHAIN.MERLIN,
  "metis": CHAIN.METIS,
  "mixin": CHAIN.MIXIN,
  "mode": CHAIN.MODE,
  "nuls": CHAIN.NULS,
  "oasys": CHAIN.OAS,
  "redstone": CHAIN.REDSTONE,
  "reya": CHAIN.REYA,
  "rootstock": CHAIN.ROOTSTOCK,
  "shimmer_evm": CHAIN.SHIMMER_EVM,
  "story": CHAIN.STORY,
  "swellchain": CHAIN.SWELLCHAIN,
  "syscoin": CHAIN.SYSCOIN,
  // "telos": CHAIN.TELOS, moved to fees/telos.ts: teloscan.io daily stats end at 2026-12-01 (totalfees null after), fees now come from RPC receipts
  "thundercore": CHAIN.THUNDERCORE,
  "velas": CHAIN.VELAS,
  "winr": CHAIN.WINR,
  "worldchain": CHAIN.WC,
  // "xdai": CHAIN.XDAI, moved to fees/xdai.ts: gnosis.blockscout.com now redirects to gnosisscan.io (403 without a key), fees now come from RPC receipts
  "zeta": CHAIN.ZETA,
  "astar": CHAIN.ASTAR,
  "plume": CHAIN.PLUME,
  "goat": CHAIN.GOAT,
  "somnia": CHAIN.SOMNIA,
  "energyweb": CHAIN.ENERGYWEB,
  "superposition": CHAIN.SUPERPOSITION,
  // "appchain": CHAIN.APPCHAIN, moved to fees/appchain.ts: explorer.appchain.xyz 404 since Dec 2026, fees now come from RPC receipts
  "xrplevm": CHAIN.XRPL_EVM,
  "alienx": CHAIN.ALIENX,
  "adventure-layer": CHAIN.ADVENTURE_LAYER,
  // "deri-chain": CHAIN.DERI_CHAIN, moved to fees/deri-chain.ts: explorer stats api 404 since Dec 2026, fees now come from RPC receipts
  "earnm": CHAIN.EARNM,
  "ethereal": CHAIN.ETHEREAL,
  "eventum": CHAIN.EVENTUM,
  "everclear": CHAIN.EVERCLEAR,
  "hpp": CHAIN.HPP,
  "mind-network": CHAIN.MIND_NETWORK,
  "molten-network": CHAIN.MOLTEN_NETWORK,
  "syndicate": CHAIN.SYNDICATE,
  "xchain": CHAIN.XCHAIN,
  "capx": CHAIN.CAPX,
  "rari": CHAIN.RARI,
  // "shibarium": CHAIN.SHIBARIUM, moved to fees/shibarium.ts: shibariumscan.io is down since Dec 2026, fees now come from RPC receipts
  "vana": CHAIN.VANA,
  "neo-x-mainnet": CHAIN.NEO_X_MAINNET,
  "kub": CHAIN.BITKUB,
  "stratis": CHAIN.STRATIS,
  "superseed": CHAIN.SSEED,
  "swan": CHAIN.SWAN,
  "sx-network": CHAIN.SX,
  "tac": CHAIN.TAC,
  "unit-zero": CHAIN.UNIT0,
  // "viction": CHAIN.TOMOCHAIN, moved to fees/viction.ts: viction.blockscout.com returns 404 on every path, fees now come from RPC receipts
  // "vinu": CHAIN.VINUCHAIN, moved to fees/vinu.ts: vinuexplorer.org stopped serving https after 2026-11-03, fees now come from RPC receipts
  "zilliqa": CHAIN.ZILLIQA,
  "matchain": CHAIN.MATCHAIN,
  "neon": CHAIN.NEON,
  "numbers": CHAIN.NUMBERS,
  "omax": CHAIN.OMAX,
  "onus": CHAIN.ONUS,
  "orderly-network": CHAIN.ORDERLY,
  "perennial-chain": CHAIN.PERENNIAL,
  "prom": CHAIN.PROM,
  "q-protocol": CHAIN.Q_PROTOCOL,
  "rollux": CHAIN.ROLLUX,
  "saakuru": CHAIN.SAAKURU,
  "satoshivm": CHAIN.SVM,
  "shape": CHAIN.SHAPE,
  "songbird": CHAIN.SONGBIRD,
  "genesys": CHAIN.GENESYS,
  "grx-chain": CHAIN.GRX,
  "joc": CHAIN.JOC,
  //"karura": CHAIN.KARURA, tracked in subscan
  "loop": CHAIN.LOOP,
  "cross": CHAIN.CROSS,
  "doma": CHAIN.DOMA,
  "endurance": CHAIN.ACE,
  "exsat": CHAIN.EXSAT,
  "kroma": CHAIN.KROMA,
  "eni": CHAIN.ENI,
  // "coti": CHAIN.COTI, moved to fees/coti.ts: explorer api 503 since Dec 2026, fees now come from RPC receipts
  "mezo": CHAIN.MEZO,
  // "world-mobile": CHAIN.WORLD_MOBILE, moved to fees/world-mobile.ts to report revenue
  // "rise": CHAIN.RISE, moved to fees/rise.ts to account for Ethereum settlement costs
  "citrea": CHAIN.CITREA,
  "moca": CHAIN.MOCA,
  "fluent": CHAIN.FLUENT,
  "lukso": CHAIN.LUKSO,
  "kasplex": CHAIN.KASPLEX,
  "gatelayer": CHAIN.GATE_LAYER,
  "igra": CHAIN.IGRA,
  "shido": CHAIN.SHIDO,
  "b3": CHAIN.B3,
  "degen": CHAIN.DEGEN,
  "eden-chain": CHAIN.EDEN,
  "bsquared": CHAIN.BSQUARED,
}

const deadFromMap: Record<string, string> = {
  "kroma": "2025-06-30",
  "bitcichain": "2025-09-29", // v3.bitciexplorer.com no longer resolves; last nonzero fees 2025-09-28 ($1)
}

const methodologyMap: Record<string, any> = {
  "somnia": {
    methodology: {
      Fees: 'Total SOMI gas fees paid by users (gas usage × gas unit price, after any discounts)',
      Revenue: '50% of total fees are burned',
      HoldersRevenue: '50% of total fees are burned',
    },
    breakdownMethodology: {
      Fees: { [METRIC.TRANSACTION_GAS_FEES]: 'Total SOMI fees paid by users' },
      Revenue: { [METRIC.TRANSACTION_GAS_FEES]: '50% share of total SOMI fees will be burned' },
      HoldersRevenue: { [METRIC.TRANSACTION_GAS_FEES]: '50% share of total SOMI fees will be burned' },
    },
  },
}

const protocols: Record<string, any> = {}
for (const [name, chain] of Object.entries(protocolChainMap)) {
  const adapter = blockscoutFeeAdapter2(chain)
  if (deadFromMap[name]) (adapter as any).deadFrom = deadFromMap[name]
  const extra = methodologyMap[name]
  if (extra) Object.assign(adapter, extra)
  protocols[name] = adapter
}

export const { protocolList, getAdapter } = createFactoryExports(protocols)
