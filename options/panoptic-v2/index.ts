import { gql, request } from "graphql-request";

import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";
import { getLegNotionalAmount, PanopticLeg } from "./notional";

// Panoptic /info historical accrued-premium API.
const PREMIUM_ENDPOINT = "https://app.panoptic.xyz/data/info-streamia-snapshot";
// The Graph caps collection queries at 1,000 entities, after which they must be paginated:
// https://thegraph.com/docs/en/subgraphs/developing/developer-faq/#is-there-a-limit-to-how-many-objects-the-graph-can-return-per-query
const PAGE_SIZE = 1000;
const OPTION_NOTIONAL = "Option Mint and Burn Notional";
const STREAMING_PREMIUM = "Accrued Streaming Premium";
const PROTOCOL_COMMISSION_FEES = "Protocol Option Commissions";
const BUILDER_COMMISSION_FEES = "Builder Option Commissions";
const PROTOCOL_COMMISSION_REVENUE = "Protocol Option Commissions To Treasury";
const BUILDER_COMMISSION_REVENUE = "Builder Option Commissions To Protocol";

type ChainConfig = {
  chainId: number;
  start: string;
  subgraphUrl: string;
};

const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.ETHEREUM]: {
    chainId: 1,
    start: "2026-04-06",
    subgraphUrl:
      "https://api.goldsky.com/api/public/project_cl9gc21q105380hxuh8ks53k3/subgraphs/panoptic-subgraph-mainnet/v2_prod/gn",
  },
  [CHAIN.ROBINHOOD]: {
    chainId: 4663,
    start: "2026-09-14",
    subgraphUrl:
      "https://api.goldsky.com/api/public/project_cl9gc21q105380hxuh8ks53k3/subgraphs/panoptic-subgraph-robinhood/v2_prod/gn",
  },
};

const DAILY_ACTIVITY_QUERY = gql`
  query DailyActivity(
    $startTimestamp: BigInt!
    $endTimestamp: BigInt!
    $pageSize: Int!
    $skip: Int!
  ) {
    optionMints(
      first: $pageSize
      skip: $skip
      orderBy: timestamp
      orderDirection: asc
      where: { timestamp_gte: $startTimestamp, timestamp_lt: $endTimestamp }
    ) {
      positionSize
      tokenId {
        pool {
          tickSpacing
          token0 {
            id
          }
          token1 {
            id
          }
        }
        legs {
          asset
          optionRatio
          strike
          tokenType
          width
        }
      }
    }
    optionBurns(
      first: $pageSize
      skip: $skip
      orderBy: timestamp
      orderDirection: asc
      where: { timestamp_gte: $startTimestamp, timestamp_lt: $endTimestamp }
    ) {
      positionSize
      tokenId {
        pool {
          tickSpacing
          token0 {
            id
          }
          token1 {
            id
          }
        }
        legs {
          asset
          optionRatio
          strike
          tokenType
          width
        }
      }
    }
    commissionPaids(
      first: $pageSize
      skip: $skip
      orderBy: timestamp
      orderDirection: asc
      where: { timestamp_gte: $startTimestamp, timestamp_lt: $endTimestamp }
    ) {
      commissionPaidBuilder
      commissionPaidProtocol
      collateral {
        token {
          id
        }
      }
    }
  }
`;

type OptionEvent = {
  positionSize: string;
  tokenId: {
    legs: PanopticLeg[];
    pool: {
      tickSpacing: string;
      token0: { id: string };
      token1: { id: string };
    };
  };
};

type CommissionPaid = {
  collateral: { token: { id: string } };
  commissionPaidBuilder: string;
  commissionPaidProtocol: string;
};

type ActivityPage = {
  commissionPaids: CommissionPaid[];
  optionBurns: OptionEvent[];
  optionMints: OptionEvent[];
};

type PremiumSnapshot = {
  data: {
    chainId: number;
    unavailableReason: string | null;
    values: {
      grossPanopticPremiumUsd: string;
    };
  };
};

async function fetchActivityPages(
  options: FetchOptions,
  config: ChainConfig,
): Promise<ActivityPage[]> {
  const pages: ActivityPage[] = [];
  let skip = 0;

  while (true) {
    const page = await request<ActivityPage>(config.subgraphUrl, DAILY_ACTIVITY_QUERY, {
      startTimestamp: options.startTimestamp.toString(),
      endTimestamp: options.endTimestamp.toString(),
      pageSize: PAGE_SIZE,
      skip,
    });
    pages.push(page);

    const hasAnotherPage =
      page.optionMints.length === PAGE_SIZE ||
      page.optionBurns.length === PAGE_SIZE ||
      page.commissionPaids.length === PAGE_SIZE;
    if (!hasAnotherPage) break;

    skip += PAGE_SIZE;
  }

  return pages;
}

async function fetchPremiumUsd(dateString: string, chainId: number): Promise<number> {
  const params = new URLSearchParams({
    from: dateString,
    to: dateString,
    chainId: chainId.toString(),
  });
  const response = (await fetchURL(
    `${PREMIUM_ENDPOINT}?${params.toString()}`,
  )) as PremiumSnapshot;

  if (!response?.data) throw new Error("Panoptic premium snapshot endpoint returned no data");
  if (response.data.chainId !== chainId) {
    throw new Error(
      `Expected chain ${chainId} premium snapshot, got chain ${response.data.chainId}`,
    );
  }
  if (response.data.unavailableReason !== null) {
    throw new Error(`Panoptic premium snapshot unavailable: ${response.data.unavailableReason}`);
  }

  const premiumUsd = Number(response.data.values.grossPanopticPremiumUsd);
  if (!Number.isFinite(premiumUsd) || premiumUsd < 0) {
    throw new Error(
      `Invalid Panoptic premium snapshot value ${response.data.values.grossPanopticPremiumUsd}`,
    );
  }
  return premiumUsd;
}

async function fetch(options: FetchOptions) {
  const config = chainConfig[options.chain];
  // The premium snapshot is served by the app host, which has redirected every request to the landing page since
  // 2026-12-19. Notional volume, fees and revenue come from the subgraph, so a day without a snapshot is reported
  // without dailyPremiumVolume (no value, not zero) instead of failing the whole adapter.
  const [pages, premiumUsd] = await Promise.all([
    fetchActivityPages(options, config),
    fetchPremiumUsd(options.dateString, config.chainId).catch((e) => {
      console.error(`panoptic-v2: no premium volume for ${options.chain} ${options.dateString}: ${e.message}`);
      return null;
    }),
  ]);
  const dailyNotionalVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  for (const page of pages) {
    for (const event of [...page.optionMints, ...page.optionBurns]) {
      const tokens = [event.tokenId.pool.token0.id, event.tokenId.pool.token1.id];
      for (const leg of event.tokenId.legs) {
        const notional = getLegNotionalAmount(
          leg,
          BigInt(event.positionSize),
          BigInt(event.tokenId.pool.tickSpacing),
        );
        dailyNotionalVolume.add(
          tokens[notional.tokenType],
          notional.amount,
        );
      }
    }

    for (const commission of page.commissionPaids) {
      const token = commission.collateral.token.id;
      const protocolAmount = BigInt(commission.commissionPaidProtocol);
      const builderAmount = BigInt(commission.commissionPaidBuilder);

      dailyFees.add(token, protocolAmount, PROTOCOL_COMMISSION_FEES);
      dailyFees.add(token, builderAmount, BUILDER_COMMISSION_FEES);
      dailyRevenue.add(token, protocolAmount, PROTOCOL_COMMISSION_REVENUE);
      dailyRevenue.add(token, builderAmount, BUILDER_COMMISSION_REVENUE);
    }
  }

  const result: Record<string, any> = {
    dailyNotionalVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
  if (premiumUsd !== null) {
    result.dailyPremiumVolume = options.createBalances();
    result.dailyPremiumVolume.addUSDValue(premiumUsd);
  }
  return result;
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  adapter: chainConfig,
  methodology: {
    NotionalVolume:
      "Gross underlying exposure of every Panoptic V2 option leg minted or burned. The raw token amounts use the same position-size and geometric-mean tick-range calculation as Panoptic's /info analytics and are valued by DefiLlama.",
    PremiumVolume:
      "Gross streaming premium accrued during the UTC day, including premium accrued by positions that remain open. Panoptic calculates this from Uniswap fee-growth deltas and Panoptic's utilization spread at historical blocks.",
    Fees:
      "All protocol and builder commissions charged by Panoptic V2 during the UTC day.",
    Revenue:
      "All Panoptic V2 protocol and builder commissions. Builder commissions currently belong to the Panoptic protocol, so revenue equals fees.",
    ProtocolRevenue:
      "All Panoptic V2 protocol and builder commissions currently controlled by the Panoptic protocol treasury.",
  },
  breakdownMethodology: {
    Fees: {
      [PROTOCOL_COMMISSION_FEES]:
        "Option commission recorded on-chain as commissionPaidProtocol.",
      [BUILDER_COMMISSION_FEES]:
        "Option commission recorded on-chain as commissionPaidBuilder.",
    },
    Revenue: {
      [PROTOCOL_COMMISSION_REVENUE]:
        "Protocol option commission paid to the Panoptic-controlled treasury.",
      [BUILDER_COMMISSION_REVENUE]:
        "Builder option commission currently owned by the Panoptic protocol.",
    },
    ProtocolRevenue: {
      [PROTOCOL_COMMISSION_REVENUE]:
        "Protocol option commission paid to the Panoptic-controlled treasury.",
      [BUILDER_COMMISSION_REVENUE]:
        "Builder option commission currently owned by the Panoptic protocol.",
    },
  },
};

export default adapter;
