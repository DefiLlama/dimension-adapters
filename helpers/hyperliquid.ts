// Changes to this helper's revenue logic require further approval before merging:
// Trueo markets depend on the Hyperliquid revenue it feeds (Perps, Spot, Outcomes, HLP) and on
// the tradeXYZ HIP-3 deployer revenue (exportHIP3DeployerAdapter).

import { Balances } from "@defillama/sdk";
import axios from "axios";
import { decompressFrame } from "lz4-napi";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { httpGet, httpPost } from "../utils/fetchURL";
import { formatAddress, sleep } from "../utils/utils";
import { CHAIN } from "./chains";
import { getEnv } from "./env";
import { findClosest } from "./utils/findClosest";

export type HyperliquidMarket = "all" | "hip3" | "hip4";

/**
 * Fetches builder code revenue directly from HyperLiquid's LZ4 compressed CSV files
 *
 * NOTE: This function requires the 'lz4-napi' dependency to be installed.
 * Run: npm install lz4-napi@^2.9.0
 *
 * This uses the fastest LZ4 library for Node.js, powered by Rust and napi-rs.
 *
 * @param options - FetchOptions containing startOfDay timestamp and other utilities
 * @param builder_address - The builder address to fetch data for
 * @param hip3DeployerId - Optional HIP-3 namespace filter; includes only `${hip3DeployerId}:*` coins and requires `market: "hip3"`
 * @returns Promise with dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue
 */
// hl indexer only supports data from this date
export const LLAMA_HL_INDEXER_FROM_TIME = 1754006400; // 2025-08-01
export const LLAMA_HL_INDEXER_SNAPSHOTS_FROM_TIME = '2026-04-15';
export const LLAMA_HL_INDEXER_META_SNAPSHOTS_FROM_TIME = 1779753600; // from this date, indexer start to store snapshots of meta assets
// Fallback only. New HIP-3 dexes are permissionless, so a hardcoded list goes stale silently:
// every dex missing from it is dropped from Hyperliquid's total open interest with no error.
export const HYPERLIQUID_HIP3_DEXS = ['xyz', 'vntl', 'flx', 'km', 'hyna', 'cash', 'mkts', 'abcd', 'para', 'io'];

// The live set of HIP-3 dexes, from the chain itself. Deployers come and go, so this is queried
// rather than listed. Dexes that did not yet exist on the day being fetched simply have no
// snapshot and are skipped by the caller.
export async function getHyperliquidHip3Dexs(): Promise<string[]> {
  try {
    const response = await httpPost("https://api.hyperliquid.xyz/info", { type: "perpDexs" });
    if (!Array.isArray(response)) throw new Error("perpDexs did not return an array");
    const dexs: string[] = [];
    for (const item of response as unknown[]) {
      // The first entry is null: it is the main perp dex, not a HIP-3 deployment.
      if (item === null || item === undefined) continue;
      const name = (item as { name?: unknown }).name;
      // Dropping just the bad entry would reintroduce the very bug this fixes: a dex missing from
      // the list with nothing to say so. One malformed entry discards the whole listing.
      if (typeof name !== "string" || !name.length) throw new Error("perpDexs entry has no usable name");
      dexs.push(name);
    }
    if (!dexs.length) throw new Error("perpDexs returned no dex names");
    return dexs;
  } catch (e) {
    // Deliberately not rethrown. This helper feeds Hyperliquid's total open interest, and
    // Hyperliquid's own perps are the overwhelming majority of it; failing the whole day over an
    // auxiliary listing call would lose far more than the stale list does. The fallback is the
    // previous behaviour exactly, and the failure is logged rather than hidden.
    console.error("hyperliquid: perpDexs listing failed, using the static HIP-3 dex list", e);
    return HYPERLIQUID_HIP3_DEXS;
  }
}

export const fetchBuilderCodeRevenue = async ({
  options,
  builder_address,
  market = "all",
  hip3DeployerId,
}: {
  options: FetchOptions;
  builder_address: string;
  market?: HyperliquidMarket;
  hip3DeployerId?: string;
}) => {
  const startTimestamp = options.startOfDay;
  const dailyFees = options.createBalances();
  const dailyVolume = options.createBalances();
  const isHIP3Market = market === "hip3";
  const isHIP4Market = market === "hip4";

  if (hip3DeployerId && !isHIP3Market) {
    throw new Error("hip3DeployerId requires market='hip3'");
  }

  // try with llama hl indexer
  const endpoint = getEnv("LLAMA_HL_INDEXER");
  if (market === "all" && startTimestamp >= LLAMA_HL_INDEXER_FROM_TIME && endpoint) {
    const dateString = new Date(startTimestamp * 1000)
      .toISOString()
      .split("T")[0]
      .replace("-", "")
      .replace("-", "");
    const response = await httpGet(
      `${endpoint}/v1/data/hourly?date=${dateString}&builder=${formatAddress(builder_address)}`,
    );
    for (const item of response.data) {
      for (const [coin, fees] of Object.entries(item.feeByTokens)) {
        if (CoinGeckoMaps[coin]) {
          dailyFees.addCGToken(CoinGeckoMaps[coin], Number(fees || 0));
        }
      }
      dailyVolume.addCGToken("usd-coin", item.volumeUsd);
    }

    return {
      dailyVolume,
      dailyFees,
      dailyRevenue: dailyFees,
      dailyProtocolRevenue: dailyFees,
    };
  }

  // UTC day, local getters shift it by a day on hosts west of UTC
  const dateStr = new Date(startTimestamp * 1000).toISOString().split("T")[0].replace(/-/g, "");

  const url = `https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/${builder_address}/${dateStr}.csv.lz4`;

  let response;
  try {
    response = await axios({
      method: "GET",
      url: url,
      responseType: "arraybuffer",
      timeout: 30000, // 30 second timeout
    });
  } catch (error: any) {
    if (error.response?.status === 403) {
      throw new Error(
        `Builder fee data is not available for ${dateStr}. Data may not exist for this date or may still be processing.`,
      );
    }
    throw new Error(`Failed to download builder fee data: ${error.message}`);
  }

  const decompressedBuffer: Buffer = await decompressFrame(Buffer.from(response.data));
  const csvContent = decompressedBuffer.toString("utf8");

  const lines = csvContent
    .split("\n")
    .filter((line) => line.trim().length > 0);
  const headers = lines[0].split(",").map((h: string) => h.trim());
  const builderFeeIndex = headers.findIndex((h: string) => h === "builder_fee");
  const coinIndex = headers.findIndex((h: string) => h === "coin");
  const pxIndex = headers.findIndex((h: string) => h === "px");
  const szIndex = headers.findIndex((h: string) => h === "sz");
  if ((isHIP3Market || isHIP4Market) && coinIndex === -1) throw new Error(`missing coin column for ${market} builder fills`);

  let totalBuilderFees = 0;
  let totalVolume = 0;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line) {
      const values = line.split(",");

      if (values.length >= Math.max(builderFeeIndex, pxIndex, szIndex) + 1) {
        const coin = values[coinIndex]?.trim();

        // Source: asset ID docs; HIP-3 perps use {dex}:{coin}, HIP-4 outcomes use #<encoding>.
        if (isHIP3Market && !coin?.includes(":")) {
          continue;
        }
        if (hip3DeployerId && !coin?.startsWith(`${hip3DeployerId}:`)) {
          continue;
        }
        if (isHIP4Market && !/^#\d+$/.test(coin)) {
          continue;
        }

        const builderFee = parseFloat(values[builderFeeIndex]) || 0;
        const px = parseFloat(values[pxIndex]) || 0;
        const sz = parseFloat(values[szIndex]) || 0;

        totalBuilderFees += builderFee;
        totalVolume += px * sz;
      }
    }
  }

  dailyFees.addCGToken("usd-coin", totalBuilderFees);
  dailyVolume.addCGToken("usd-coin", totalVolume);

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

// confirm from hyperliquid team
// before 30 Aug, 97% of fees go to Assistance Fund for burning tokens, remaining 3% go to HLP Vault
// after 30 Aug, 99% of fees go to Assistance Fund for burning tokens, remaining 1% go to HLP Vault
export function getRevenueRatioShares(timestamp: number): {
  holdersShare: number;
  hlpShare: number;
} {
  if (timestamp > 1756512000) {
    return {
      holdersShare: 0.99,
      hlpShare: 0.01,
    };
  } else {
    return {
      holdersShare: 0.97,
      hlpShare: 0.03,
    };
  }
}

// need a better way to do on this coin mapping
export const CoinGeckoMaps: Record<string, string> = {
  USDC: "usd-coin",
  HYPE: "hyperliquid",
  USDT0: "usdt0",
  XAUT0: "tether-gold-tokens",
  USDE: "ethena-usde",
  UBTC: "unit-bitcoin",
  UETH: "unit-ethereum",
  USOL: "unit-solana",
  UPUMP: "unit-pump",
  UBONK: "bonk",
  UFART: "unit-fartcoin",
  UUUSPX: "spx6900",
  UXPL: "plasma",
  UENA: "ethena",
  UWLD: "worldcoin-wld",
  UDOGE: "dogecoin",
  UDZ: "doublezero",
  USPYX: "sp500-xstock",
  UMOG: "mog-coin",
  UMON: "monad",
  UMEGA: "megaeth",
  UZEC: "unit-zcash",
  UVIRT: "virtual-protocol",
  UAVAX: "unit-avalanche",
  UANSEM: "the-black-bull",
  AURA: "aura-on-sol", // Unit AURA, bridged from Solana
  USDH: "usdh-2",
  USDA: "angle-usd",
};

// Spot fees Hyperliquid doesn't keep: fees in tokens deployed by Unit go to Unit, and a HIP-1 deployer takes
// deployerTradingFeeShare of the fees paid in its token. Today's share applies to every day: a deployer can only lower it
export async function getSpotFeeTokenOwners() {
  const response = await httpPost("https://api-ui.hyperliquid.xyz/info", { type: "spotMeta" });
  const coinsDeployedByUnit: Record<string, string> = {};
  const deployerFeeShares: Record<string, number> = {};
  for (const { name, fullName, deployerTradingFeeShare } of response.tokens) {
    if (String(fullName).startsWith("Unit ")) coinsDeployedByUnit[name] = CoinGeckoMaps[name];
    else if (CoinGeckoMaps[name] && Number(deployerTradingFeeShare) > 0) deployerFeeShares[name] = Number(deployerTradingFeeShare);
  }
  return { coinsDeployedByUnit, deployerFeeShares };
}

interface Hip3DeployerMetrics {
  dailyPerpVolume: Balances;
  dailyPerpFee: Balances;
  dailyDeployerFee: Balances;
  currentPerpOpenInterest?: number;
}

interface QueryIndexerResult {
  dailyPerpVolume: Balances;
  dailySpotVolume: Balances;
  dailyLiquidationVolume: Balances;
  dailyUnitVolume: Balances;

  // perp fees = hyperliquid revenue + builders revenue + HIP-3 deployers revenue
  dailyPerpRevenue: Balances;
  dailyBuildersRevenue: Balances;
  dailyHip3DeployersRevenue: Balances;
  dailyHyperliquidRevenue: Balances;
  dailyPerpMakerRebates: Balances;

  // spot fees = sport revenue + unit revenue
  dailySpotRevenue: Balances;
  dailyUnitRevenue: Balances;
  
  // priority fees
  dailyPriorityFeesUsd: Balances;

  // NOTE: deprecated this field
  currentPerpOpenInterest?: number;

  hip3Deployers: Record<string, Hip3DeployerMetrics>;
}

const indexerResponses: Record<string, any> = {}
async function _requestIndexer(endpoint: string, dateString: string): Promise<any> {
  if (indexerResponses[dateString]) {
    return indexerResponses[dateString];
  }
  indexerResponses[dateString] = await httpGet(`${endpoint}/v1/data/hourly?date=${dateString}`);
  
  return indexerResponses[dateString];
}

export async function queryHyperliquidIndexer(
  options: FetchOptions,
): Promise<QueryIndexerResult> {
  if (options.startOfDay < LLAMA_HL_INDEXER_FROM_TIME) {
    throw Error("request data too old, unsupported by LLAMA_HL_INDEXER");
  }

  const endpoint = getEnv("LLAMA_HL_INDEXER");
  if (!endpoint) {
    throw Error("missing LLAMA_HL_INDEXER env");
  }

  // 20250925
  const dateString = new Date(options.startOfDay * 1000)
    .toISOString()
    .split("T")[0]
    .replace("-", "")
    .replace("-", "");
  const response = await _requestIndexer(endpoint, dateString);

  const { coinsDeployedByUnit } = await getSpotFeeTokenOwners();

  const dailyPerpVolume = options.createBalances();
  const dailySpotVolume = options.createBalances();
  const dailyLiquidationVolume = options.createBalances();
  const dailyUnitVolume = options.createBalances();
  const dailyPerpRevenue = options.createBalances();
  const dailySpotRevenue = options.createBalances();
  const dailyBuildersRevenue = options.createBalances();
  const dailyHip3DeployersRevenue = options.createBalances();
  const dailyPerpMakerRebates = options.createBalances();
  const dailyUnitRevenue = options.createBalances();
  const dailyPriorityFeesUsd = options.createBalances();
  const hip3Deployers: Record<string, Hip3DeployerMetrics> = {};

  let currentPerpOpenInterest: number | undefined = undefined;

  const houyItems = response.data.sort(function (a: any, b: any) {
    return a.timestamp > b.timestamp ? 1 : -1;
  });

  for (const item of houyItems) {
    dailyPerpVolume.addCGToken("usd-coin", item.perpsVolumeUsd);
    dailySpotVolume.addCGToken("usd-coin", item.spotVolumeUsd);
    dailyPriorityFeesUsd.addCGToken("usd-coin", item.priorityFeeUsd ? item.priorityFeeUsd : 0);
    dailyLiquidationVolume.addCGToken("usd-coin", item.liquidationVolumeUsd ? item.liquidationVolumeUsd : 0);

    // add fees from perps trading
    for (const [coin, fees] of Object.entries(item.perpsFeeByTokens)) {
      if (CoinGeckoMaps[coin]) {
        dailyPerpRevenue.addCGToken(CoinGeckoMaps[coin], Number(fees || 0));
      }
    }

    // add builder fees
    for (const builder of Object.values(item.builders)) {
      for (const [coin, fees] of Object.entries((builder as any).feeByTokens)) {
        if (CoinGeckoMaps[coin]) {
          dailyBuildersRevenue.addCGToken(CoinGeckoMaps[coin], Number(fees || 0));
        }
      }
    }

    // add fees from spot trading
    for (const [coin, fees] of Object.entries(item.spotFeeByTokens)) {
      // add unit evneue
      if (coinsDeployedByUnit[coin]) {
        dailyUnitRevenue.addCGToken(coinsDeployedByUnit[coin], fees);
      } else if (CoinGeckoMaps[coin]) {
        dailySpotRevenue.addCGToken(CoinGeckoMaps[coin], fees);
      }
    }

    // add volume from spot trading
    for (const [coin, fees] of Object.entries(item.spotVolumeByTokens || {})) {
      // add unit volume
      if (coinsDeployedByUnit[coin]) {
        dailyUnitVolume.addCGToken(coinsDeployedByUnit[coin], fees);
      }
    }
    
    for (const [coin, amount] of Object.entries(item.makerRebateByTokens)) {
      if (CoinGeckoMaps[coin]) dailyPerpMakerRebates.addCGToken(CoinGeckoMaps[coin], amount);
    }

    currentPerpOpenInterest = item.perpsOpenInterestUsd
      ? Number(item.perpsOpenInterestUsd)
      : undefined;

    // add HIP3 deployers data
    if (item.hip3Deployers) {
      for (const [deployer, metrics] of Object.entries(item.hip3Deployers)) {
        if (!hip3Deployers[deployer]) {
          hip3Deployers[deployer] = {
            dailyPerpVolume: options.createBalances(),
            dailyPerpFee: options.createBalances(),
            dailyDeployerFee: options.createBalances(),
          };
        }

        if ((metrics as any).perpsVolumeUsdSiteA) {
          hip3Deployers[deployer].dailyPerpVolume.addCGToken(
            "usd-coin",
            Number((metrics as any).perpsVolumeUsdSiteA),
          );
        } else {
          hip3Deployers[deployer].dailyPerpVolume.addCGToken(
            "usd-coin",
            Number((metrics as any).perpsVolumeUsd) / 2,
          );
        }
        
        hip3Deployers[deployer].dailyDeployerFee.addCGToken('usd-coin', (metrics as any).deployerFeeUsd || 0);
        dailyHip3DeployersRevenue.addCGToken('usd-coin', (metrics as any).deployerFeeUsd || 0);

        for (const [coin, amount] of Object.entries(
          (metrics as any).perpsFeeTokens,
        )) {
          if (CoinGeckoMaps[coin]) {
            hip3Deployers[deployer].dailyPerpFee.addCGToken(
              CoinGeckoMaps[coin],
              amount,
            );
          }
        }

        if ((metrics as any).perpsOpenInterestUsd) {
          hip3Deployers[deployer].currentPerpOpenInterest = Number(
            (metrics as any).perpsOpenInterestUsd,
          );
        }
      }
    }
  }

  const dailyHyperliquidRevenue = options.createBalances();
  const dailyPerpRevenueUSD = await dailyPerpRevenue.getUSDValue();
  const dailyBuildersRevenueUSD = await dailyBuildersRevenue.getUSDValue();
  const dailyHip3DeployersRevenueUSD = await dailyHip3DeployersRevenue.getUSDValue();
  const dailyPerpMakerRebatesUSD = await dailyPerpMakerRebates.getUSDValue();
  dailyHyperliquidRevenue.addCGToken('usd-coin', dailyPerpRevenueUSD - dailyBuildersRevenueUSD - dailyHip3DeployersRevenueUSD - dailyPerpMakerRebatesUSD)

  return {
    dailyPerpVolume,
    dailySpotVolume,
    dailyLiquidationVolume,
    dailyUnitVolume,
    dailyPerpRevenue,
    dailySpotRevenue,
    dailyBuildersRevenue,
    dailyHip3DeployersRevenue,
    dailyHyperliquidRevenue,
    dailyPerpMakerRebates,
    dailyUnitRevenue,
    dailyPriorityFeesUsd,
    currentPerpOpenInterest,
    hip3Deployers,
  };
}

interface QueryHyperliquidIndexerOpenInterestResult {
  totalOpenInterest: number; // include default perps + all HIP-3 perps
  defaultPerpsOpenInterest: number; // idefault perps only
  hip3Deployers: Record<string, number>; // HIP-3 perps breakdown
}

export async function queryHyperliquidIndexerOpenInterest(options: FetchOptions): Promise<QueryHyperliquidIndexerOpenInterestResult> {
  const result: QueryHyperliquidIndexerOpenInterestResult = {
    totalOpenInterest: 0,
    defaultPerpsOpenInterest: 0,
    hip3Deployers: {},
  }

  // Hyperliquid's openInterest counts both sides of each contract (measured at exactly 2x CMC's
  // one-sided figure), so halve it here to match the one-sided convention used across perp OI.
  const oneSided = (item: any) => (Number(item.openInterest) * Number(item.markPx)) / 2;

  // default perps
  const metaAndAssetCtxs = await getMetaAndAssetCtxs(options);
  if (metaAndAssetCtxs) {
    for (const item of metaAndAssetCtxs[1]) {
      result.totalOpenInterest += oneSided(item);
      result.defaultPerpsOpenInterest += oneSided(item);
    }
  }

  // HIP-3 markets
  for (const dex of await getHyperliquidHip3Dexs()) {
    const metaAndAssetCtxsDex = await getMetaAndAssetCtxs(options, dex);
    if (metaAndAssetCtxsDex) {
      result.hip3Deployers[dex] = 0;
      for (const item of metaAndAssetCtxsDex[1]) {
        result.totalOpenInterest += oneSided(item);
        result.hip3Deployers[dex] += oneSided(item);
      }
    }
  }
  
  return result;
}

async function getMetaAndAssetCtxs(options: FetchOptions, dexId?: string): Promise<any> {
  try {
    const endpoint = getEnv("LLAMA_HL_INDEXER");
    const extraKey = dexId ? `-${dexId}` : '';
    const urlFull = `${endpoint}/v1/data/snapshot/metaAndAssetCtxs${extraKey}/${options.startOfDay}`;
    const res = await httpGet(urlFull);
    if (res.data) return res.data;
    else throw Error(`can not get data from hl indexer, url: ${urlFull}`);
  } catch (e: any) {
    const TWO_DAYS = 48 * 3600;
    const current = Math.floor(new Date().getTime() / 1000);
    if (options.startOfDay >= current - TWO_DAYS) {
      const data = await httpPost("https://api.hyperliquid.xyz/info", {
        type: "metaAndAssetCtxs",
        dex: dexId ? dexId : undefined,
      });
      return data;
    }
  }

  return null;
}

interface QueryHypurrscanApiResult {
  dailyPerpFees: Balances;
  dailySpotFees: Balances;
}

const HYPURRSCAN_API = "https://api.hypurrscan.io/fees";
export async function queryHypurrscanApi(
  options: FetchOptions,
): Promise<QueryHypurrscanApiResult> {
  const result: QueryHypurrscanApiResult = {
    dailyPerpFees: options.createBalances(),
    dailySpotFees: options.createBalances(),
  };

  const feesItems = (await httpGet(HYPURRSCAN_API)).map((item: any) => {
    return {
      ...item,
      time: Number(item.time) * 1000,
    };
  });

  const startCumFees: any = findClosest(
    options.startTimestamp,
    feesItems,
    3600,
  );
  const endCumFees: any = findClosest(options.endTimestamp, feesItems, 3600);

  const totalFees =
    (Number(endCumFees.total_fees) - Number(startCumFees.total_fees)) / 1e6;
  const spotFees =
    (Number(endCumFees.total_spot_fees) -
      Number(startCumFees.total_spot_fees)) /
    1e6;

  result.dailyPerpFees.addUSDValue(totalFees - spotFees);
  result.dailySpotFees.addUSDValue(spotFees);

  return result;
}

const HYPURRSCAN_SPOT_AUCTIONS_API =
  "https://api.hypurrscan.io/pastAuctions";

export async function queryHypurrscanSpotAuctionBurns(
  options: FetchOptions,
): Promise<Balances> {
  const dailyBurns = options.createBalances();
  const response = await httpGet(HYPURRSCAN_SPOT_AUCTIONS_API);
  const startTimeMs = options.startTimestamp * 1000;
  const endTimeMs = options.endTimestamp * 1000;

  // Negative deployGas is HYPE burned; positive is pre-HYPE-era proceeds collected in USDC-> Assistance Fund.
  let hypeBurned = 0;
  let usdcCollected = 0;
  for (const item of response) {
    if (item.time >= startTimeMs && item.time < endTimeMs) {
      const deployGas = Number(item.deployGas);
      if (deployGas < 0) hypeBurned += Math.abs(deployGas);
      else usdcCollected += deployGas;
    }
  }

  if (hypeBurned) dailyBurns.addCGToken("hyperliquid", hypeBurned);
  if (usdcCollected) dailyBurns.addCGToken("usd-coin", usdcCollected);

  return dailyBurns;
}

/** Spot fees denominated in `token`, for the day, straight off the indexer.
 *
 * Hyperliquid charges a spot fee in whichever token the filler receives, and a HIP-1 deployer's
 * `deployerTradingFeeShare` applies only to the fees paid in the token it deployed. So for a token
 * that trades solely on its deployer's own pairs, the fees denominated in it are exactly the
 * deployer's take, and the other side of every trade is Hyperliquid's.
 *
 * Returned raw rather than as Balances, and deliberately not routed through CoinGeckoMaps: a token
 * added there is credited to Hyperliquid's own spot revenue, which is the opposite of what a
 * deployer fee is.
 */
export async function fetchHyperliquidSpotFeesByToken({
  options,
  token,
}: {
  options: FetchOptions;
  token: string;
}): Promise<number> {
  if (options.startOfDay < LLAMA_HL_INDEXER_FROM_TIME) {
    throw Error("request data too old, unsupported by LLAMA_HL_INDEXER");
  }
  const endpoint = getEnv("LLAMA_HL_INDEXER");
  if (!endpoint) throw Error("missing LLAMA_HL_INDEXER env");

  const dateString = new Date(options.startOfDay * 1000).toISOString().split("T")[0].replace(/-/g, "");
  const response = await _requestIndexer(endpoint, dateString);

  let total = 0;
  for (const item of response.data) {
    const fees = item.spotFeeByTokens?.[token];
    if (fees !== undefined) total += Number(fees) || 0;
  }
  return total;
}

export const fetchHIP3DeployerData = async ({
  options,
  hip3DeployerId,
}: {
  options: FetchOptions;
  hip3DeployerId: string;
}): Promise<Hip3DeployerMetrics> => {
  const result = await queryHyperliquidIndexer(options);
  if (result.hip3Deployers[hip3DeployerId]) {
    if (!result.hip3Deployers[hip3DeployerId].currentPerpOpenInterest) {
      await sleep(1);
      result.hip3Deployers[hip3DeployerId].currentPerpOpenInterest = 0;
      const response = await httpPost("https://api.hyperliquid.xyz/info", {
        type: "metaAndAssetCtxs",
        dex: hip3DeployerId,
      });
      for (const item of response[1]) {
        const oi = parseFloat(item.openInterest || "0");
        const markPrice = parseFloat(item.markPx || "0");
        result.hip3Deployers[hip3DeployerId].currentPerpOpenInterest +=
          oi * markPrice;
      }
    }

    return result.hip3Deployers[hip3DeployerId];
  }

  return {
    dailyPerpVolume: options.createBalances(),
    dailyPerpFee: options.createBalances(),
    dailyDeployerFee: options.createBalances(),
    currentPerpOpenInterest: 0,
  };
};

export const exportHIP3DeployerAdapter = (
  dexId: string,
  props: { type: "dexs" | "oi"; start?: string; deadFrom?: string; methodology?: any },
) => {
  const adapter: SimpleAdapter = {
    version: 1,
    doublecounted: true, // all metrics are double-counted to hyperliquid
    adapter: {
      [CHAIN.HYPERLIQUID]: {
        fetch: async function (options: FetchOptions) {
          const result = await fetchHIP3DeployerData({
            options,
            hip3DeployerId: dexId,
          });

          if (props.type === "dexs") {
            const dailyFees = options.createBalances();
            const dailyRevenue = options.createBalances();
            const dailySupplySideRevenue = options.createBalances();
            
            dailyFees.add(result.dailyPerpFee, 'Perps Trading Fees');
            
            // after 2026-03-21, count deployerFee field from node_fills
            if (options.startOfDay >= 1774051200) {
              const hyperliquidFees = result.dailyPerpFee.clone(0.5);
              const discountFees = result.dailyPerpFee.clone(0.5);
              discountFees.subtract(result.dailyDeployerFee);
              dailySupplySideRevenue.add(hyperliquidFees, 'Perps Fees To Hyperliquid');
              dailySupplySideRevenue.add(discountFees, 'Referral & Trading Discounts');
              dailyRevenue.add(result.dailyDeployerFee, 'Perps Fees To Deployer');
            } else {
              dailyRevenue.add(result.dailyPerpFee.clone(0.5), 'Perps Fees To Deployer');
              dailySupplySideRevenue.add(result.dailyPerpFee.clone(0.5), 'Perps Fees To Hyperliquid');
            }
            
            return {
              dailyVolume: result.dailyPerpVolume,
              dailyFees,
              dailySupplySideRevenue,
              dailyRevenue,
              dailyProtocolRevenue: dailyRevenue,
            };
          } else {
            return {
              openInterestAtEnd: result.currentPerpOpenInterest,
            };
          }
        },
        start: props.type === "dexs" ? props.start : undefined,
        runAtCurrTime: props.type === "oi",
      },
    },
    methodology: props.methodology,
    breakdownMethodology: {
      Fees: {
        'Perps Trading Fees': 'All fees collected from perps trading via frontend and markets deployed by protocol',
      },
      Revenue: {
        'Perps Fees To Deployer': `Fees collected by deployer after hyperliquid cut, referral, discounts.`,
      },
      SupplySideRevenue: {
        'Perps Fees To Hyperliquid': 'Perps fees paid to hyperliquid.',
        'Referral & Trading Discounts': 'Perps fees shared to referrals and trading discounts.',
      }
    }
  };

  if (props.deadFrom) adapter.deadFrom = props.deadFrom;

  return adapter;
};

/**
 * A builder address, optionally with the period it carried the code for.
 * A plain string means "always", which is every existing builder.
 *
 * A builder that moved its code from one wallet to another has one address
 * per period, and HL publishes a builder_fills file only for the address that
 * was active: asking for the other one answers 403, the same status as a file
 * that is not written yet. The periods are the configuration's to know, so an
 * address is simply not queried outside its own. Both bounds are inclusive
 * and written as YYYY-MM-DD, like `start`.
 */
export type BuilderAddressConfig =
  | string
  | { address: string; start?: string; end?: string };

const builderAddressActiveOn = (
  entry: BuilderAddressConfig,
  dayStr: string,
): string | undefined => {
  if (typeof entry === "string") return entry;
  if (entry.start && dayStr < entry.start) return undefined;
  if (entry.end && dayStr > entry.end) return undefined;
  return entry.address;
};

export const exportBuilderAdapter = (
  builderAddresses: Array<BuilderAddressConfig>,
  props: { start?: string; deadFrom?: string; methodology?: any; extraReturnFields?: Record<string, any>, breakdownFees?: boolean, market?: HyperliquidMarket },
) => {
  const extraFields = props.extraReturnFields || {};
  const startDate = props.start ? props.start : "2025-08-01";
  const market = props.market || "all";
  const adapter: SimpleAdapter = {
    version: 1,
    doublecounted: true, // all metrics are double-counted to hyperliquid
    start: startDate,
    adapter: {
      [CHAIN.HYPERLIQUID]: {
        fetch: async function (options: FetchOptions) {
          const dailyVolume = options.createBalances();
          const dailyFees = options.createBalances();
          const dailyRevenue = options.createBalances();
          const dailyProtocolRevenue = options.createBalances();

          const dayStr = options.dateString;

          for (const entry of builderAddresses) {
            const address = builderAddressActiveOn(entry, dayStr);
            if (!address) continue;

            const result = await fetchBuilderCodeRevenue({
              options,
              builder_address: address,
              market,
            });
            dailyVolume.addBalances(result.dailyVolume);
            dailyFees.addBalances(result.dailyFees, props.breakdownFees ? 'Hyperliquid Builder Code Fees' : undefined);
            dailyRevenue.addBalances(result.dailyRevenue, props.breakdownFees ? 'Hyperliquid Builder Code Fees' : undefined);
            dailyProtocolRevenue.addBalances(result.dailyProtocolRevenue, props.breakdownFees ? 'Hyperliquid Builder Code Fees' : undefined);
          }

          return {
            dailyVolume,
            dailyFees,
            dailyRevenue,
            dailyProtocolRevenue,
            ...extraFields,
          };
        },
        start: startDate,
      },
    },
    methodology: props.methodology
      ? props.methodology
      : market === "hip3"
      ? {
          Volume:
            "Total volume from users trading Hyperliquid HIP-3 builder-deployed perpetual markets.",
          Fees: "Builder code revenue from Hyperliquid HIP-3 builder-deployed perpetual trades.",
          Revenue: "Builder code revenue from Hyperliquid HIP-3 builder-deployed perpetual trades.",
          ProtocolRevenue:
            "Builder code revenue from Hyperliquid HIP-3 builder-deployed perpetual trades.",
        }
      : market === "hip4"
      ? {
          Volume:
            "Total volume from users trading Hyperliquid HIP-4 outcome markets.",
          Fees: "Builder code revenue from Hyperliquid HIP-4 outcome-market trades.",
          Revenue: "Builder code revenue from Hyperliquid HIP-4 outcome-market trades.",
          ProtocolRevenue:
            "Builder code revenue from Hyperliquid HIP-4 outcome-market trades.",
        }
      : {
          Volume:
            " Total volume from users were settled to Hyperliquid Perps Trades.",
          Fees: "Builder code revenue from Hyperliquid Perps Trades.",
          Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
          ProtocolRevenue:
            "Builder code revenue from Hyperliquid Perps Trades.",
        },
  };

  if (props.breakdownFees) {
    adapter.breakdownMethodology = {
      Fees: {
        'Hyperliquid Builder Code Fees': 'Builder code fees paid by users on Hyperliquid trades.',
      },
      Revenue: {
        'Hyperliquid Builder Code Fees': 'Builder code fees collected by the builder.',
      },
      ProtocolRevenue: {
        'Hyperliquid Builder Code Fees': 'Builder code fees collected by the builder.',
      },
    };
  }

  if (props.deadFrom) adapter.deadFrom = props.deadFrom;

  return adapter;
};

interface ExportValidatorStakingAdapterOptions {
  addressesOrNames: string[];
  methodology?: any;
}

export const exportValidatorStakingAdapter = (exportOptions: ExportValidatorStakingAdapterOptions) => {
  const adapter: SimpleAdapter = {
    version: 1,
    start: LLAMA_HL_INDEXER_SNAPSHOTS_FROM_TIME, // 2026-04-15
    skipBreakdownValidation: true,
    adapter: {
      [CHAIN.HYPERLIQUID]: {
        fetch: async function (options: FetchOptions) {
          const dailyFees = options.createBalances();
          const dailyRevenue = options.createBalances();
          const dailySupplySideRevenue = options.createBalances();

          async function getValidatorSummaries(timestamp: number): Promise<any> {
            let validators: any = null;
            
            // hl indexer sotre history snapshots
            const endpoint = getEnv("LLAMA_HL_INDEXER");
            if (options.dateString >= LLAMA_HL_INDEXER_SNAPSHOTS_FROM_TIME && endpoint) {
              try {
                const response = await httpGet(`${endpoint}/v1/data/snapshot/validatorSummaries/${timestamp}`);
                validators = response.data;
              } catch (e: any) {}
            }
            
            // curren data can directly fetch from hyperliquid api
            if (!validators) {
              const TWO_DAYS = 48 * 3600;
              const current = Math.floor(new Date().getTime() / 1000);
              if (timestamp > current - TWO_DAYS) {
                await sleep(1); // avoid rate limit
                validators = await httpPost("https://api.hyperliquid.xyz/info", { type: "validatorSummaries" });
              }
            }
            
            if (!validators) throw Error(`failed to get validatorSummaries at ${timestamp}`);
            
            return validators;
          }
          
          const validatorSummarizes = await getValidatorSummaries(options.startOfDay);
          const validators = validatorSummarizes.filter((v: any) => exportOptions.addressesOrNames.includes(v.validator) || exportOptions.addressesOrNames.includes(v.name));
          for (const validator of validators) {
            const stakedHype = Number(validator.stake) / 1e8;
            
            const ONE_YEAR = 365 * 24 * 3600;
            const APY = Number(validator.stats[0][1].predictedApr); // use day estimation
            const excludeCommission = stakedHype * APY * (options.toTimestamp - options.fromTimestamp) / (ONE_YEAR);
            const includeCommission = excludeCommission / (1 - Number(validator.commission))
            
            dailyFees.addCGToken('hyperliquid', includeCommission, 'Validator Staking Rewards');
            dailyRevenue.addCGToken('hyperliquid', includeCommission - excludeCommission, 'Staking Rewards Commission');
            dailySupplySideRevenue.addCGToken('hyperliquid', excludeCommission, 'Staking Rewards To Stakers');
          }

          return {
            dailyFees,
            dailyRevenue,
            dailyProtocolRevenue: dailyRevenue,
            dailySupplySideRevenue,
           }
        },
      },
    },
    methodology: exportOptions.methodology
      ? exportOptions.methodology
      : {
          Fees: "Total staking rewards by running validators on Hyperliquid.",
          Revenue: "Staking rewards commission collected by protocol.",
          SupplySideRevenue: "Staking rewards are distributed to stakers after commission cut.",
        },
  };

  return adapter;
};

// https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/aligned-quote-assets
export const HYPERLQIUID_AQAV2_ACTIVE_DATE = 1786838400; // 2026-08-16
export const queryHyperliquidaqav2InterestUSD = async (options: FetchOptions): Promise<Balances> => {
  const interest = options.createBalances();
  const endpoint = getEnv("LLAMA_HL_INDEXER");
  if (options.startOfDay >= HYPERLQIUID_AQAV2_ACTIVE_DATE && endpoint) {
    const data = await httpGet(`${endpoint}/v1/data/snapshot/aqav2InterestHistory/${options.startOfDay}`);
    interest.addCGToken("usd-coin", data.interest);
  }
  return interest;
}
