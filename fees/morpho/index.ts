import { FetchOptions, FetchV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { httpGet } from "../../utils/fetchURL";
import { cache } from "@defillama/sdk";
import { getExcludedMarketIds, getExcludedAssets } from "../../helpers/morphoExclusions";
import listedMarketsHistory from "./listedMarketsHistory.json";

interface MorphoBlueConfig {
  chainId?: number;
  blue: string;
  start: string;
  fromBlock?: number;
}

const blacklistedMarketIds: Record<string, Array<any>> = {
  [CHAIN.WC]: [{
    from: "2025-11-07",
    id: '0x5a96ea60ddb8ece11b0dd1176f05bbc44ec92197ba206adb086db559146cc964' //sdeUSD
  }],
  [CHAIN.ETHEREUM]: [{
    from: "2026-07-21",
    id: '0x23a7d0ff682b323363fb8ba58327ed87001f6306e09b7fd7413bbe4698e749c8' // fake USDC market, ~$6M/day fabricated interest
  }],
  [CHAIN.BASE]: [{
    from: "2026-07-22",
    id: '0xa4ec527128b425ee3fcb7f60eca37677b63b3d003345ec2a72ef6a2e72da53fc' // RSS/USDC 77% LLTV, single supplier looping against self-issued RSS
  }, {
    from: "2026-08-04",
    id: '0x41c08085ddcfd1dc1c5eb82d7dc031593d1a1a831958380e8b60469c45bf7d88' // RSS/USDC 77% LLTV, single supplier looping against self-issued RSS
  }],
}

export const MorphoBlues: Record<string, MorphoBlueConfig> = {
  [CHAIN.ETHEREUM]: {
    chainId: 1,
    fromBlock: 18883124,
    blue: "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb",
    start: "2024-01-02",
  },
  [CHAIN.BASE]: {
    chainId: 8453,
    fromBlock: 13977148,
    blue: "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb",
    start: "2024-05-03",
  },
  [CHAIN.POLYGON]: {
    chainId: 137,
    fromBlock: 66931042,
    blue: "0x1bF0c2541F820E775182832f06c0B7Fc27A25f67",
    start: "2025-01-20",
  },
  [CHAIN.UNICHAIN]: {
    chainId: 130,
    fromBlock: 9139027,
    blue: "0x8f5ae9cddb9f68de460c77730b018ae7e04a140a",
    start: "2025-02-18",
  },
  [CHAIN.KATANA]: {
    chainId: 747474,
    fromBlock: 2741069,
    blue: "0xD50F2DffFd62f94Ee4AEd9ca05C61d0753268aBc",
    start: "2025-07-01",
  },
  [CHAIN.ARBITRUM]: {
    chainId: 42161,
    fromBlock: 296446593,
    blue: "0x6c247b1F6182318877311737BaC0844bAa518F5e",
    start: "2025-01-18",
  },
  [CHAIN.FRAXTAL]: {
    fromBlock: 15317931,
    blue: "0xa6030627d724bA78a59aCf43Be7550b4C5a0653b",
    start: "2025-01-22",
  },
  [CHAIN.INK]: {
    fromBlock: 4078776,
    blue: "0x857f3EefE8cbda3Bc49367C996cd664A880d3042",
    start: "2025-01-25",
  },
  [CHAIN.OPTIMISM]: {
    fromBlock: 130770075,
    blue: "0xce95AfbB8EA029495c66020883F87aaE8864AF92",
    start: "2025-01-18",
  },
  [CHAIN.SCROLL]: {
    fromBlock: 12842868,
    blue: "0x2d012EdbAdc37eDc2BC62791B666f9193FDF5a55",
    start: "2025-01-22",
  },
  [CHAIN.WC]: {
    fromBlock: 9025669, // Morpho Blue deployment on World Chain (2025-01-20); first CreateMarket at 9025916
    blue: "0xE741BC7c34758b4caE05062794E8Ae24978AF432",
    start: "2025-01-22",
  },
  [CHAIN.MODE]: {
    fromBlock: 19983370,
    blue: "0xd85cE6BD68487E0AaFb0858FDE1Cd18c76840564",
    start: "2025-02-22",
  },
  [CHAIN.CORN]: {
    fromBlock: 251401,
    blue: "0xc2B1E031540e3F3271C5F3819F0cC7479a8DdD90",
    start: "2025-02-22",
  },
  [CHAIN.HEMI]: {
    fromBlock: 1188872,
    blue: "0xa4Ca2c2e25b97DA19879201bA49422bc6f181f42",
    start: "2025-02-22",
  },
  [CHAIN.SONIC]: {
    fromBlock: 9100931,
    blue: "0xd6c916eB7542D0Ad3f18AEd0FCBD50C582cfa95f",
    start: "2025-02-22",
  },
  [CHAIN.HYPERLIQUID]: {
    fromBlock: 1988429,
    blue: "0x68e37dE8d93d3496ae143F2E900490f6280C57cD",
    start: "2025-04-04",
  },
  [CHAIN.SONEIUM]: {
    fromBlock: 6440817,
    blue: "0xE75Fc5eA6e74B824954349Ca351eb4e671ADA53a",
    start: "2025-05-01",
  },
  [CHAIN.ZIRCUIT]: {
    fromBlock: 14640172,
    blue: "0xA902A365Fe10B4a94339B5A2Dc64F60c1486a5c8",
    start: "2025-06-07",
  },
  [CHAIN.MONAD]: {
    fromBlock: 31907457,
    blue: "0xD5D960E8C380B724a48AC59E2DfF1b2CB4a1eAee",
    start: "2025-11-23",
  },
  [CHAIN.PLUME]: {
    fromBlock: 765994,
    blue: "0x42b18785CE0Aed7BF7Ca43a39471ED4C0A3e0bB5",
    start: "2025-04-22",
  },
  [CHAIN.CELO]: {
    fromBlock: 40249329,
    blue: "0xd24ECdD8C1e0E57a4E26B1a7bbeAa3e95466A569",
    start: "2025-07-10",
  },
  [CHAIN.ABSTRACT]: {
    fromBlock: 13947713,
    blue: "0xc85CE8ffdA27b646D269516B8d0Fa6ec2E958B55",
    start: "2025-07-10",
  },
  [CHAIN.FLARE]: {
    fromBlock: 52378788,
    blue: "0xF4346F5132e810f80a28487a79c7559d9797E8B0",
    start: "2025-12-16",
  },
  [CHAIN.CITREA]: {
    fromBlock: 2528230,
    blue: "0x99D31FEcc885204b4136ea5D2ef2a37F36E3AeB8",
    start: "2026-01-23",
  },
  // Sei deferred: not in Morpho API, and getLogs is disabled for sei (runAdapter problematicChains).
  // blue 0xc9cDAc20FCeAAF616f7EB0bb6Cd2c69dcfa9094c, block 166036723.
  // [CHAIN.ETHERLINK]: {
  //   fromBlock: 21047448,
  //   blue: "0xbCE7364E63C3B13C73E9977a83c9704E2aCa876e",
  //   start: "2025-07-14",
  // },
  [CHAIN.TEMPO]: {
    chainId: 4217,
    blue: "0x10EE9AAC980A180dd4DcFc96C746d60B0EA88f97",
    start: "2026-01-30",
  },
  [CHAIN.STABLE]: {
    chainId: 988,
    blue: "0xa40103088A899514E3fe474cD3cc5bf811b1102e",
    start: "2025-11-10",
  },
  [CHAIN.PHAROS]: {
    // no chainId: Pharos (1672) isn't in the Morpho API, so use log scanning. Adding chainId forces the API path and throws "unsupported chainId".
    blue: "0x18573fA18fd17dDfD790B4a5B5b2977aad3b4Efb",
    fromBlock: 4202147,
    start: "2026-06-01",
  },
  [CHAIN.ROBINHOOD]: {
    fromBlock: 286,
    blue: "0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010",
    start: "2026-01-01",
  },
  [CHAIN.ARC]: {
    chainId: 5042,
    fromBlock: 1946500,
    blue: "0x34CD04070dD72b14E241112F6d83812Df5Af7fCD",
    start: "2026-09-16",
  },
  [CHAIN.MORPH]: {
    // no chainId: Morph (2818) isn't in the Morpho API, so use log scanning. Adding chainId forces the API path and throws "unsupported chainId".
    blue: "0xAd10d07901Dc3195c3cb5e78E061F4EA8D9B4905",
    fromBlock: 23180020,
    start: "2026-05-22",
  },
  [CHAIN.XLAYER]: {
    chainId: 196,
    fromBlock: 73110254,
    blue: "0xeb00C490E888286357dC5B0a35D37D9260D11Ab5",
    start: "2026-10-13",
  },
  // TAC deferred: not in Morpho API, and its CreateMarket log scan isn't indexed.
  // blue 0x918B9F2E4B44E20c6423105BB6cCEB71473aD35c, block 853025.
};

const info = {
  methodology: {
    Fees: "Total borrow interest paid by borrowers + liquidation bonues earned by liquidators.",
    SupplySideRevenue: "Total interests are distributed to suppliers/lenders + liquidation bonues to liquidators.",
    Revenue: "No revenue for Morpho protocol.",
    ProtocolRevenue: "No revenue for Morpho protocol.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: 'All interest paid by borrowers from all markets.',
      [METRIC.LIQUIDATION_FEES]: 'All bonuses earned by liquidators from liquidations.',
    },
    Revenue: {
      [METRIC.BORROW_INTEREST]: 'No revenue from Morpho protocol.',
    },
    SupplySideRevenue: {
      [METRIC.BORROW_INTEREST]: 'All interests paid are distributedd to vaults suppliers, lenders.',
      [METRIC.LIQUIDATION_FEES]: 'All bonuses earned by liquidators from liquidations.',
    },
    ProtocolRevenue: {
      [METRIC.BORROW_INTEREST]: 'No revenue from Morpho protocol.',
    },
  }
}

type MorphoMarket = {
  marketId: string;
  loanAsset: string;
  collateralAsset?: string;
  lltv: bigint;
  lif: bigint;
};

type MorphoBlueAccrueInterestEvent = {
  token: string | undefined | null;
  interest: bigint;
};

type MorphoBlueLiquidateEvent = {
  token: string | undefined | null; // collateral asset
  lif: bigint;
  seizedAmount: bigint;
};

const MORPHO_MARKETS_API = "https://api.morpho.org/v0/blue/markets";

const MorphoBlueAbis = {
  AccrueInterest: "event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)",
  Liquidate: "event Liquidate(bytes32 indexed id,address indexed caller,address indexed borrower,uint256 repaidAssets,uint256 repaidShares,uint256 seizedAssets,uint256 badDebtAssets,uint256 badDebtShares)",
  CreateMarket: "event CreateMarket(bytes32 indexed id, tuple(address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams)",
};

// https://docs.morpho.org/learn/concepts/liquidation/#liquidation-incentive-factor-lif
function _getLIFFromLLTV(lltv: bigint): bigint {
  const B = BigInt(3e17) // 0.3
  const M = BigInt(115e16) // 1.15
  const LIF = BigInt(1e36) / ((B * lltv / BigInt(1e18)) + (BigInt(1e18) - B))
  return LIF > M ? M : LIF
}

const fetchMarketsFromApi = async (chainId: number): Promise<Array<MorphoMarket>> => {
  const markets: Array<MorphoMarket> = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ chain_id: String(chainId), listed: "true", limit: "1000" });
    if (cursor) query.set("cursor", cursor);
    const body = await httpGet(`${MORPHO_MARKETS_API}?${query}`, { headers: { accept: "application/json" } });
    for (const item of body.data) {
      markets.push({
        marketId: item.market_id,
        loanAsset: item.loan_token,
        collateralAsset: item.collateral_token,
        lltv: BigInt(item.lltv_wad),
        lif: _getLIFFromLLTV(BigInt(item.lltv_wad)),
      });
    }
    cursor = body.cursor;
  } while (cursor);

  return markets;
};

// Morpho's API only tells which markets are listed now. A market leaves that list when no listed vault has it
// in its withdraw queue any more, so a past day read with today's list loses markets that were listed on that day.
// listedMarketsHistory.json has, up to `until`, the periods when a MetaMorpho vault listed by Morpho had the
// market in its withdraw queue. Vault listing dates: `listingHistory` of https://blue-api.morpho.org/graphql.
// Withdraw queues: SetWithdrawQueue logs of those vaults. Markets listed only through vaults v2 are not in it.
// Row: [marketId, loanToken, collateralToken, lltv, [[from, to], ...]], unix seconds, to = null: still listed at `until`.
const fetchMarketsFromHistory = (chain: string, timestamp: number): Array<MorphoMarket> => {
  const rows = ((listedMarketsHistory as any)[chain] ?? []) as Array<[string, string, string, string, Array<[number, number | null]>]>;
  return rows
    .filter(([, , , , periods]) => periods.some(([from, to]) => from <= timestamp && (to === null || timestamp < to)))
    .map(([marketId, loanAsset, collateralAsset, lltv]) => ({
      marketId,
      loanAsset,
      collateralAsset,
      lltv: BigInt(lltv),
      lif: _getLIFFromLLTV(BigInt(lltv)),
    }));
};

const fetchMarketsFromLogs = async (options: FetchOptions): Promise<Array<MorphoMarket>> => {
  const markets: Array<MorphoMarket> = [];

  const events = await options.getLogs({
    target: MorphoBlues[options.chain].blue,
    eventAbi: MorphoBlueAbis.CreateMarket,
    fromBlock: MorphoBlues[options.chain].fromBlock,
    cacheInCloud: true,
  });

  for (const event of events) {
    markets.push({
      marketId: event.id,
      loanAsset: event.marketParams.loanToken,
      collateralAsset: event.marketParams.collateralToken,
      lltv: BigInt(event.marketParams.lltv),
      lif: _getLIFFromLLTV(BigInt(event.marketParams.lltv)),
    })
  }

  return markets;
}

const fetchEvents = async (
  options: FetchOptions
): Promise<{ interests: Array<MorphoBlueAccrueInterestEvent>, liquidations: Array<MorphoBlueLiquidateEvent> }> => {
  let markets: Array<MorphoMarket> = []
  if (MorphoBlues[options.chain].chainId) {
    markets = await fetchMarketsFromApi(Number(MorphoBlues[options.chain].chainId));
    // add the markets that were listed at the end of this window; API rows go last, so they win in marketMap
    if (options.toTimestamp <= listedMarketsHistory.until) {
      markets = [...fetchMarketsFromHistory(options.chain, options.toTimestamp), ...markets];
    }
  } else if (MorphoBlues[options.chain].fromBlock) {
    markets = await fetchMarketsFromLogs(options);
  }

  const marketMap = {} as { [key: string]: MorphoMarket };
  markets.forEach((item) => {
    marketMap[item.marketId.toLowerCase()] = item;
  });

  // asset_usage is 'all', so a market is excluded if either leg uses an excluded asset
  const excludedAssets = new Set(await getExcludedAssets(options.chain, options.dateString));
  const assetExcludedIds = Object.values(marketMap)
    .filter(m => excludedAssets.has(m.loanAsset.toLowerCase()) || (!!m.collateralAsset && excludedAssets.has(m.collateralAsset.toLowerCase())))
    .map(m => m.marketId.toLowerCase());

  const blacklistedIds = [
    ...assetExcludedIds,
    ...(blacklistedMarketIds[options.chain]?.filter(item => item.from <= options.dateString).map(item => item.id.toLowerCase()) ?? []),
    ...(await getExcludedMarketIds(options.chain, options.dateString)), // morpho's own feed, additive
  ];

  const morphoInsolventMarketsCacheKey = `tvl-adapter-cache/cache/insolvent-markets/morpho-blue.json`;

  const insolventMarketsDetails = await cache.readCache(morphoInsolventMarketsCacheKey, { readFromR2Cache: true });
  const cacheBlacklistedMarkets = Object.keys({
    ...((insolventMarketsDetails.stuck ?? {})?.[options.chain] ?? {}),
    ...((insolventMarketsDetails.insolvent ?? {})?.[options.chain] ?? {}),
    ...((insolventMarketsDetails.apiFlagged?.markets ?? {})?.[options.chain] ?? {}),
  }).map(item => item.toLowerCase());

  // one predicate for both event types: an excluded market must not contribute interest OR liquidation bonus
  const isExcluded = (id: string) => blacklistedIds.includes(id.toLowerCase()) || cacheBlacklistedMarkets.includes(id.toLowerCase());

  const interests: Array<MorphoBlueAccrueInterestEvent> = (
    await options.getLogs({
      eventAbi: MorphoBlueAbis.AccrueInterest,
      target: MorphoBlues[options.chain].blue,
    })
  ).map((log: any) => {
    let interest = log.interest;
    if (isExcluded(log.id)) interest = 0;
    return {
      token: marketMap[String(log.id).toLowerCase()] ? marketMap[String(log.id).toLowerCase()].loanAsset : null,
      interest: BigInt(interest),
    };
  });
  const liquidations: Array<MorphoBlueLiquidateEvent> = (
    await options.getLogs({
      eventAbi: MorphoBlueAbis.Liquidate,
      target: MorphoBlues[options.chain].blue,
    })
  ).filter(log => marketMap[String(log.id).toLowerCase()] && !isExcluded(String(log.id))).map((log: any) => {
    return {
      token: marketMap[String(log.id).toLowerCase()] ? marketMap[String(log.id).toLowerCase()].collateralAsset : null,
      lif: marketMap[String(log.id).toLowerCase()].lif,
      seizedAmount: BigInt(log.seizedAssets),
    };
  });

  return { interests, liquidations }
};

const fetch: FetchV2 = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  const { interests, liquidations } = await fetchEvents(options);

  // count borrow interests
  for (const event of interests) {
    if (event.token) {
      dailyFees.add(event.token, event.interest, METRIC.BORROW_INTEREST);
    }
  }

  // count liqdation bonuses
  for (const event of liquidations) {
    if (event.token) {
      const exactSeizedAmount = BigInt(event.seizedAmount) * BigInt(1e18) / event.lif
      dailyFees.add(event.token, BigInt(event.seizedAmount) - exactSeizedAmount, METRIC.LIQUIDATION_FEES);
    }
  }

  return {
    dailyFees: dailyFees,
    dailySupplySideRevenue: dailyFees,

    // Morpho gets no fees
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology: info.methodology,
  breakdownMethodology: info.breakdownMethodology,
  fetch: fetch,
  adapter: {}
};

for (const [chain, blueConfig] of Object.entries(MorphoBlues)) {
  (adapter.adapter as any)[chain] = {
    fetch,
    start: blueConfig.start,
  }
}

export default adapter;
