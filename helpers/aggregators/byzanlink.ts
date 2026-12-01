import { FetchOptions } from "../../adapters/types";
import { httpGet } from "../../utils/fetchURL";
import { CHAIN } from "../chains";

export const BYZANLINK_CHAINS: Record<string, { id: number; start: string }> = {
  [CHAIN.BASE]: { id: 8453, start: "2026-10-07" },
  [CHAIN.ARBITRUM]: { id: 42161, start: "2026-11-19" },
  [CHAIN.ETHEREUM]: { id: 1, start: "2026-11-23" },
  [CHAIN.SOLANA]: { id: 101, start: "2026-11-19" },
  [CHAIN.OPTIMISM]: { id: 10, start: "2026-12-01" },
  [CHAIN.FLARE]: { id: 14, start: "2026-12-01" },
  [CHAIN.CRONOS]: { id: 25, start: "2026-12-01" },
  [CHAIN.ROOTSTOCK]: { id: 30, start: "2026-12-01" },
  [CHAIN.TELOS]: { id: 40, start: "2026-12-01" },
  [CHAIN.XDC]: { id: 50, start: "2026-12-01" },
  [CHAIN.BSC]: { id: 56, start: "2026-12-01" },
  [CHAIN.TOMOCHAIN]: { id: 88, start: "2026-12-01" },
  [CHAIN.XDAI]: { id: 100, start: "2026-12-01" },
  [CHAIN.FUSE]: { id: 122, start: "2026-12-01" },
  [CHAIN.UNICHAIN]: { id: 130, start: "2026-12-01" },
  [CHAIN.POLYGON]: { id: 137, start: "2026-12-01" },
  [CHAIN.MONAD]: { id: 143, start: "2026-12-01" },
  [CHAIN.SONIC]: { id: 146, start: "2026-12-01" },
  [CHAIN.XLAYER]: { id: 196, start: "2026-12-01" },
  [CHAIN.FRAXTAL]: { id: 252, start: "2026-12-01" },
  [CHAIN.ERA]: { id: 324, start: "2026-12-01" },
  [CHAIN.WC]: { id: 480, start: "2026-12-01" },
  [CHAIN.FLOW]: { id: 747, start: "2026-12-01" },
  [CHAIN.STABLE]: { id: 988, start: "2026-12-01" },
  [CHAIN.HYPERLIQUID]: { id: 999, start: "2026-12-01" },
  [CHAIN.METIS]: { id: 1088, start: "2026-12-01" },
  [CHAIN.SEI]: { id: 1329, start: "2026-12-01" },
  [CHAIN.VANA]: { id: 1480, start: "2026-12-01" },
  [CHAIN.PHAROS]: { id: 1672, start: "2026-12-01" },
  [CHAIN.INJECTIVE]: { id: 1776, start: "2026-12-01" },
  [CHAIN.SONEIUM]: { id: 1868, start: "2026-12-01" },
  [CHAIN.RONIN]: { id: 2020, start: "2026-12-01" },
  [CHAIN.ABSTRACT]: { id: 2741, start: "2026-12-01" },
  [CHAIN.MORPH]: { id: 2818, start: "2026-12-01" },
  [CHAIN.TEMPO]: { id: 4217, start: "2026-12-01" },
  [CHAIN.MEGAETH]: { id: 4326, start: "2026-12-01" },
  [CHAIN.ROBINHOOD]: { id: 4663, start: "2026-12-01" },
  [CHAIN.MANTLE]: { id: 5000, start: "2026-12-01" },
  [CHAIN.SOMNIA]: { id: 5031, start: "2026-12-01" },
  [CHAIN.ARC]: { id: 5042, start: "2026-12-01" },
  [CHAIN.KLAYTN]: { id: 8217, start: "2026-12-01" },
  [CHAIN.PLASMA]: { id: 9745, start: "2026-12-01" },
  [CHAIN.IMX]: { id: 13371, start: "2026-12-01" },
  [CHAIN.OG]: { id: 16661, start: "2026-12-01" },
  [CHAIN.APECHAIN]: { id: 33139, start: "2026-12-01" },
  [CHAIN.MODE]: { id: 34443, start: "2026-12-01" },
  [CHAIN.ARBITRUM_NOVA]: { id: 42170, start: "2026-12-01" },
  [CHAIN.CELO]: { id: 42220, start: "2026-12-01" },
  [CHAIN.ETHERLINK]: { id: 42793, start: "2026-12-01" },
  [CHAIN.HEMI]: { id: 43111, start: "2026-12-01" },
  [CHAIN.AVAX]: { id: 43114, start: "2026-12-01" },
  [CHAIN.INK]: { id: 57073, start: "2026-12-01" },
  [CHAIN.LINEA]: { id: 59144, start: "2026-12-01" },
  [CHAIN.BERACHAIN]: { id: 80094, start: "2026-12-01" },
  [CHAIN.PLUME]: { id: 98866, start: "2026-12-01" },
  [CHAIN.ELYSIUM]: { id: 99901, start: "2026-12-01" },
  [CHAIN.SCROLL]: { id: 534352, start: "2026-12-01" },
  [CHAIN.KATANA]: { id: 747474, start: "2026-12-01" },
};

type ByzanlinkDailyVolume = {
  data?: { volumes?: { timestamp: number; volumeUsd: number; complete: boolean }[] };
};

export async function fetchDailyVolumeFromByzanlinkAPI(options: FetchOptions): Promise<number> {
  const chainId = BYZANLINK_CHAINS[options.chain]?.id;
  if (!chainId) throw new Error(`Byzanlink does not support ${options.chain}`);
  const url = `https://markets.byzanlink.com/api/v1/volume/daily?chainId=${chainId}&timestamps=${options.startOfDay}`;
  const res: ByzanlinkDailyVolume = await httpGet(url);
  const day = res.data?.volumes?.[0];
  if (!day?.complete) throw new Error(`Byzanlink volume for ${options.chain} on ${options.dateString} is missing or not complete yet`);
  if (!Number.isFinite(day.volumeUsd)) throw new Error(`Byzanlink returned an invalid volume for ${options.chain} on ${options.dateString}`);
  return day.volumeUsd;
}
