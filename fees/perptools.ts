import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getBuilderExports } from "../helpers/orderly";
import fetchURL from "../utils/fetchURL";

// PERPTools traded perps through its Orderly broker, then moved them to LayerZero ATLAS on 2026-12-14.
// Earlier ATLAS fills through its Builder ID were internal tests.
export const PERPTOOLS_API = "https://app.perptools.ai/api";
export const ATLAS_START = "2026-12-14";
const ORDERLY_START = "2025-11-25";

const ORDERLY_FEES = "Orderly Builder Fees";
const ATLAS_PERP_FEES = "ATLAS Perp Builder Fees";
const ATLAS_SPOT_FEES = "ATLAS Spot Builder Fees";

const orderly = getBuilderExports({ broker_id: "dextools", start: ORDERLY_START });

export function usd(value: any, field: string, dateString: string): number {
  const n = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(n) || n < 0)
    throw new Error(`PERPTools: invalid ${field} ${value} for ${dateString}`);
  return n;
}

// The PERPTools API sums the ATLAS fills that carry its Builder ID, from ATLAS's hourly fill export.
// It answers 503 for a day that is not fully imported yet, so the fetch throws instead of storing a partial day.
export async function fetchDay(market: "perps" | "spot", dateString: string) {
  const data = await fetchURL(`${PERPTOOLS_API}/v1/analytics/${market}/daily?date=${dateString}`);
  if (!data?.venues) throw new Error(`PERPTools API: no ${market} figures for ${dateString}`);
  return data.venues;
}

export async function fetchAtlasSpot({ dateString }: FetchOptions) {
  const { atlas } = await fetchDay("spot", dateString);
  return {
    takerVolume: usd(atlas?.taker_volume_usd, "spot taker_volume_usd", dateString),
    fees: usd(atlas?.app_fee_usd, "spot app_fee_usd", dateString),
  };
}

async function fetchAtlasPerp({ dateString }: FetchOptions) {
  const { atlas } = await fetchDay("perps", dateString);
  return {
    takerVolume: usd(atlas?.taker_volume_usd, "perp taker_volume_usd", dateString),
    liquidations: usd(atlas?.liquidation_volume_usd, "perp liquidation_volume_usd", dateString),
    fees: usd(atlas?.app_fee_usd, "perp app_fee_usd", dateString),
  };
}

async function fetchOrderly(options: FetchOptions) {
  const res: any = await (orderly.fetch as any)(options);
  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(usd(res.dailyFees, "orderly builderFee", options.dateString), ORDERLY_FEES);
  return {
    dailyVolume: res.dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
}

async function fetchAtlas(options: FetchOptions) {
  const [perp, spot] = await Promise.all([fetchAtlasPerp(options), fetchAtlasSpot(options)]);
  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(perp.fees, ATLAS_PERP_FEES);
  dailyFees.addUSDValue(spot.fees, ATLAS_SPOT_FEES);
  return {
    // Taker volume only. The API does not split liquidation fills by side, so all of them are taken off:
    // the figure can only come out lower, never higher.
    dailyVolume: Math.max(perp.takerVolume - perp.liquidations, 0),
    dailyFees,
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
}

const breakdown = {
  [ORDERLY_FEES]: "Builder fees PERPTools charges on perp trades placed through its Orderly broker.",
  [ATLAS_PERP_FEES]: "Builder Fee PERPTools charges on perp fills carrying its Builder ID on LayerZero ATLAS.",
  [ATLAS_SPOT_FEES]: "Builder Fee PERPTools charges on spot fills carrying its Builder ID on LayerZero ATLAS.",
};

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.ORDERLY]: { fetch: fetchOrderly, start: ORDERLY_START },
    [CHAIN.LAYERZERO_ZERO]: { fetch: fetchAtlas, start: ATLAS_START },
  },
  doublecounted: true,
  methodology: {
    Volume: "Perp volume of trades placed through PERPTools: maker and taker volume under its Orderly broker id, and taker volume of fills carrying its Builder ID on LayerZero ATLAS, liquidations excluded.",
    Fees: "Builder fees PERPTools charges on top of the venue's fees: the Orderly builder fee, and the ATLAS Builder Fee on perp and spot fills.",
    Revenue: "All builder fees.",
    ProtocolRevenue: "All builder fees go to the protocol.",
  },
  breakdownMethodology: {
    Fees: breakdown,
    Revenue: breakdown,
    ProtocolRevenue: breakdown,
  },
};

export default adapter;
