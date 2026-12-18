import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { atlasRpc } from "../helpers/layerzero-atlas";
import { createFactoryExports } from "./registry";

// LayerZero ATLAS builders (builder codes), one listing per venue from https://explorer.atlas.layerzero.network/venues.
// A builder tags its users' orders with its Builder ID and charges its own builder fee on top of the ATLAS fee
// (up to 0.1% on perps, 1% on spot): https://docs.atlas.layerzero.network/fees/builders
// Every fill carries the Builder ID and builder fee of its order, and atlas.getFills without an account serves the
// venue's fills (https://docs.atlas.layerzero.network/api/trading#atlasgetfills). The venue name of a Builder ID is the
// one the explorer shows on a fill of that ID (explorer.atlas.layerzero.network/tx/<txId>).

const BUILDER_FEES = "Builder Fees";

type BuilderConfig = {
  name: string;
  builderId: string;
  start: string; // first day with fills carrying the Builder ID
  market?: "perp" | "spot"; // perp when omitted; spot and perps are separate listings
};

// Not listed yet, Builder IDs to be confirmed with the teams: Based, Defined, GRID, Laserbeam, LiquidEdge, MöB, Vision Makers.
const configs: Record<string, BuilderConfig> = {
  "globe-atlas": { name: "Globe", builderId: "0x5d1b7d39e6574fb22284a41301095f239add0880", start: "2026-11-30" }, // https://globemarkets.xyz
  "perptools-atlas": { name: "PERPTools", builderId: "0x19dc2f2bd122d13d03d47c773d09a55d7e68fc88", start: "2026-12-03" }, // https://perptools.ai
  // Builder ID issued to 0x09db8a3500c63c4792c171b6b15eb8635e3638f1, GTE's Hyperliquid builder address (gte-perps in factory/hyperliquid.ts)
  "gte-atlas": { name: "GTE", builderId: "0x7f7e1b4f0a60fa2ed6a2a29667a6051751d43cbf", start: "2026-12-09" }, // https://gte.xyz
  "gte-atlas-spot": { name: "GTE", builderId: "0x7f7e1b4f0a60fa2ed6a2a29667a6051751d43cbf", start: "2026-12-09", market: "spot" },
};

// Every listing reads the same venue-wide fills, so fetch each window once per run.
const fillsCache: Record<string, Promise<any[]>> = {};
const getFills = (from: number, to: number) => fillsCache[`${from}-${to}`] ??= (async () => {
  const markets = await atlasRpc("atlas.getSymbols");
  // Notional = size x price only holds for multiplier-1 markets quoted in USDT, which is every market (checked 2026-12-18).
  const odd = markets.filter((m: any) => m.multiplier !== "1" || m.quoteAsset !== "USDT").map((m: any) => m.symbol);
  if (odd.length) throw new Error(`ATLAS markets not priced as size x price in USDT: ${odd.join(", ")}`);

  const fills: any[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await atlasRpc("atlas.getFills", { from, to, limit: 500, cursor }, "account");
    // coveredThrough = how far the fill history is complete
    if (page.coveredThrough === null || page.coveredThrough < to) throw new Error(`ATLAS fills only complete through ${page.coveredThrough}`);
    fills.push(...page.rows);
    cursor = page.rows.length ? page.nextCursor : null;
  } while (cursor);
  return fills;
})();

// Perp market ids are sequential from 2^32 + 1, spot market ids are below 2^32 (ZRO/USDT is 1), see helpers/layerzero-atlas.ts
const isPerpMarket = (marketId: number) => marketId > 2 ** 32;

const exportBuilderAdapter = ({ name, builderId, start, market = "perp" }: BuilderConfig): SimpleAdapter => {
  const markets = market === "perp" ? "perpetual" : "spot";
  const fetch = async (options: FetchOptions) => {
    const fills = await getFills(options.startTimestamp * 1000, options.endTimestamp * 1000); // from inclusive, to exclusive
    const dailyVolume = options.createBalances();
    const dailyFees = options.createBalances();
    for (const fill of fills) {
      if (fill.builderId !== builderId || isPerpMarket(fill.marketId) !== (market === "perp")) continue;
      dailyVolume.addUSDValue(Number(fill.size) * Number(fill.price)); // USDT
      dailyFees.addUSDValue(Number(fill.builderFee), BUILDER_FEES);
    }
    return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
  };

  const fees = `Builder fees paid by users on LayerZero ATLAS ${markets} trades placed through ${name}; excludes the ATLAS trading fee and the builder rebate ATLAS pays out of it.`;
  const revenue = `Builder fees on LayerZero ATLAS ${markets} trades placed through ${name}, all kept by ${name}.`;
  return {
    version: 2,
    pullHourly: true,
    doublecounted: true, // the same trades are counted in LayerZero ATLAS
    fetch,
    chains: [CHAIN.LAYERZERO_ZERO],
    start,
    methodology: {
      Volume: `Notional volume of LayerZero ATLAS ${markets} fills from orders placed through ${name}, which carry its Builder ID.`,
      Fees: fees,
      UserFees: fees,
      Revenue: revenue,
      ProtocolRevenue: revenue,
    },
    breakdownMethodology: {
      Fees: { [BUILDER_FEES]: fees },
      UserFees: { [BUILDER_FEES]: fees },
      Revenue: { [BUILDER_FEES]: revenue },
      ProtocolRevenue: { [BUILDER_FEES]: revenue },
    },
  };
};

const protocols: Record<string, SimpleAdapter> = {};
for (const [slug, config] of Object.entries(configs)) protocols[slug] = exportBuilderAdapter(config);

export const { protocolList, getAdapter } = createFactoryExports(protocols);
