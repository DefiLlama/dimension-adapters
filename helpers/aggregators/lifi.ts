import { CHAIN } from "../../helpers/chains";
import { Chain } from "../../adapters/types";
import { httpGet } from "../../utils/fetchURL";
import { sleep } from "../../utils/utils";

type IContract = {
  [c: string | Chain]: {
    id: string;
    start: string;
    // numeric LI.FI chainId for the analytics API; needed when `id` is a contract address and the chain is
    // read from the API: LIFI_API_CHAINS, and every chain in the Jumper adapters. Falls back to `id`.
    chainId?: string;
    deadFrom?: string;
  }
}

export interface LifiFeeCost {
  name: string;
  amount: string;
  amountUSD?: string;
  feeSplit?: {
    integratorFee: string;
    lifiFee: string;
  };
  token: {
    address: string;
    chainId: number;
  };
}

export interface LifiTransfer {
  transactionId: string;
  status: string;
  substatus?: string;
  sending: {
    txHash: string;
    amount: string;
    token: {
      address: string;
    };
    amountUSD: string;
    chainId: number;
    timestamp: number;
  };
  receiving: {
    txHash?: string;
    chainId: number;
    token?: {
      address: string;
    };
  };
  metadata: {
    integrator: string;
  };
  feeCosts?: LifiFeeCost[];
}

interface LifiResponse {
  data: LifiTransfer[];
  hasPrevious: boolean;
  hasNext: boolean;
  next?: string;
}

// source: https://github.com/lifinance/contracts/tree/3c3d5c89223c8d43612c3c8a5cbb2a06e877e9bd/deployments
export const LifiDiamonds: IContract = {
  [CHAIN.BITCOIN]: {
    id: '20000000000001',
    start: '2023-03-11'
  },
  [CHAIN.SOLANA]: {
    id: '1151111081099710',
    start: '2024-01-01'
  },
  [CHAIN.SUI]: {
    id: '9270000000000000',
    start: '2025-07-01'
  },
  // Tron is fetched via the LI.FI analytics API; id is the LI.FI chainId
  [CHAIN.TRON]: {
    id: '728126428',
    start: '2026-04-17'
  },
  [CHAIN.MOONBEAM]: {
    id: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
    chainId: '1284',
    start: '2022-10-18',
    deadFrom: '2026-10-14',
  },
  [CHAIN.MOONRIVER]: {
    id: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
    chainId: '1285',
    start: '2023-10-18',
    deadFrom: '2026-01-06', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  [CHAIN.FRAXTAL]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '252',
    start: '2024-06-27'
  },
  [CHAIN.CELO]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '42220',
    start: '2022-10-18'
  },
  [CHAIN.LISK]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '1135',
    start: '2024-12-09',
    deadFrom: '2026-11-08', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  [CHAIN.ABSTRACT]: {
    id: '0x4f8C9056bb8A3616693a76922FA35d53C056E5b3',
    chainId: '2741',
    start: '2025-01-15',
    deadFrom: '2026-12-14', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day, chain winddown 2026-12-15
  },
  [CHAIN.SONIC]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '146',
    start: '2025-01-22'
  },
  [CHAIN.UNICHAIN]: {
    id: '0x864b314D4C5a0399368609581d3E8933a63b9232',
    chainId: '130',
    start: '2025-02-12'
  },
  // [CHAIN.VELAS]: {
  //   id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
  //   start: '2022-10-20'
  // },
  [CHAIN.APECHAIN]: {
    id: '0x2dea447e7dc6cd2f10b31bF10dCB30F87E838417',
    chainId: '33139',
    start: '2025-01-20'
  },
  [CHAIN.BERACHAIN]: {
    id: '0xf909c4Ae16622898b885B89d7F839E0244851c66',
    chainId: '80094',
    start: '2025-02-12'
  },
  [CHAIN.INK]: {
    // deployments/ink.json (0x1231deb6... has no code on Ink)
    id: '0x864b314D4C5a0399368609581d3E8933a63b9232',
    chainId: '57073',
    start: '2025-01-22'
  },
  [CHAIN.OP_BNB]: {
    id: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
    chainId: '204',
    start: '2023-10-24',
    deadFrom: '2026-10-14', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  [CHAIN.SONEIUM]: {
    id: '0x864b314D4C5a0399368609581d3E8933a63b9232',
    chainId: '1868',
    start: '2025-02-17'
  },
  [CHAIN.AURORA]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '1313161554',
    start: '2022-10-21',
    deadFrom: '2026-01-07', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  [CHAIN.ARBITRUM]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '42161',
    start: '2023-08-21'
  },
  [CHAIN.OPTIMISM]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '10',
    start: '2023-07-25'
  },
  [CHAIN.BASE]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '8453',
    start: '2023-08-15'
  },
  [CHAIN.ETHEREUM]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '1',
    start: '2023-07-27'
  },
  [CHAIN.AVAX]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '43114',
    start: '2022-10-18'
  },
  [CHAIN.BSC]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '56',
    start: '2023-07-21',
  },
  [CHAIN.LINEA]: {
    id: '0xDE1E598b81620773454588B85D6b5D4eEC32573e',
    chainId: '59144',
    start: '2023-08-28'
  },
  [CHAIN.MANTLE]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '5000',
    start: '2024-05-13'
  },
  [CHAIN.POLYGON]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '137',
    start: '2023-07-20'
  },
  [CHAIN.POLYGON_ZKEVM]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '1101',
    start: '2023-06-01',
    deadFrom: '2026-01-07', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  [CHAIN.FANTOM]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '250',
    start: '2022-10-18',
    deadFrom: '2025-11-11', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  [CHAIN.MODE]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '34443',
    start: '2024-04-15'
  },
  [CHAIN.SCROLL]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '534352',
    start: '2024-02-06'
  },
  [CHAIN.ERA]: {
    id: '0x341e94069f53234fe6dabef707ad424830525715',
    chainId: '324',
    start: '2023-07-13'
  },
  [CHAIN.METIS]: {
    id: '0x24ca98fB6972F5eE05f0dB00595c7f68D9FaFd68',
    chainId: '1088',
    start: '2024-02-03'
  },
  [CHAIN.XDAI]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '100',
    start: '2023-07-24'
  },
  [CHAIN.TAIKO]: {
    id: '0x3A9A5dBa8FE1C4Da98187cE4755701BCA182f63b',
    chainId: '167000',
    start: '2024-08-15'
  },
  [CHAIN.BLAST]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '81457',
    start: '2024-05-17',
    deadFrom: '2026-10-14', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  // [CHAIN.BOBA]: {
  //   id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
  //   chainId: '288',
  //   start: '2022-10-21',
  // },
  [CHAIN.FUSE]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '122',
    start: '2023-10-19'
  },
  [CHAIN.CRONOS]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '25',
    start: '2023-10-19'
  },
  [CHAIN.GRAVITY]: {
    id: '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae',
    chainId: '1625',
    start: '2024-07-30',
    deadFrom: '2026-11-03', // LI.FI dropped the chain (not in li.quest/v1/chains); last transfer on this day
  },
  [CHAIN.KATANA]: {
    id: '0xC59fe32C9549e3E8B5dCcdAbC45BD287Bd5bA2bc',
    chainId: '747474',
    start: '2025-07-01'
  },
  // DefiLlama does not differentiate HyperEVM from Hyperliquid; this uses the HyperEVM diamond deployment
  [CHAIN.HYPERLIQUID]: {
    id: '0x0a0758d937d1059c356D4714e57F5df0239bce1A',
    chainId: '999',
    start: '2025-05-19'
  },
  [CHAIN.KLAYTN]: {
    id: '0x1255d17c1BC2f764d087536410879F2d0D8772fD',
    chainId: '8217',
    start: '2025-08-01'
  },
  [CHAIN.PLUME]: {
    id: '0x6f5C8Bb0C5Fe4ECeAC40EE1C238EaB6bbb29761c',
    chainId: '98866',
    start: '2025-09-01'
  },
  [CHAIN.ROBINHOOD]: {
    id: '0xB477751B76CF82d00a686A1232f5fCD772414Af3',
    chainId: '4663',
    start: '2026-05-11'
  },
  [CHAIN.MONAD]: {
    id: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
    chainId: '143',
    start: '2025-10-02'
  },
  // deployments/arc.json; start is Arc's public launch, the first day of sustained swaps.
  // Fetched via the LI.FI analytics API: most Arc swaps pair USDC with tokens that have no
  // DefiLlama price yet, so the getLogs path valued them at $0 (~13% of swap volume counted)
  [CHAIN.ARC]: {
    id: '0xA4072583658Fae592A3506A42431cb6316a8d40b',
    chainId: '5042',
    start: '2026-09-16'
  },
  // Sei is fetched via the LI.FI analytics API (getLogs unreliable here); id is the LI.FI chainId
  [CHAIN.SEI]: {
    id: '1329',
    start: '2024-06-07'
  },
  // Rootstock public nodes do not support eth_getLogs, so it is fetched via the
  // analytics API; id is the LI.FI chainId
  [CHAIN.ROOTSTOCK]: {
    id: '30',
    start: '2024-05-24'
  },
  [CHAIN.IMX]: {
    id: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
    chainId: '13371',
    start: '2024-08-01'
  },
  [CHAIN.XLAYER]: {
    id: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
    chainId: '196',
    start: '2024-09-23'
  },
  [CHAIN.WC]: {
    id: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
    chainId: '480',
    start: '2024-12-02'
  },
  [CHAIN.SWELLCHAIN]: {
    id: '0x76F6937a41910F075024138066708B36139AC104',
    chainId: '1923',
    start: '2025-04-07'
  },
  [CHAIN.ETHERLINK]: {
    id: '0x977474593c982cFa8b197cAE302e6d01f789435b',
    chainId: '42793',
    start: '2025-04-08'
  },
  [CHAIN.SUPERPOSITION]: {
    id: '0x03d55A7896097801B1dE90b4E3E0392CE279180A',
    chainId: '55244',
    start: '2025-04-16'
  },
  // [CHAIN.LENS]: {
  //   id: '0xF3B20515d9B193531c48E47c18aF16d1e5d28f9a',
  //   chainId: '232',
  //   start: '2025-04-21',
  // },
  [CHAIN.XDC]: {
    id: '0x055d4612Ec74aD799C6cB4dF72C0Ab8dbDBCBAfa',
    chainId: '50',
    start: '2025-05-19'
  },
  // [CHAIN.BOB]: {
  //   id: '0x452Cf1B8597E6319Cd21abd847312bF17E26d8d1',
  //   chainId: '60808',
  //   start: '2025-05-21',
  // },
  [CHAIN.FLARE]: {
    id: '0x198FC70Dfe05E755C81e54bd67Bff3F729344B9b',
    chainId: '14',
    start: '2025-06-04'
  },
  [CHAIN.RONIN]: {
    id: '0x452Cf1B8597E6319Cd21abd847312bF17E26d8d1',
    chainId: '2020',
    start: '2025-06-20'
  },
  [CHAIN.VANA]: {
    id: '0x198FC70Dfe05E755C81e54bd67Bff3F729344B9b',
    chainId: '1480',
    start: '2025-06-24'
  },
  [CHAIN.SOPHON]: {
    id: '0x81aFE8745038A0B63782186bcD1a4f27cB2Aef9d',
    chainId: '50104',
    start: '2025-08-04',
    deadFrom: '2026-06-01'
  },
  [CHAIN.PLASMA]: {
    id: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
    chainId: '9745',
    start: '2025-09-09'
  },
  [CHAIN.FLOW]: {
    id: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
    chainId: '747',
    start: '2025-09-12'
  },
  [CHAIN.HEMI]: {
    id: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
    chainId: '43111',
    start: '2025-09-16'
  },
  [CHAIN.STABLE]: {
    id: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
    chainId: '988',
    start: '2025-11-11'
  },
  // Chains below are fetched via the LI.FI analytics API; id is the LI.FI chainId
  // (https://li.quest/v1/chains). start = first DONE LI.FI transfer sent from the chain.
  [CHAIN.MEGAETH]: {
    id: '4326',
    start: '2026-01-08'
  },
  [CHAIN.MORPH]: {
    id: '2818',
    start: '2026-03-10'
  },
  [CHAIN.TEMPO]: {
    id: '4217',
    start: '2026-03-30'
  },
  [CHAIN.PHAROS]: {
    id: '1672',
    start: '2026-04-28'
  },
  [CHAIN.SOMNIA]: {
    id: '5031',
    start: '2026-05-14'
  },
  [CHAIN.OG]: {
    id: '16661',
    start: '2026-06-12'
  },
  [CHAIN.INJECTIVE]: {
    id: '1776',
    start: '2026-07-17'
  },
  [CHAIN.ELYSIUM]: {
    id: '99901',
    start: '2026-11-06'
  }
}

// Integrator tags under the Jumper umbrella: the main app, legacy transferto.xyz, the gas/gasless flows and the
// Advanced, RWA and Perps products. Shared by the Jumper swap and bridge adapters so the two cannot drift apart.
export const JUMPER_INTEGRATORS = [
  'jumper.exchange', 'transferto.xyz', 'jumper.exchange.gas', 'lifi-gasless-jumper',
  'jumperadvanced', 'jumperrwa', 'perps-widget', 'jumperperps',
]


// Chains whose volume is fetched via the LI.FI analytics API instead of on-chain getLogs
// (non-EVM chains, or low-volume EVM chains not on the DefiLlama logs indexer whose public
// RPCs don't serve a full day of eth_getLogs reliably). For every chain here, the API fromChain
// param comes from LifiDiamonds[chain].chainId ?? id, so set a numeric chainId (or make id itself
// the numeric LI.FI chainId), else the API returns 400.
export const LIFI_API_CHAINS = [
  CHAIN.BITCOIN, CHAIN.SOLANA, CHAIN.SUI, CHAIN.TRON, CHAIN.SEI, CHAIN.ROOTSTOCK,
  CHAIN.TAIKO, CHAIN.FLARE, CHAIN.XDC,
  // EVM chain whose tokens DefiLlama mostly cannot price yet (see its LifiDiamonds entry)
  CHAIN.ARC,
  // low-volume chains not on the DefiLlama logs indexer: routed via API to avoid flaky RPC getLogs
  // CHAIN.BOBA, CHAIN.LENS, CHAIN.BOB: commented out like their LifiDiamonds entries
  CHAIN.MOONBEAM, CHAIN.FRAXTAL, CHAIN.CELO, CHAIN.LISK, CHAIN.APECHAIN, CHAIN.INK, CHAIN.MANTLE, CHAIN.METIS, CHAIN.FUSE, CHAIN.CRONOS, CHAIN.GRAVITY, CHAIN.KLAYTN, CHAIN.PLUME, CHAIN.IMX, CHAIN.WC, CHAIN.SWELLCHAIN, CHAIN.ETHERLINK, CHAIN.SUPERPOSITION, CHAIN.RONIN, CHAIN.VANA, CHAIN.SOPHON, CHAIN.PLASMA, CHAIN.FLOW, CHAIN.HEMI, CHAIN.STABLE,
  CHAIN.MEGAETH, CHAIN.MORPH, CHAIN.TEMPO, CHAIN.PHAROS, CHAIN.SOMNIA, CHAIN.OG, CHAIN.INJECTIVE, CHAIN.ELYSIUM,
]

// LI.FI dropped support for these chains: they are absent from li.quest/v1/chains and the analytics
// API answers 400, which burned 3 retries per chain on every run. They stay in LifiDiamonds and
// LIFI_API_CHAINS so their history is preserved and getLogs (unreliable on all four) is not used.
export const LIFI_UNSUPPORTED_CHAINS: string[] = [
  CHAIN.TAIKO, CHAIN.SWELLCHAIN, CHAIN.SUPERPOSITION, CHAIN.SOPHON,
]

export const LifiFeeCollectors: IContract = {
  [CHAIN.ABSTRACT]: {
    id: '0xde6A2171959d7b82aAD8e8B14cc84684C3a186AC',
    start: '2025-01-15'
  },
  [CHAIN.APECHAIN]: {
    id: '0xEe80aaE1e39b1d25b9FC99c8edF02bCd81f9eA30',
    start: '2025-01-20'
  },
  [CHAIN.ARBITRUM]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2023-08-21'
  },
  [CHAIN.AURORA]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2022-10-21'
  },
  [CHAIN.AVAX]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2022-10-18'
  },
  [CHAIN.BASE]: {
    id: '0x0A6d96E7f4D7b96CFE42185DF61E64d255c12DFf',
    start: '2023-08-15'
  },
  [CHAIN.BERACHAIN]: {
    id: '0x070EC43b4222E0f17EEcD2C839cb9D1D5adeF73c',
    start: '2025-02-12'
  },
  // [CHAIN.BITCOIN]: {
  //     id: '20000000000001',
  //     start: '2023-03-11'
  // },
  [CHAIN.BLAST]: {
    id: '0xF048e5816B0C7951AC179f656C5B86e5a79Bd7b5',
    start: '2024-05-17'
  },
  [CHAIN.BOBA]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2022-10-21'
  },
  [CHAIN.BSC]: {
    id: '0xbD6C7B0d2f68c2b7805d88388319cfB6EcB50eA9',
    start: '2023-07-21'
  },
  [CHAIN.CELO]: {
    id: '0xF048e5816B0C7951AC179f656C5B86e5a79Bd7b5',
    start: '2022-10-18'
  },
  [CHAIN.CRONOS]: {
    id: '0x11d40Dc8Ff0CE92F54A315aD8e674a55a866cBEe',
    start: '2023-10-19'
  },
  // [CHAIN.EVMOS]: {
  //   id: '0xB49EaD76FE09967D7CA0dbCeF3C3A06eb3Aa0cB4',
  //   start: '2022-10-24'
  // },
  [CHAIN.ERA]: {
    id: '0x8dBf6f59187b2EB36B980F3D8F4cFC6DC4E4642e',
    start: '2023-07-13'
  },
  [CHAIN.ETHEREUM]: {
    id: '0xbD6C7B0d2f68c2b7805d88388319cfB6EcB50eA9',
    start: '2023-07-27'
  },
  [CHAIN.FANTOM]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2022-10-18'
  },
  [CHAIN.FRAXTAL]: {
    id: '0x7956280Ec4B4d651C4083Ca737a1fa808b5319D8',
    start: '2024-06-27'
  },
  [CHAIN.FUSE]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2023-10-19'
  },
  [CHAIN.GRAVITY]: {
    id: '0x79540403cdE176Ca5f1fb95bE84A7ec91fFDEF76',
    start: '2024-07-30'
  },
  [CHAIN.INK]: {
    id: '0x8295805320853d6B28778fC8f5199327e62e3d87',
    start: '2025-01-22'
  },
  [CHAIN.LINEA]: {
    id: '0xA4A24BdD4608D7dFC496950850f9763B674F0DB2',
    start: '2023-08-28'
  },
  [CHAIN.LISK]: {
    id: '0x50D5a8aCFAe13Dceb217E9a071F6c6Bd5bDB4155',
    start: '2024-12-09'
  },
  [CHAIN.MANTLE]: {
    id: '0xF048e5816B0C7951AC179f656C5B86e5a79Bd7b5',
    start: '2024-05-13'
  },
  [CHAIN.METIS]: {
    id: '0x27f0e36dE6B1BA8232f6c2e87E00A50731048C6B',
    start: '2024-02-03'
  },
  [CHAIN.MODE]: {
    id: '0xF048e5816B0C7951AC179f656C5B86e5a79Bd7b5',
    start: '2024-04-15'
  },
  [CHAIN.MOONBEAM]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2022-10-18'
  },
  [CHAIN.MOONRIVER]: {
    id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
    start: '2023-10-18'
  },
  [CHAIN.OP_BNB]: {
    id: '0x6A2420650139854F17964b8C3Bb60248470aB57E',
    start: '2023-10-24'
  },
  [CHAIN.OPTIMISM]: {
    id: '0xbD6C7B0d2f68c2b7805d88388319cfB6EcB50eA9',
    start: '2023-07-25'
  },
  [CHAIN.POLYGON]: {
    id: '0xbD6C7B0d2f68c2b7805d88388319cfB6EcB50eA9',
    start: '2023-07-20'
  },
  [CHAIN.POLYGON_ZKEVM]: {
    id: '0xB49EaD76FE09967D7CA0dbCeF3C3A06eb3Aa0cB4',
    start: '2023-06-01'
  },
  // [CHAIN.ROOTSTOCK]: {
  //   id: '0xF048e5816B0C7951AC179f656C5B86e5a79Bd7b5',
  //   start: '2024-05-27'
  // },
  [CHAIN.SCROLL]: {
    id: '0xF048e5816B0C7951AC179f656C5B86e5a79Bd7b5',
    start: '2024-02-06'
  },
  /* [CHAIN.SEI]: {
      id: '0x7956280Ec4B4d651C4083Ca737a1fa808b5319D8',
      start: '2024-05-27'
  }, */
  // [CHAIN.SOLANA]: {
  //     id: '1151111081099710',
  //     start: '2024-01-01'
  // },
  [CHAIN.SONEIUM]: {
    id: '0x8295805320853d6B28778fC8f5199327e62e3d87',
    start: '2025-02-17'
  },
  [CHAIN.SONIC]: {
    id: '0xaFb8cC8fCd71cd768Ce117C11eB723119FCDb1f8',
    start: '2025-01-22'
  },
  [CHAIN.SUPERPOSITION]: {
    id: '0x15b9Cf781B4A79C00E4dB7b49d8Bf67359a87Fd2',
    start: '2025-04-24',
    deadFrom: '2026-06-01'
  },
  [CHAIN.SWELLCHAIN]: {
    id: '0x5d9C68B76809B33317d869FF6034929F4458913c',
    start: '2025-04-23',
    deadFrom: '2026-06-01'
  },
  [CHAIN.TAIKO]: {
    id: '0xDd8A081efC90DFFD79940948a1528C51793C4B03',
    start: '2024-08-15',
    deadFrom: '2026-06-01'
  },
  [CHAIN.UNICHAIN]: {
    id: '0x8295805320853d6B28778fC8f5199327e62e3d87',
    start: '2025-02-12'
  },
  // [CHAIN.VELAS]: {
  //     id: '0xB0210dE78E28e2633Ca200609D9f528c13c26cD9',
  //     start: '2022-10-20'
  // },
  [CHAIN.XDAI]: {
    id: '0xbD6C7B0d2f68c2b7805d88388319cfB6EcB50eA9',
    start: '2023-07-24'
  },
  [CHAIN.KATANA]: {
    id: '0xB7ea489dB36820f0d57F1A67353AA4f5d0890ce3',
    start: '2025-07-01'
  },
  [CHAIN.PLUME]: {
    id: '0x3e46137a80BB3c14906505d0f78ADbb2deDb9E3f',
    start: '2025-09-01'
  },
  [CHAIN.ROBINHOOD]: {
    id: '0xAD257784C6D50640d1EFa31cfB3e75bD566f63BA',
    start: '2026-05-11'
  },
  [CHAIN.HEMI]: {
    id: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
    start: '2025-09-07'
  },
  [CHAIN.MONAD]: {
    id: '0x954d55105CDF5371224268691FAf6178be5f62F5',
    start: '2025-10-02'
  },
  // HyperEVM, deployments/hyperevm.json
  [CHAIN.HYPERLIQUID]: {
    id: '0x7CaC679Cc2dF9c602590eA4965091F54EC32F2Fc',
    start: '2025-05-19'
  },
  // deployments/arc.json; start matches the Arc LifiDiamonds entry (public launch)
  [CHAIN.ARC]: {
    id: '0x0604811F11863AA7904CF07c27875c80134744c7',
    start: '2026-09-16'
  },
  // deployments/<chain>.json FeeCollector; start matches the chain's LifiDiamonds entry, except X Layer.
  // World Chain and Etherlink have volume in LifiDiamonds but no fee leg here yet.
  // X Layer: no FeesCollected from this collector between its deployment (2024-09-20) and block 18460000 (2025-06-17),
  // and the shared FeeForwarders had no code at that block
  [CHAIN.XLAYER]: {
    id: '0xC69994fd72824ca98F8a0B1E2ABc954E65a91cf4',
    start: '2025-06-17'
  },
  [CHAIN.FLARE]: {
    id: '0xa0acea90a4755E3C9647a2d8889bfEEb1D6C7960',
    start: '2025-06-04'
  },
  [CHAIN.RONIN]: {
    id: '0xFEd2370437dF9c1302Fe4f0840A91fc0091DA1F2',
    start: '2025-06-20'
  },
  [CHAIN.KLAYTN]: {
    id: '0x5e6525c873D6FD3D6BE0D9845018F6298583981d',
    start: '2025-08-01'
  },
  [CHAIN.PLASMA]: {
    id: '0x954d55105CDF5371224268691FAf6178be5f62F5',
    start: '2025-09-09'
  },
  [CHAIN.FLOW]: {
    id: '0x954d55105CDF5371224268691FAf6178be5f62F5',
    start: '2025-09-12'
  },
  [CHAIN.STABLE]: {
    id: '0xF061930bc5154b72Bf90bA22840a6bEf20F4c83F',
    start: '2025-11-11'
  },
}

// LI.FI's analytics API occasionally reports a wildly wrong amountUSD: e.g. on 2026-06-29 a
// Solana->Ethereum USDC bridge that on-chain delivered ~$1 (0.997 USDC) was tagged $99.7M,
// spiking the daily total from ~$0.6M to ~$100M. Drop single transfers above this ceiling; it
// sits far above any legit single bridge on these chains (observed max ~$60k, daily totals $1-5M).
// ponytail: blunt magnitude cap, catches the egregious 10^8-off errors, not subtle mispricing.
export const MAX_TRANSFER_USD = 50_000_000;

// li.quest 429s when every API-routed chain paginates at once, so all analytics requests from this
// process go through a single queue with a gap between them. Retrying alone does not help: the
// retries just rejoin the same stampede.
// ponytail: one global lock, serial by design. Move to a small concurrency pool if runs get too slow.
const REQUEST_GAP_MS = 300;
let requestQueue: Promise<any> = Promise.resolve();

const MAX_RETRIES = 5;

const fetchLifi = async (url: string): Promise<any> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await httpGet(url);
    } catch (error: any) {
      const status = Number(String(error?.message).match(/status code (\d+)/)?.[1]);
      if ((status >= 400 && status < 500 && status !== 429) || attempt >= MAX_RETRIES) throw error;
      const retryInSeconds = Number(String(error?.axiosError).match(/retry in (\d+) second/)?.[1]);
      await sleep(status === 429 ? ((retryInSeconds || 60) + 1) * 1000 : 5000);
    }
  }
};

const queuedFetch = (url: string): Promise<any> => {
  const result = requestQueue.then(() => fetchLifi(url));
  requestQueue = result.catch(() => undefined).then(() => sleep(REQUEST_GAP_MS));
  return result;
};

export const fetchVolumeFromLIFIAPI = async (chain: Chain, start: number, endTime: number, integrators?: string[], exclude_integrators?: string[], swapType?: 'cross-chain' | 'same-chain'): Promise<number> => {
  if (LIFI_UNSUPPORTED_CHAINS.includes(chain)) return 0;

  let hasMore = true;
  let totalValue = 0;
  let nextCursor: string | undefined;

  // the analytics API keys on the numeric LI.FI chainId; `id` may be a diamond address
  const apiChainId = LifiDiamonds[chain].chainId ?? LifiDiamonds[chain].id;

  while (hasMore) {
    const params = new URLSearchParams({
      fromChain: apiChainId,
      fromTimestamp: start.toString(),
      toTimestamp: endTime.toString(),
      status: 'DONE',
      limit: '1000'
    });

    if (nextCursor) {
      params.append('next', nextCursor);
    }

    const url = `https://li.quest/v2/analytics/transfers?${params}`;
    const response = await queuedFetch(url) as LifiResponse;

    if (!response?.data || !Array.isArray(response.data)) {
      break;
    }

    const transfers = response.data;

    transfers.forEach((tx) => {
      if (
        tx.status === 'DONE' &&
        // a refunded bridge is DONE with the source chain as receiving chain: it is not a swap
        tx.substatus !== 'REFUNDED' &&
        // enforce the requested window client-side: the API filter is by chain, but with hourly
        // runs we must drop any transfer whose timestamp falls outside [start, endTime]
        tx.sending.timestamp >= start && tx.sending.timestamp < endTime &&
        (swapType === 'cross-chain' ? tx.receiving.chainId !== Number(apiChainId) : tx.receiving.chainId === Number(apiChainId)) &&
        (integrators && integrators.length > 0 ? integrators.includes(tx.metadata.integrator) : true) &&
        (exclude_integrators && exclude_integrators.length > 0 ? !exclude_integrators.includes(tx.metadata.integrator) : true)
      ) {
        const value = parseFloat(tx.sending.amountUSD) || 0;
        if (value > MAX_TRANSFER_USD) return; // skip corrupt amountUSD outliers (see MAX_TRANSFER_USD)
        totalValue += value;
      }
    });

    nextCursor = response.next;
    hasMore = response.hasNext;
  }

  return totalValue;
};

// DONE transfers sent in [start, endTime) by `integrators` (empty = all), from `chain` or all chains, and optionally
// only those sent or received by `wallet`
export const fetchTransfersFromLIFIAPI = async (start: number, endTime: number, integrators: string[], chain?: Chain, wallet?: string): Promise<LifiTransfer[]> => {
  if (chain && LIFI_UNSUPPORTED_CHAINS.includes(chain)) return [];

  const transfers: LifiTransfer[] = [];
  let nextCursor: string | undefined;

  do {
    const params = new URLSearchParams({
      fromTimestamp: start.toString(),
      toTimestamp: endTime.toString(),
      status: 'DONE',
      limit: '1000'
    });
    if (integrators.length) params.append('integrator', integrators.join(','));
    if (chain) params.append('fromChain', LifiDiamonds[chain].chainId ?? LifiDiamonds[chain].id);
    if (wallet) params.append('wallet', wallet);
    if (nextCursor) params.append('next', nextCursor);

    const response = await queuedFetch(`https://li.quest/v2/analytics/transfers?${params}`) as LifiResponse;
    if (!Array.isArray(response?.data)) throw new Error(`LI.FI analytics API returned no transfers for ${chain ?? 'all chains'}`);

    transfers.push(...response.data.filter((tx) => tx.status === 'DONE' && tx.sending.timestamp >= start && tx.sending.timestamp < endTime));
    nextCursor = response.hasNext ? response.next : undefined;
  } while (nextCursor);

  return transfers;
};

type ChainVolume = { sameChain: number; crossChain: number };
const integratorVolumeCache = new Map<string, Promise<Map<number, ChainVolume>>>();

// Same-chain (swap) or cross-chain (bridge) USD volume that `integrators` sent from `chain` in [start, endTime).
// One all-chain query per window with the integrator filter applied server-side, shared by every chain of the run,
// so only these integrators' transfers are paged instead of every LI.FI transfer of every chain. With no fromChain,
// chains LI.FI dropped (which answer 400 as fromChain, see LIFI_UNSUPPORTED_CHAINS) still return their history.
export const fetchIntegratorVolumeFromLIFIAPI = async (chain: Chain, start: number, endTime: number, integrators: string[], swapType: 'cross-chain' | 'same-chain'): Promise<number> => {
  const key = `${start}-${endTime}-${integrators.join(',')}`;
  if (!integratorVolumeCache.has(key)) {
    if (integratorVolumeCache.size >= 24) integratorVolumeCache.delete(integratorVolumeCache.keys().next().value!);
    integratorVolumeCache.set(key, fetchTransfersFromLIFIAPI(start, endTime, integrators)
      .then((transfers) => {
        const byChain = new Map<number, ChainVolume>();
        for (const tx of transfers) {
          // a refunded bridge is DONE with the source chain as receiving chain: it moved nothing
          if (tx.substatus === 'REFUNDED' || !integrators.includes(tx.metadata.integrator)) continue;
          const value = parseFloat(tx.sending.amountUSD) || 0;
          if (value > MAX_TRANSFER_USD) continue; // skip corrupt amountUSD outliers (see MAX_TRANSFER_USD)
          const volume = byChain.get(tx.sending.chainId) ?? { sameChain: 0, crossChain: 0 };
          if (tx.receiving.chainId === tx.sending.chainId) volume.sameChain += value;
          else volume.crossChain += value;
          byChain.set(tx.sending.chainId, volume);
        }
        return byChain;
      })
      .catch((error) => {
        integratorVolumeCache.delete(key);
        throw error;
      }));
  }

  const volume = (await integratorVolumeCache.get(key)!).get(Number(LifiDiamonds[chain].chainId ?? LifiDiamonds[chain].id));
  return (swapType === 'same-chain' ? volume?.sameChain : volume?.crossChain) ?? 0;
};
