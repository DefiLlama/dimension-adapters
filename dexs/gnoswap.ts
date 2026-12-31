import { FetchOptions, FetchResult, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// row dated D+1 00:00 holds day D's swap volume in USD
const VOLUME_API = 'https://api.gnoswap.io/v1/dashboard/volume';
const API_TIMEOUT_MS = 30_000;
const DAY_SEC = 86400;

async function fetch(options: FetchOptions): Promise<FetchResult> {
  const res = await httpGet(VOLUME_API, { timeout: API_TIMEOUT_MS });
  const rows = res.data.volume.all;
  if (!Array.isArray(rows)) throw new Error('gnoswap: malformed volume response');

  const snapshotDay = new Date((options.startOfDay + DAY_SEC) * 1000).toISOString().slice(0, 10);
  const matches = rows.filter((row: any) => row.date.startsWith(`${snapshotDay}T00:00:`));
  if (matches.length !== 1) throw new Error(`gnoswap: expected one volume row for ${options.dateString}, found ${matches.length}`);
  const volumeUsd = Number(matches[0].volumeUsd);
  if (!Number.isFinite(volumeUsd) || volumeUsd < 0) throw new Error(`gnoswap: bad volumeUsd ${matches[0].volumeUsd} for ${options.dateString}`);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(volumeUsd);
  return { dailyVolume };
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.GNOLAND],
  start: '2026-09-16',
  methodology: {
    Volume: "Swap volume on GnoSwap pools on Gno.land, in USD as reported by GnoSwap's stats API for each UTC day.",
  },
};

export default adapter;
