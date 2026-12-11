import { Balances } from "@defillama/sdk";
import { BaseAdapter, FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";
import { httpGet } from "../../utils/fetchURL";
import { getEnv } from "../env";

/**
 * Shared Merkl v4 API helper for token incentives adapters.
 *
 * Fetches campaigns from `https://api.merkl.xyz/v4/campaigns` (filtered by either
 * `chainId` + `tokenSymbol` or `creatorTag`) and attributes each campaign's reward
 * pro-rata over the exact second-level overlap with `[options.startTimestamp, options.endTimestamp)`.
 *
 * Supports both:
 * - Pure Merkl protocols via `merklIncentivesExport(config)`
 * - Hybrid protocols (on-chain events + Merkl) via `addMerklCampaignIncentives(options, balances, rule)`
 */

const MERKL_CAMPAIGNS_URL = "https://api.merkl.xyz/v4/campaigns";
const MERKL_TOKENS_URL = "https://api.merkl.xyz/v4/tokens";
const PAGE_SIZE = 100;
const MAX_PAGES = 30;
const MAX_PASSES = 6;

export interface MerklCampaign {
  id: string;
  amount: string; // raw reward amount in reward token base units
  startTimestamp: number;
  endTimestamp: number;
  chainId?: number;
  computeChainId?: number;
  // computedUntil = timestamp Merkl actually computed rewards through. Crediting up to
  // min(computedUntil, endTimestamp) handles both live campaigns and FAILED-but-computed ones.
  campaignStatus?: { status?: string; computedUntil?: number; processingStarted?: number } | string;
  rewardToken?: {
    address?: string;
    chainId?: number;
    symbol?: string;
    decimals?: number;
    underlyingTokenId?: string;
  };
}

export type MerklCampaignRule = {
  /** EVM chain ID where the campaign runs (used to query Merkl and filter campaigns). */
  chainId: number;
  /**
   * EVM chain ID of the reward token when it settles on a different chain than `chainId`
   * (e.g. Unichain campaigns paying UNI on Ethereum: `chainId: 130, rewardTokenChainId: 1`).
   * Defaults to `chainId`.
   */
  rewardTokenChainId?: number;
  /** Canonical reward token address on `rewardTokenChainId ?? chainId` (case-insensitive exact match). */
  token: string;
  /** Breakdown label (must exist in `breakdownMethodology.TokenIncentives`). */
  label: string;
  /** Query Merkl by `chainId` + `tokenSymbol` (provide either `tokenSymbol` or `creatorTag`). */
  tokenSymbol?: string;
  /** Query Merkl by `creatorTag` across all chains (e.g. `"morpho"` for DAO-only campaigns). */
  creatorTag?: string;
  /** Override token address/id used for pricing (e.g. `"coingecko:megaeth"` or `"ethereum:0x..."`). */
  priceToken?: string;
  /** Token decimals used when `priceToken` is a `"coingecko:..."` id (defaults to 18). */
  decimals?: number;
};

export type MerklChainConfig = {
  start?: string;
  deadFrom?: string;
  campaigns: MerklCampaignRule[];
};

export type MerklProtocolConfig = {
  chains: Record<string, MerklChainConfig>;
  methodology: string;
  breakdownMethodology: Record<string, string>;
  pullHourly?: boolean;
  doublecounted?: boolean;
  protocolType?: ProtocolType;
};

const campaignCache = new Map<string, Promise<MerklCampaign[]>>();
const tokenCache = new Map<string, Promise<MerklCampaign["rewardToken"]>>();

function getMerklHeaders(): Record<string, string> {
  const key = getEnv("MERKL_API_KEY");
  return key ? { "X-API-Key": key } : {};
}

async function fetchMerklCampaignsUncached(
  queryParams: Record<string, string | number | boolean>,
): Promise<MerklCampaign[]> {
  // Merkl caps items at 100/page without a stable sort order across requests, so paginated
  // results can drop items at page boundaries on a single pass. Repeat passes and union by id
  // until a pass discovers nothing new (single-page responses finish in 1 pass).
  const byId = new Map<string, MerklCampaign>();
  const headers = getMerklHeaders();

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const sizeBefore = byId.size;
    let singlePage = false;

    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await httpGet(MERKL_CAMPAIGNS_URL, {
        headers,
        timeout: 30000,
        params: {
          ...queryParams,
          items: PAGE_SIZE,
          page,
          excludeSubCampaigns: true,
          withComputeStatus: true,
        },
      });

      if (!Array.isArray(body)) {
        throw new Error(`Merkl API returned non-array response for ${JSON.stringify(queryParams)}`);
      }

      for (const campaign of body as MerklCampaign[]) {
        if (campaign?.id) byId.set(campaign.id, campaign);
      }

      if (body.length < PAGE_SIZE) {
        if (page === 0) singlePage = true;
        break;
      }
    }

    if (singlePage || byId.size === sizeBefore) break;
  }

  return Array.from(byId.values());
}

function getMerklCampaigns(rule: MerklCampaignRule): Promise<MerklCampaign[]> {
  let queryParams: Record<string, string | number | boolean>;
  if (rule.creatorTag) {
    // Querying creatorTag without chainId avoids Merkl API timeouts on combined filters;
    // results are cached across chains and filtered locally by chainId + rewardToken.
    queryParams = { creatorTag: rule.creatorTag };
  } else if (rule.tokenSymbol) {
    queryParams = { chainId: rule.chainId, tokenSymbol: rule.tokenSymbol };
  } else {
    throw new Error(`merkl helper: rule "${rule.label}" must specify either tokenSymbol or creatorTag`);
  }

  const cacheKey = JSON.stringify(queryParams);
  let pending = campaignCache.get(cacheKey);
  if (!pending) {
    pending = fetchMerklCampaignsUncached(queryParams);
    campaignCache.set(cacheKey, pending);
  }
  return pending;
}

function getMerklToken(id: string): Promise<MerklCampaign["rewardToken"]> {
  let pending = tokenCache.get(id);
  if (!pending) {
    pending = httpGet(`${MERKL_TOKENS_URL}/${id}`, { headers: getMerklHeaders(), timeout: 30000 }).catch((e: unknown) => {
      tokenCache.delete(id);
      throw e;
    });
    tokenCache.set(id, pending);
  }
  return pending;
}

async function getRewardTokenAddress(campaign: MerklCampaign, targetToken: string): Promise<string | undefined> {
  const rewardToken = campaign.rewardToken;
  const address = rewardToken?.address?.toLowerCase();
  if (address === targetToken || !rewardToken?.underlyingTokenId) return address;
  const underlying = await getMerklToken(rewardToken.underlyingTokenId);
  if (underlying?.chainId !== rewardToken.chainId || underlying?.decimals !== rewardToken.decimals) return address;
  return underlying?.address?.toLowerCase();
}

const getComputedUntil = (campaign: MerklCampaign): number => {
  const endTs = Number(campaign.endTimestamp);
  if (typeof campaign.campaignStatus !== "object" || campaign.campaignStatus?.computedUntil == null) {
    return endTs;
  }
  const computedUntil = Number(campaign.campaignStatus.computedUntil);
  // Legacy v3-migrated campaigns report status="SUCCESS" with computedUntil === startTimestamp
  // and processingStarted === 0 even though they ran to completion.
  if (
    computedUntil <= Number(campaign.startTimestamp) &&
    campaign.campaignStatus.status === "SUCCESS" &&
    !campaign.campaignStatus.processingStarted
  ) {
    return endTs;
  }
  return computedUntil;
};

/**
 * Queries Merkl campaigns matching `rule` and adds their pro-rata emissions for
 * `[options.startTimestamp, options.endTimestamp)` into `balances`.
 */
export async function addMerklCampaignIncentives(
  options: FetchOptions,
  balances: Balances,
  rule: MerklCampaignRule,
): Promise<void> {
  const campaigns = await getMerklCampaigns(rule);
  const targetToken = rule.token.toLowerCase();

  const isCoingecko = rule.priceToken?.startsWith("coingecko:") ?? false;
  const cgId = isCoingecko ? rule.priceToken!.slice("coingecko:".length) : undefined;
  const cgScale = isCoingecko ? 10 ** (rule.decimals ?? 18) : 1;
  const priceTarget = rule.priceToken ?? rule.token;
  const priceOpts = !isCoingecko && rule.priceToken?.includes(":") ? { skipChain: true } : undefined;

  const expectedTokenChainId = rule.rewardTokenChainId ?? rule.chainId;
  let totalRaw = 0n;

  for (const campaign of campaigns) {
    const tokenChainId = campaign.rewardToken?.chainId ?? campaign.chainId ?? campaign.computeChainId;
    if (tokenChainId !== expectedTokenChainId) continue;
    if (rule.rewardTokenChainId != null) {
      const campaignChainId = campaign.computeChainId ?? campaign.chainId;
      if (campaignChainId != null && campaignChainId !== rule.chainId) continue;
    }

    const startTs = Number(campaign.startTimestamp);
    const endTs = Number(campaign.endTimestamp);
    const duration = endTs - startTs;
    if (duration <= 0) continue;

    const effectiveEnd = Math.min(getComputedUntil(campaign), endTs);
    if (effectiveEnd <= startTs) continue;

    const overlapStart = Math.max(startTs, options.startTimestamp);
    const overlapEnd = Math.min(effectiveEnd, options.endTimestamp);
    const overlapSeconds = overlapEnd - overlapStart;
    if (overlapSeconds <= 0) continue;

    const rawAmount = BigInt(campaign.amount);
    if (rawAmount <= 0n) continue;

    const tokenAddress = await getRewardTokenAddress(campaign, targetToken);
    if (tokenAddress !== targetToken) continue;

    totalRaw += (rawAmount * BigInt(overlapSeconds)) / BigInt(duration);
  }

  if (totalRaw === 0n) return;

  if (cgId) {
    balances.addCGToken(cgId, Number(totalRaw) / cgScale, rule.label);
  } else {
    balances.add(priceTarget, totalRaw, rule.label, priceOpts);
  }
}

export function merklIncentivesExport(config: MerklProtocolConfig): SimpleAdapter {
  const adapter: BaseAdapter = {};

  for (const [chain, chainConfig] of Object.entries(config.chains)) {
    for (const rule of chainConfig.campaigns) {
      if (!(rule.label in config.breakdownMethodology)) {
        throw new Error(
          `merkl helper: label "${rule.label}" on chain "${chain}" is missing from breakdownMethodology`,
        );
      }
    }

    adapter[chain] = {
      fetch: async (options: FetchOptions) => {
        const dailyTokenIncentives = options.createBalances();
        for (const rule of chainConfig.campaigns) {
          await addMerklCampaignIncentives(options, dailyTokenIncentives, rule);
        }
        return { dailyTokenIncentives };
      },
      start: chainConfig.start,
      deadFrom: chainConfig.deadFrom,
    };
  }

  return {
    version: 2,
    pullHourly: config.pullHourly ?? true,
    adapter,
    methodology: {
      TokenIncentives: config.methodology,
    },
    breakdownMethodology: {
      TokenIncentives: config.breakdownMethodology,
    },
    ...(config.doublecounted ? { doublecounted: true } : {}),
    ...(config.protocolType ? { protocolType: config.protocolType } : {}),
  };
}
