import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import request, { gql } from "graphql-request";

const REX_TOKEN_CONTRACT = "0xEfD81eeC32B9A8222D1842ec3d99c7532C31e348";
const XREX_TOKEN_CONTRACT = "0xc93B315971A4f260875103F5DA84cB1E30f366Cc";

export const subgraphEndpoints: any = {
  // Current Linea indexer used by the Etherex app; the old linea.kingdomsubgraph.com host returns 502
  [CHAIN.LINEA]: "https://gateway.kingdom.dev/linea/subgraph/v1/graphql",
};

const subgraphQueryLimit = 1000;
const LINEA_CHAIN_ID = 59144;

interface IGraphRes {
  clVolumeUSD: number;
  clFeesUSD: number;
  legacyVolumeUSD: number;
  legacyFeesUSD: number;
  clBribeRevenueUSD: number;
  legacyBribeRevenueUSD: number;
  clProtocolRevenueUSD: number;
  legacyProtocolRevenueUSD: number;
  clUserFeesRevenueUSD: number;
  legacyUserFeesRevenueUSD: number;
  dailyXrexInstantExitFeeUSD: number;
}

interface IVoteBribe {
  token: string;
  legacyPool?: string | null;
  clPool?: string | null;
  amount: string;
}

interface IToken {
  id: string;
  priceUSD: string;
}

function toIndexerTokenId(token: string) {
  const normalized = token.toLowerCase();
  return normalized.includes(":") ? normalized : `${LINEA_CHAIN_ID}:${normalized}`;
}

function fromIndexerTokenId(token: string) {
  return token.replace(/^\d+:/, "").toLowerCase();
}

async function paginate<T>(
  getItems: (limit: number, offset: number) => Promise<T[]>,
  itemsPerPage: number,
): Promise<T[]> {
  const items = new Array<T>();
  let offset = 0;
  while (true) {
    const newItems = await getItems(itemsPerPage, offset);

    items.push(...newItems);
    offset += itemsPerPage;

    if (newItems.length < itemsPerPage) {
      break;
    }

    // add delay to avoid rate limiting
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return items;
}

async function getBribes(options: FetchOptions) {
  const query = gql`
    query bribes($from: String!, $to: String!, $limit: Int!, $offset: Int!) {
      VoteBribe(
        where: { timestamp: { _gte: $from, _lte: $to } }
        order_by: { id: asc }
        limit: $limit
        offset: $offset
      ) {
        token
        legacyPool
        clPool
        amount
      }
    }
  `;

  const getData = async (limit: number, offset: number) =>
    request<any>(subgraphEndpoints[options.chain], query, {
      from: String(options.startOfDay),
      to: String(options.startOfDay + 24 * 60 * 60),
      limit,
      offset,
    }).then((data) => data.VoteBribe);

  return paginate<IVoteBribe>(getData, subgraphQueryLimit);
}

async function getTokens(options: FetchOptions, tokens: string[]) {
  const tokenIds = Array.from(new Set(tokens.map(toIndexerTokenId)));

  // Use tokenDayDatas for historical prices instead of block-based queries
  const query = gql`
    query tokenDayDatas($startOfDay: Int!, $tokens: [String!]!, $limit: Int!, $offset: Int!) {
      TokenDayData(
        where: { startOfDay: { _eq: $startOfDay }, token: { _in: $tokens } }
        limit: $limit
        offset: $offset
      ) {
        token
        priceUSD
      }
    }
  `;

  const getData = async (limit: number, offset: number) =>
    request<any>(subgraphEndpoints[options.chain], query, {
      startOfDay: options.startOfDay,
      tokens: tokenIds,
      limit,
      offset,
    }).then((data) =>
      // Transform tokenDayDatas to match expected token format
      data.TokenDayData.map((td: any) => ({
        id: fromIndexerTokenId(td.token),
        priceUSD: td.priceUSD,
      }))
    );

  return paginate<IToken>(getData, subgraphQueryLimit);
}

export async function fetchStats(options: FetchOptions): Promise<IGraphRes> {
  const statsQuery = gql`
    query getProtocolDayData($startOfDay: Int!) {
      ClProtocolDayData(where: { startOfDay: { _eq: $startOfDay } }) {
        startOfDay
        volumeUsd: volumeUSD
        feesUsd: feesUSD
        voterFeesUsd: voterFeesUSD
        treasuryFeesUsd: treasuryFeesUSD
      }
      LegacyProtocolDayData(where: { startOfDay: { _eq: $startOfDay } }) {
        startOfDay
        volumeUsd: volumeUSD
        feesUsd: feesUSD
        voterFeesUsd: voterFeesUSD
        treasuryFeesUsd: treasuryFeesUSD
      }
    }
  `;

  const voteBribes = await getBribes(options);
  const tokenIds = new Set(voteBribes.map((e) => fromIndexerTokenId(e.token)));
  tokenIds.add(REX_TOKEN_CONTRACT.toLowerCase());

  const tokens = await getTokens(options, Array.from(tokenIds));
  const {
    ClProtocolDayData: clProtocolDayData,
    LegacyProtocolDayData: legacyProtocolDayData,
  } = await request(subgraphEndpoints[options.chain], statsQuery, {
    startOfDay: options.startOfDay,
  });

  const legacyVoteBribes = voteBribes.filter((e) => e.legacyPool);
  const clVoteBribes = voteBribes.filter((e) => e.clPool);

  const clUserBribeRevenueUSD = clVoteBribes.reduce((acc, bribe) => {
    const token = tokens.find((t) => t.id === fromIndexerTokenId(bribe.token));
    return acc + Number(bribe.amount) * Number(token?.priceUSD ?? 0);
  }, 0);
  const legacyUserBribeRevenueUSD = legacyVoteBribes.reduce((acc, bribe) => {
    const token = tokens.find((t) => t.id === fromIndexerTokenId(bribe.token));
    return acc + Number(bribe.amount) * Number(token?.priceUSD ?? 0);
  }, 0);

  const InstantExitLogs = await options.getLogs({
    target: XREX_TOKEN_CONTRACT,
    eventAbi: "event InstantExit(address indexed user, uint256 amount)",
    topic: "0xa8a63b0531e55ae709827fb089d01034e24a200ad14dc710dfa9e962005f629a",
  });
  let rexPenaltyAmount = 0;

  for (const log of InstantExitLogs) {
    rexPenaltyAmount += Number(log.amount) / 1e18;
  }

  // Calculate xREX rebase revenue in USD
  const rexToken = tokens.find((t) => t.id === REX_TOKEN_CONTRACT.toLowerCase());
  const rexPriceUSD = Number(rexToken?.priceUSD ?? 0);
  const dailyXrexInstantExitFeeUSD = rexPenaltyAmount * rexPriceUSD; // Voters will get the rex token as rebase


  return {
    clVolumeUSD: Number(clProtocolDayData?.[0]?.volumeUsd ?? 0),
    clFeesUSD: Number(clProtocolDayData?.[0]?.feesUsd ?? 0),
    legacyVolumeUSD: Number(legacyProtocolDayData?.[0]?.volumeUsd ?? 0),
    legacyFeesUSD: Number(legacyProtocolDayData?.[0]?.feesUsd ?? 0),
    clBribeRevenueUSD: clUserBribeRevenueUSD,
    legacyBribeRevenueUSD: legacyUserBribeRevenueUSD,
    clUserFeesRevenueUSD: Number(clProtocolDayData?.[0]?.voterFeesUsd ?? 0),
    legacyUserFeesRevenueUSD: Number(
      legacyProtocolDayData?.[0]?.voterFeesUsd ?? 0,
    ),
    clProtocolRevenueUSD: Number(clProtocolDayData?.[0]?.treasuryFeesUsd ?? 0),
    legacyProtocolRevenueUSD: Number(
      legacyProtocolDayData?.[0]?.treasuryFeesUsd ?? 0,
    ),
    dailyXrexInstantExitFeeUSD,
  };
}

const fetch = async (options: FetchOptions) => {
  const stats = await fetchStats(options);

  const dailyFees = options.createBalances()
  const dailyUserFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()

  dailyFees.addUSDValue(stats.clFeesUSD, 'Token Swap Fees')
  dailyFees.addUSDValue(stats.dailyXrexInstantExitFeeUSD, 'Instant Exit Fees')
  dailyFees.addUSDValue(stats.clBribeRevenueUSD, 'Bribes Rewards')

  // User fees — swap fees and the exit penalty are paid by users; bribes come from third parties
  dailyUserFees.addUSDValue(stats.clFeesUSD, 'Token Swap Fees')
  dailyUserFees.addUSDValue(stats.dailyXrexInstantExitFeeUSD, 'Instant Exit Fees')

  // Revenue / holders / protocol — labelled by destination
  dailyRevenue.addUSDValue(stats.clUserFeesRevenueUSD, 'Token Swap Fees To Holders')
  dailyRevenue.addUSDValue(stats.clProtocolRevenueUSD, 'Token Swap Fees To Protocol')
  dailyRevenue.addUSDValue(stats.dailyXrexInstantExitFeeUSD, 'Instant Exit Fees To Holders')
  dailyRevenue.addUSDValue(stats.clBribeRevenueUSD, 'Bribes Revenue')

  dailyHoldersRevenue.addUSDValue(stats.clUserFeesRevenueUSD, 'Token Swap Fees To Holders')
  dailyHoldersRevenue.addUSDValue(stats.dailyXrexInstantExitFeeUSD, 'Instant Exit Fees To Holders')
  dailyHoldersRevenue.addUSDValue(stats.clBribeRevenueUSD, 'Bribes Revenue')

  dailyProtocolRevenue.addUSDValue(stats.clProtocolRevenueUSD, 'Token Swap Fees To Protocol')

  dailySupplySideRevenue.addUSDValue(stats.clFeesUSD - stats.clUserFeesRevenueUSD - stats.clProtocolRevenueUSD, 'Token Swap Fees To LPs')

  return {
    dailyVolume: stats.clVolumeUSD,
    dailyFees,
    dailyUserFees,
    dailyHoldersRevenue,
    dailyProtocolRevenue,
    dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Swap fees paid by traders on Etherex concentrated-liquidity pools, plus the 50% penalty forfeited by xREX holders who exit instantly, plus vote bribes deposited for pools.",
  UserFees: "Swap fees paid by traders plus the xREX instant-exit penalty. Vote bribes come from third parties and are excluded.",
  Revenue: "Swap fees routed to xREX holders and the treasury, the instant-exit penalty streamed to xREX stakers, and vote bribes.",
  ProtocolRevenue: "Treasury share of swap fees.",
  HoldersRevenue: "Swap fees routed to xREX voters, the instant-exit penalty rebased to xREX stakers, and vote bribes distributed to voters.",
  SupplySideRevenue: "Swap fees kept by liquidity providers after the xREX-voter and treasury shares.",
};

const adapter: SimpleAdapter = {
  fetch,
  chains: [CHAIN.LINEA],
  start: '2025-07-26',
  methodology,
  breakdownMethodology: {
    Fees: {
      'Token Swap Fees': 'Swap fees paid by traders on Etherex concentrated-liquidity pools.',
      'Instant Exit Fees': 'The 50% penalty forfeited by xREX holders who exit instantly, streamed to xREX stakers as rebase rewards.',
      'Bribes Rewards': 'Vote bribes deposited for Etherex pools.',
    },
    UserFees: {
      'Token Swap Fees': 'Swap fees paid by traders on Etherex concentrated-liquidity pools.',
      'Instant Exit Fees': 'The 50% penalty forfeited by xREX holders who exit instantly.',
    },
    Revenue: {
      'Token Swap Fees To Holders': 'Portion of swap fees distributed to xREX voters.',
      'Token Swap Fees To Protocol': 'Treasury portion of swap fees.',
      'Instant Exit Fees To Holders': 'xREX instant-exit penalty rebased to xREX stakers.',
      'Bribes Revenue': 'Vote bribes distributed to xREX voters.',
    },
    ProtocolRevenue: {
      'Token Swap Fees To Protocol': 'Treasury portion of swap fees.',
    },
    HoldersRevenue: {
      'Token Swap Fees To Holders': 'Portion of swap fees distributed to xREX voters.',
      'Instant Exit Fees To Holders': 'xREX instant-exit penalty rebased to xREX stakers.',
      'Bribes Revenue': 'Vote bribes distributed to xREX voters.',
    },
    SupplySideRevenue: {
      'Token Swap Fees To LPs': 'Swap fees retained by liquidity providers after the xREX-voter and treasury shares.',
    },
  }
};

export default adapter;
