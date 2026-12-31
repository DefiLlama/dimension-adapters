import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const historicalVolumeEndpoint = "https://api-3rd.bitkeep.com/swap-go/open/getOrderDayVolume"

interface IVolumeall {
  volume: string;
  date: string;
}

//https://dune.com/queries/5561137/9053445
const inflatedApiVolumes: Record<string, { date: string, realVolume: number }[]> = {
  [CHAIN.SOLANA]: [
    {
      date: "2026-03-22",
      realVolume: 2681396
    }
  ],
  [CHAIN.ETHEREUM]: [
    {
      date: "2026-04-11",
      realVolume: 10274944
    }
  ],
  [CHAIN.BSC]: [
    {
      date: "2026-03-27",
      realVolume: 3048229
    },
    {
      date: "2026-04-23",
      realVolume: 1928246
    },
    {
      date: "2026-04-26",
      realVolume: 7203337
    },
  ]
}

// the api answers an empty list for chain=ripple, XRPL volume is under chain=xrp
const apiChain: Record<string, string> = {
  [CHAIN.RIPPLE]: 'xrp',
}

// to compute volume on chain: https://github.com/DefiLlama/dimension-adapters/pull/2059#issuecomment-2469986758
const fetch = async (options: FetchOptions) => {
  if (inflatedApiVolumes[options.chain]) {
    const realVolume = inflatedApiVolumes[options.chain].find(item => item.date === options.dateString)?.realVolume;
    if (realVolume) return { dailyVolume: realVolume }
  }
  const historicalVolume: IVolumeall[] = (await fetchURL(historicalVolumeEndpoint + `?chain=${apiChain[options.chain] ?? options.chain}`))?.data?.list;
  const dailyVolume = historicalVolume?.find(dayItem => (new Date(dayItem.date).getTime() / 1000) === options.startOfDay)?.volume

  return { dailyVolume };
}

const CHAINS: Array<CHAIN> = [
  CHAIN.APTOS,
  CHAIN.HYPERLIQUID,
  CHAIN.SOLANA,
  CHAIN.BLAST,
  CHAIN.BITCOIN,
  CHAIN.ARBITRUM,
  CHAIN.KLAYTN,
  CHAIN.SONIC,
  CHAIN.MANTLE,
  CHAIN.RIPPLE,
  CHAIN.AVAX,
  CHAIN.LINEA,
  CHAIN.SUI,
  CHAIN.SCROLL,
  CHAIN.BASE,
  CHAIN.POLYGON,
  CHAIN.TON,
  CHAIN.CRONOS,
  CHAIN.DOGECHAIN,
  CHAIN.BERACHAIN,
  CHAIN.MONAD,
  CHAIN.TRON,
  CHAIN.CELO,
  CHAIN.BSC,
  CHAIN.MORPH,
  CHAIN.XLAYER,
  CHAIN.CORE,
  CHAIN.OP_BNB,
  CHAIN.ZKSYNC,
  CHAIN.ETHEREUM,
  CHAIN.OPTIMISM,
  CHAIN.FANTOM,
  CHAIN.PLASMA,
  CHAIN.SEI,
  CHAIN.ROBINHOOD,
  CHAIN.INK,
  CHAIN.ARC
];

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: CHAINS,
  start: '2025-04-01',
  runAtCurrTime: true, //API has results only for the latest day
};

export default adapter;
