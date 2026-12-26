import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { createFactoryExports } from "./registry";
import { getEnv } from "../helpers/env";
import { httpGet } from "../utils/fetchURL";

// TEMPORARY backward compatibility: linear_perp / inverse_perp are the old segment names, remove after the API rename.
const PERP_SEGMENTS = ['usd_perp', 'coin_perp', 'linear_perp', 'inverse_perp'];
const LIVE_RUN_LAG = 12 * 60 * 60;
const MAX_SNAPSHOT_AGE = 24 * 60 * 60;

const asDate = (timestamp?: number) => timestamp ? new Date(timestamp * 1000).toISOString().slice(0, 10) : 'n/a';

async function get(slug: string, file: string, { allow404 = false } = {}) {
  const apiKey = getEnv('INTERNAL_API_KEY');
  if (!apiKey) throw new Error('INTERNAL_API_KEY must be set');
  return httpGet(`https://pro-api.llama.fi/${apiKey}/exchanges/v1/exchange/${slug}/${file}`).catch((e: any) => {
    const message = String(e?.message ?? 'request failed').split(apiKey).join('<key>');
    if (allow404 && (e?.axiosError === 'Not found' || message.includes('404'))) return null;
    throw new Error(`${slug}: ${file} - ${message}`);
  });
}

async function fromHistory(slug: string, startOfDay: number) {
  // The venue's summary carries its whole daily history
  const data = (await get(slug, 'summary.json', { allow404: true }))?.history;
  if (!data) return { day: null, coverage: 'no history file' };

  const { first_day, last_day, stale } = data.freshness ?? {};
  const coverage = `history covers ${asDate(first_day)}..${asDate(last_day)}${stale ? ' (stale)' : ''}`;

  const dayIndex = (data.days ?? []).indexOf(startOfDay);
  if (dayIndex === -1) return { day: null, coverage };

  const sumSegments = (metric: string) => {
    let total: number | null = null;
    for (const segment of PERP_SEGMENTS) {
      const value = data.series[data.key.indexOf(`${segment}_${metric}`)]?.[dayIndex];
      if (typeof value === 'number') total = (total ?? 0) + value;
    }
    return total;
  };

  const dailyNormalizedVolume = sumSegments('normalized_volume');
  if (dailyNormalizedVolume === null) {
    // A settled day with zero reported volume has no normalized_volume, so it is a real zero, not missing data.
    if (sumSegments('volume') === 0) return { day: { dailyNormalizedVolume: 0, dailyActiveLiquidity: 0 }, coverage };
    return { day: null, coverage };
  }
  return {
    day: { dailyNormalizedVolume, dailyActiveLiquidity: sumSegments('active_liquidity') ?? 0 },
    coverage,
  };
}

async function fromSnapshot(slug: string) {
  const data = await get(slug, 'markets.json');

  const now = Math.trunc(Date.now() / 1000);
  for (const metric of ['volume', 'depth']) {
    const observedAt = data?.freshness?.[metric];
    const age = now - new Date(observedAt).getTime() / 1000;
    if (!Number.isFinite(age) || age > MAX_SNAPSHOT_AGE)
      throw new Error(`${slug}: stale snapshot, ${metric} last observed ${observedAt}`);
  }

  const pairs = PERP_SEGMENTS.flatMap((segment) => data?.segments?.[segment]?.pairs ?? []);
  if (!pairs.length) throw new Error(`${slug}: no perp markets in snapshot`);

  let dailyNormalizedVolume = 0;
  let dailyActiveLiquidity = 0;
  for (const { nvol } of pairs) {
    if (nvol && typeof nvol.active_liquidity_measured !== 'number')
      throw new Error(`${slug}: snapshot pair nvol is missing active_liquidity_measured`);
    dailyNormalizedVolume += nvol?.normalized ?? 0;
    dailyActiveLiquidity += nvol?.active_liquidity_measured ?? 0;
  }
  return { dailyNormalizedVolume, dailyActiveLiquidity };
}

function fetchNormalizedVolume(slug: string, version: 1 | 2) {
  return async ({ startOfDay, endTimestamp, dateString }: FetchOptions) => {
    const { day, coverage } = await fromHistory(slug, startOfDay);
    if (day) return day;

    const isLiveRun = Math.trunc(Date.now() / 1000) - endTimestamp < LIVE_RUN_LAG;
    if (version !== 2 || !isLiveRun)
      throw new Error(`${slug}: no settled history for ${dateString}, ${coverage}`);

    return fromSnapshot(slug);
  };
}

function normalizedVolumeAdapter(slug: string, chain: string, start: string, version: 1 | 2 = 1): SimpleAdapter {
  return {
    version,
    pullHourly: false, // daily history keyed by day
    adapter: { [chain]: { fetch: fetchNormalizedVolume(slug, version), start } },
  };
}

const protocols = {
  'hyperliquid': normalizedVolumeAdapter('hyperliquid', CHAIN.HYPERLIQUID, '2026-01-20'),
  'edgex-v2': normalizedVolumeAdapter('edgex', CHAIN.EDGEX, '2026-01-20'),
  'lighter': normalizedVolumeAdapter('lighter', CHAIN.ZK_LIGHTER, '2026-01-20'),
  'aster': normalizedVolumeAdapter('aster', CHAIN.OFF_CHAIN, '2026-01-20'),
  'paradex': normalizedVolumeAdapter('paradex', CHAIN.PARADEX, '2026-01-20', 2),
  // SunPerp matches off-chain and only settles deposits/withdrawals on Tron (see dexs/sunperp)
  'sunx': normalizedVolumeAdapter('sunx', CHAIN.OFF_CHAIN, '2026-01-20'),
  'apex-omni': normalizedVolumeAdapter('apex-omni', CHAIN.ETHEREUM, '2026-01-20'),
  'grvt': normalizedVolumeAdapter('grvt', CHAIN.GRVT, '2026-01-20'),
  // Pacifica matches off-chain and only settles deposits/withdrawals on Solana,
  // so it is keyed as off_chain like its dexs/fees/open-interest adapters
  'pacifica': normalizedVolumeAdapter('pacifica', CHAIN.OFF_CHAIN, '2026-01-20', 2),
  'extended': normalizedVolumeAdapter('extended', CHAIN.STARKNET, '2026-01-20'),
  'nado': normalizedVolumeAdapter('nado', CHAIN.INK, '2026-01-20'),
  'standx': normalizedVolumeAdapter('standx', CHAIN.STANDX, '2026-01-20'),
  'evedex': normalizedVolumeAdapter('evedex', CHAIN.EVENTUM, '2026-03-30'),
  'antarctic': normalizedVolumeAdapter('antarctic', CHAIN.OFF_CHAIN, '2026-03-06'),
  'risex': normalizedVolumeAdapter('risex', CHAIN.RISE, '2026-05-25', 2),
  'dango': { ...normalizedVolumeAdapter('dango', CHAIN.DANGO, '2026-05-28', 2), deadFrom: '2026-07-29' },
  'sodex': normalizedVolumeAdapter('sodex', CHAIN.VALUECHAIN, '2026-05-31'),
  'variational-omni': normalizedVolumeAdapter('variational', CHAIN.ARBITRUM, '2026-05-07', 2),
  'n1-exchange': normalizedVolumeAdapter('n1-exchange', CHAIN.N1, '2026-07-22'), // ex 01 Exchange, source renamed from '01'; normalized volume starts 2026-07-22
  'ethereal-dex': { ...normalizedVolumeAdapter('ethereal', CHAIN.ETHEREAL, '2026-05-07', 2), deadFrom: '2026-08-25' },
  'phoenix-trade': normalizedVolumeAdapter('phoenix', CHAIN.SOLANA, '2025-11-18'),
  'arcus-perps': normalizedVolumeAdapter('arcus', CHAIN.ROBINHOOD, '2026-06-22'),
  'afx': { ...normalizedVolumeAdapter('afx', CHAIN.AFX, '2026-05-12'), deadFrom: '2026-08-11' },
  'dydx-v4': normalizedVolumeAdapter('dydx', 'dydx', '2025-01-20'),
  'katana-perps': normalizedVolumeAdapter('katana', CHAIN.KATANA, '2026-01-15', 2),
  'hibachi': normalizedVolumeAdapter('hibachi', CHAIN.ARBITRUM, '2026-07-22', 2),
  'injective': normalizedVolumeAdapter('injective', CHAIN.INJECTIVE, '2026-06-22'),
  'perpl': normalizedVolumeAdapter('perpl', CHAIN.MONAD, '2026-06-22', 2),
  'derive': normalizedVolumeAdapter('derive', CHAIN.LYRA, '2026-07-22'),
  'gum': normalizedVolumeAdapter('gum', CHAIN.JUPNET, '2026-07-01'),
  // keys and chains below match each venue's dexs adapter, start = first day of markets API history
  'ondo-perps': normalizedVolumeAdapter('ondo', CHAIN.OFF_CHAIN, '2026-07-22'),
  'qfex': normalizedVolumeAdapter('qfex', CHAIN.OFF_CHAIN, '2026-07-22'),
  'lighter-rh': normalizedVolumeAdapter('lighter-robinhood', CHAIN.ROBINHOOD, '2026-11-06'),
  'polymarket-perps': normalizedVolumeAdapter('polymarket-perps', CHAIN.OFF_CHAIN, '2026-09-16'),
  'txflow-perps': normalizedVolumeAdapter('txflow', CHAIN.TXFLOW, '2026-10-05'),
  'bulk-trade': normalizedVolumeAdapter('bulk', CHAIN.BULK, '2026-09-28'),
  'aevo': normalizedVolumeAdapter('aevo', CHAIN.ETHEREUM, '2026-10-22'),
  'reya-dex': normalizedVolumeAdapter('reya', CHAIN.REYA, '2026-11-18'),
  'orderly': normalizedVolumeAdapter('orderly', CHAIN.ORDERLY, '2026-10-15'),
  // history also has 2026-12-01, then nothing until 2026-12-10
  'popdex-perp': normalizedVolumeAdapter('popdex', CHAIN.MORPH_TACHYON, '2026-12-10'),
  // 'edgeX': normalizedVolumeAdapter('edgex', CHAIN.EDGEX, '2026-05-28'),
} as const;

export const { protocolList, getAdapter } = createFactoryExports(protocols);
