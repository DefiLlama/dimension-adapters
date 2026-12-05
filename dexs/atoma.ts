import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchLighterPartnerStats } from "../helpers/lighter";
import { httpGet } from "../utils/fetchURL";

// ATOMA (https://atoma.fi, https://x.com/atoma_fi): delta-neutral vaults and Quant Accounts, the trading bots a user
// runs on their own exchange accounts. Every trade counted here is an order placed by ATOMA's bots, for a vault or for
// a user account.
//
// Lighter and Lighter on Robinhood Chain: the orders carry ATOMA's integrator account (383032 on zkLighter, 1226 on
// Robinhood Chain), so the volume is read from Lighter's partnerStats, from the first day it attributes volume to the
// account. ATOMA's integrator fee is 0, so there are no fees to report.
//
// Every other venue, and zkLighter before 2026-08-01: ATOMA's own daily volume, GET {ATOMA_VOLUME_URL}?day=YYYY-MM-DD,
// the fills of the vault accounts and of the user accounts as each venue reports them, summed per venue and UTC day.
// It answers any past day and refuses a day that has not ended. The exchange accounts of the vaults:
// Hyperliquid 0x7500b1f032895dd8176d6b9beeafce8c5d7b44a0 and 0xb004c45a05c216e4bc8da47a721b5c1a8cf30d5f,
// Lighter 383032 and 737134, Lighter on Robinhood Chain 1226 and 1228.
const ATOMA_VOLUME_URL = "https://app.atoma.fi/api/defillama/v1/volume";

interface AtomaVolumeOfDay {
  day: string;
  venues: Record<string, string>;
}

interface ChainConfig {
  start: string;
  venue: string; // the venue key of ATOMA's API
  lighter?: { accountIndex: string; partnerStatsFrom: string };
  movedToAnotherChainOn?: string;
}

const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.ZK_LIGHTER]: { start: "2026-07-07", venue: "lighter", lighter: { accountIndex: "383032", partnerStatsFrom: "2026-08-01" } },
  [CHAIN.ROBINHOOD]: { start: "2026-08-12", venue: "lighter_rh", lighter: { accountIndex: "1226", partnerStatsFrom: "2026-08-12" } },
  // trade[XYZ] and Entropy, HIP-3 dexes of Hyperliquid
  [CHAIN.HYPERLIQUID]: { start: "2026-07-11", venue: "xyz" },
  // Extended moved from Starknet to Arc on 2026-10-22, as in dexs/extended
  [CHAIN.STARKNET]: { start: "2026-05-03", venue: "extended", movedToAnotherChainOn: "2026-10-22" },
  [CHAIN.ARC]: { start: "2026-10-22", venue: "extended" },
  // Nado is a perps exchange on Ink
  [CHAIN.INK]: { start: "2026-05-03", venue: "nado" },
  // QFEX, as in dexs/qfex
  [CHAIN.OFF_CHAIN]: { start: "2026-11-05", venue: "qfex" },
};

const prefetch = async (options: FetchOptions): Promise<AtomaVolumeOfDay> => {
  const response: AtomaVolumeOfDay = await httpGet(`${ATOMA_VOLUME_URL}?day=${options.dateString}`);
  if (response.day !== options.dateString)
    throw new Error(`ATOMA returned the volume of ${response.day}, expected ${options.dateString}`);
  const knownVenues = new Set(Object.values(chainConfig).map((config) => config.venue));
  const unknownVenues = Object.keys(response.venues).filter((venue) => !knownVenues.has(venue));
  if (unknownVenues.length) throw new Error(`ATOMA returned venues with no chain: ${unknownVenues.join(", ")}`);
  return response;
};

const fetch = async (options: FetchOptions) => {
  const { venue, lighter, movedToAnotherChainOn } = chainConfig[options.chain];

  if (lighter && options.dateString >= lighter.partnerStatsFrom) {
    const { dailyVolume } = await fetchLighterPartnerStats(options, lighter.accountIndex);
    return { dailyVolume };
  }
  if (movedToAnotherChainOn && options.dateString >= movedToAnotherChainOn) return { dailyVolume: 0 };

  const volumeOfDay: AtomaVolumeOfDay = options.preFetchedResults;
  // a venue ATOMA did not trade on that day is not in the answer
  return { dailyVolume: Number(volumeOfDay.venues[venue] ?? 0) };
};

const adapter: SimpleAdapter = {
  version: 1, // ATOMA's API serves daily totals
  prefetch,
  fetch,
  adapter: chainConfig,
  doublecounted: true, // the trades are already counted in the Lighter, Hyperliquid, Extended, Nado and QFEX listings
  methodology: {
    Volume:
      "Value of the perpetual futures trades that ATOMA's bots place for its vaults and for the exchange accounts of its users (Quant Accounts) on Lighter, Lighter on Robinhood Chain, trade[XYZ] and Entropy on Hyperliquid, Extended, Nado and QFEX. Lighter volume is the volume Lighter attributes to ATOMA's integrator account; the other venues are ATOMA's own fills, as the venue reports them for each account.",
  },
};

export default adapter;
