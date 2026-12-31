import { FetchOptions, FetchV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { cache } from "@defillama/sdk";
import { getExcludedMarketIds, getExcludedAssets } from "../../helpers/morphoExclusions";

interface MorphoBlueConfig {
  blue: string;
  start: string;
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
  }, {
    from: "2026-10-01",
    id: '0x08039ffa5b39da99b2847c66f738ecf8f149a00b4374818b7cdf4d134dd33fcd' // eUSD/USDC, one address supplies and borrows the same USDC, paying interest to itself
  }],
}

export const MorphoBlues: Record<string, MorphoBlueConfig> = {
  [CHAIN.ETHEREUM]: {
    blue: "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb",
    start: "2024-01-02",
  },
  [CHAIN.BASE]: {
    blue: "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb",
    start: "2024-05-03",
  },
  [CHAIN.POLYGON]: {
    blue: "0x1bF0c2541F820E775182832f06c0B7Fc27A25f67",
    start: "2025-01-20",
  },
  [CHAIN.UNICHAIN]: {
    blue: "0x8f5ae9cddb9f68de460c77730b018ae7e04a140a",
    start: "2025-02-18",
  },
  [CHAIN.KATANA]: {
    blue: "0xD50F2DffFd62f94Ee4AEd9ca05C61d0753268aBc",
    start: "2025-07-01",
  },
  [CHAIN.ARBITRUM]: {
    blue: "0x6c247b1F6182318877311737BaC0844bAa518F5e",
    start: "2025-01-18",
  },
  [CHAIN.FRAXTAL]: {
    blue: "0xa6030627d724bA78a59aCf43Be7550b4C5a0653b",
    start: "2025-01-22",
  },
  [CHAIN.INK]: {
    blue: "0x857f3EefE8cbda3Bc49367C996cd664A880d3042",
    start: "2025-01-25",
  },
  [CHAIN.OPTIMISM]: {
    blue: "0xce95AfbB8EA029495c66020883F87aaE8864AF92",
    start: "2025-01-18",
  },
  [CHAIN.SCROLL]: {
    blue: "0x2d012EdbAdc37eDc2BC62791B666f9193FDF5a55",
    start: "2025-01-22",
  },
  [CHAIN.WC]: {
    blue: "0xE741BC7c34758b4caE05062794E8Ae24978AF432",
    start: "2025-01-22",
  },
  [CHAIN.MODE]: {
    blue: "0xd85cE6BD68487E0AaFb0858FDE1Cd18c76840564",
    start: "2025-02-22",
  },
  [CHAIN.CORN]: {
    blue: "0xc2B1E031540e3F3271C5F3819F0cC7479a8DdD90",
    start: "2025-02-22",
  },
  [CHAIN.HEMI]: {
    blue: "0xa4Ca2c2e25b97DA19879201bA49422bc6f181f42",
    start: "2025-02-22",
  },
  [CHAIN.SONIC]: {
    blue: "0xd6c916eB7542D0Ad3f18AEd0FCBD50C582cfa95f",
    start: "2025-02-22",
  },
  [CHAIN.HYPERLIQUID]: {
    blue: "0x68e37dE8d93d3496ae143F2E900490f6280C57cD",
    start: "2025-04-04",
  },
  [CHAIN.SONEIUM]: {
    blue: "0xE75Fc5eA6e74B824954349Ca351eb4e671ADA53a",
    start: "2025-05-01",
  },
  [CHAIN.ZIRCUIT]: {
    blue: "0xA902A365Fe10B4a94339B5A2Dc64F60c1486a5c8",
    start: "2025-06-07",
  },
  [CHAIN.MONAD]: {
    blue: "0xD5D960E8C380B724a48AC59E2DfF1b2CB4a1eAee",
    start: "2025-11-23",
  },
  [CHAIN.PLUME]: {
    blue: "0x42b18785CE0Aed7BF7Ca43a39471ED4C0A3e0bB5",
    start: "2025-04-22",
  },
  [CHAIN.CELO]: {
    blue: "0xd24ECdD8C1e0E57a4E26B1a7bbeAa3e95466A569",
    start: "2025-07-10",
  },
  [CHAIN.ABSTRACT]: {
    blue: "0xc85CE8ffdA27b646D269516B8d0Fa6ec2E958B55",
    start: "2025-07-10",
  },
  [CHAIN.FLARE]: {
    blue: "0xF4346F5132e810f80a28487a79c7559d9797E8B0",
    start: "2025-12-16",
  },
  [CHAIN.CITREA]: {
    blue: "0x99D31FEcc885204b4136ea5D2ef2a37F36E3AeB8",
    start: "2026-01-23",
  },
  // Sei deferred: getLogs is disabled for sei (runAdapter problematicChains).
  // blue 0xc9cDAc20FCeAAF616f7EB0bb6Cd2c69dcfa9094c
  // [CHAIN.ETHERLINK]: {
  //   blue: "0xbCE7364E63C3B13C73E9977a83c9704E2aCa876e",
  //   start: "2025-07-14",
  // },
  [CHAIN.TEMPO]: {
    blue: "0x10EE9AAC980A180dd4DcFc96C746d60B0EA88f97",
    start: "2026-01-30",
  },
  [CHAIN.STABLE]: {
    blue: "0xa40103088A899514E3fe474cD3cc5bf811b1102e",
    start: "2025-11-10",
  },
  [CHAIN.PHAROS]: {
    blue: "0x18573fA18fd17dDfD790B4a5B5b2977aad3b4Efb",
    start: "2026-06-01",
  },
  [CHAIN.ROBINHOOD]: {
    blue: "0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010",
    start: "2026-01-01",
  },
  [CHAIN.ARC]: {
    blue: "0x34CD04070dD72b14E241112F6d83812Df5Af7fCD",
    start: "2026-09-16",
  },
  [CHAIN.MORPH]: {
    blue: "0xAd10d07901Dc3195c3cb5e78E061F4EA8D9B4905",
    start: "2026-05-22",
  },
  [CHAIN.XLAYER]: {
    blue: "0xeb00C490E888286357dC5B0a35D37D9260D11Ab5",
    start: "2026-10-13",
  },
  // TAC not added yet: blue 0x918B9F2E4B44E20c6423105BB6cCEB71473aD35c, start 2025-06-25
};

const info = {
  methodology: {
    Fees: "Borrow interest paid by borrowers + liquidation bonuses earned by liquidators. Markets on Morpho's exclusion list, flagged insolvent, or blacklisted in this adapter are not counted.",
    SupplySideRevenue: "Total interests are distributed to suppliers/lenders + liquidation bonues to liquidators.",
    Revenue: "No revenue for Morpho protocol.",
    ProtocolRevenue: "No revenue for Morpho protocol.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: 'Interest paid by borrowers in every market that is not excluded.',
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
  loanAsset: string;
  collateralAsset: string;
  lif: bigint;
};

type MorphoBlueAccrueInterestEvent = {
  token: string;
  interest: bigint;
};

type MorphoBlueLiquidateEvent = {
  token: string; // collateral asset
  lif: bigint;
  seizedAmount: bigint;
};

const MorphoBlueAbis = {
  AccrueInterest: "event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)",
  Liquidate: "event Liquidate(bytes32 indexed id,address indexed caller,address indexed borrower,uint256 repaidAssets,uint256 repaidShares,uint256 seizedAssets,uint256 badDebtAssets,uint256 badDebtShares)",
  idToMarketParams: "function idToMarketParams(bytes32) view returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
  market: "function market(bytes32) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
};

// AdaptiveCurveIrm caps the borrow rate at 800% APR, and a market only gets near the cap after weeks at full
// utilization with nobody repaying, so that interest is never paid:
// https://github.com/morpho-org/morpho-blue-irm/blob/main/src/adaptive-curve-irm/libraries/ConstantsLib.sol
const MAX_BORROW_RATE = BigInt(7e18) / BigInt(365 * 24 * 60 * 60); // 700% APR as a per-second WAD rate, the unit of prevBorrowRate
const MAX_BORROW_RATE_INTEREST_USD = 10_000; // a day of interest below this is counted as usual, so a dust market cannot stop the adapter

// https://docs.morpho.org/learn/concepts/liquidation/#liquidation-incentive-factor-lif
function _getLIFFromLLTV(lltv: bigint): bigint {
  const B = BigInt(3e17) // 0.3
  const M = BigInt(115e16) // 1.15
  const LIF = BigInt(1e36) / ((B * lltv / BigInt(1e18)) + (BigInt(1e18) - B))
  return LIF > M ? M : LIF
}

const fetchEvents = async (
  options: FetchOptions
): Promise<{ interests: Array<MorphoBlueAccrueInterestEvent>, liquidations: Array<MorphoBlueLiquidateEvent> }> => {
  const { blue } = MorphoBlues[options.chain];
  const accrueInterestLogs = await options.getLogs({ eventAbi: MorphoBlueAbis.AccrueInterest, target: blue });
  const liquidateLogs = await options.getLogs({ eventAbi: MorphoBlueAbis.Liquidate, target: blue });

  // every market with events in this window counts, minus the exclusions below; its params are read like
  // liquidations/morpho does, because a CreateMarket scan from the deploy block stalls on some chains
  const marketIds = [...new Set([...accrueInterestLogs, ...liquidateLogs].map((log: any) => String(log.id).toLowerCase()))];
  if (!marketIds.length) return { interests: [], liquidations: [] };

  const marketParams = await options.api.multiCall({
    abi: MorphoBlueAbis.idToMarketParams,
    calls: marketIds.map((id) => ({ target: blue, params: [id] })),
  });
  const marketMap = {} as { [key: string]: MorphoMarket };
  marketIds.forEach((id, i) => {
    const { loanToken, collateralToken, lltv } = marketParams[i];
    marketMap[id] = { loanAsset: loanToken, collateralAsset: collateralToken, lif: _getLIFFromLLTV(BigInt(lltv)) };
  });

  // asset_usage is 'all', so a market is excluded if either leg uses an excluded asset
  // strict feed reads: every market with events counts here, so a run without the feed would publish what it excludes
  const excludedAssets = new Set(await getExcludedAssets(options.chain, options.dateString, true));
  const assetExcludedIds = marketIds.filter(id => excludedAssets.has(marketMap[id].loanAsset.toLowerCase()) || excludedAssets.has(marketMap[id].collateralAsset.toLowerCase()));

  const blacklistedIds = [
    ...assetExcludedIds,
    ...(blacklistedMarketIds[options.chain]?.filter(item => item.from <= options.dateString).map(item => item.id.toLowerCase()) ?? []),
    ...(await getExcludedMarketIds(options.chain, options.dateString, true)), // morpho's own feed, additive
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

  // a market that is not excluded yet and accrues real money above MAX_BORROW_RATE is broken: fail instead of
  // publishing it, so the market gets checked and added to blacklistedMarketIds
  const interestAboveMaxRate: Record<string, bigint> = {};
  for (const log of accrueInterestLogs as Array<any>) {
    const id = String(log.id).toLowerCase();
    if (BigInt(log.prevBorrowRate) < MAX_BORROW_RATE || isExcluded(id)) continue;
    interestAboveMaxRate[id] = (interestAboveMaxRate[id] ?? BigInt(0)) + BigInt(log.interest);
  }
  // the adapter runs on hourly windows, where the interest of one window says little about the size of the market:
  // also take a day of interest at MAX_BORROW_RATE on what is borrowed at the window end
  const aboveMaxRateIds = Object.keys(interestAboveMaxRate);
  const aboveMaxRateMarkets = aboveMaxRateIds.length ? await options.api.multiCall({
    abi: MorphoBlueAbis.market,
    calls: aboveMaxRateIds.map((id) => ({ target: blue, params: [id] })),
  }) : [];
  const brokenMarkets: Array<string> = [];
  for (let i = 0; i < aboveMaxRateIds.length; i++) {
    const id = aboveMaxRateIds[i];
    const dayOfInterest = BigInt(aboveMaxRateMarkets[i].totalBorrowAssets) * MAX_BORROW_RATE * BigInt(24 * 60 * 60) / BigInt(1e18);
    const balances = options.createBalances();
    balances.add(marketMap[id].loanAsset, dayOfInterest > interestAboveMaxRate[id] ? dayOfInterest : interestAboveMaxRate[id]);
    const usd = await balances.getUSDValue();
    if (usd >= MAX_BORROW_RATE_INTEREST_USD) brokenMarkets.push(`${id} ($${Math.round(usd)})`);
  }
  if (brokenMarkets.length)
    throw new Error(`morpho ${options.chain}: interest accrued above 700% borrow APR in ${brokenMarkets.join(', ')}, check the market and add it to blacklistedMarketIds`);

  const interests: Array<MorphoBlueAccrueInterestEvent> = accrueInterestLogs.filter((log: any) => !isExcluded(String(log.id))).map((log: any) => ({
    token: marketMap[String(log.id).toLowerCase()].loanAsset,
    interest: BigInt(log.interest),
  }));
  const liquidations: Array<MorphoBlueLiquidateEvent> = liquidateLogs.filter((log: any) => !isExcluded(String(log.id))).map((log: any) => {
    const market = marketMap[String(log.id).toLowerCase()];
    return { token: market.collateralAsset, lif: market.lif, seizedAmount: BigInt(log.seizedAssets) };
  });

  return { interests, liquidations }
};

const fetch: FetchV2 = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  const { interests, liquidations } = await fetchEvents(options);

  // count borrow interests
  for (const event of interests) {
    dailyFees.add(event.token, event.interest, METRIC.BORROW_INTEREST);
  }

  // count liqdation bonuses
  for (const event of liquidations) {
    const exactSeizedAmount = BigInt(event.seizedAmount) * BigInt(1e18) / event.lif
    dailyFees.add(event.token, BigInt(event.seizedAmount) - exactSeizedAmount, METRIC.LIQUIDATION_FEES);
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
