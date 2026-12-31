import { PromisePool } from "@supercharge/promise-pool";
import axios from "axios";
import { FetchOptions } from "../adapters/types";
import { CHAIN } from "./chains";
import { getEnv } from "./env";

// Relay cross-chain requests from Relay's API, shared by bridges/relay and fees/relay.
// https://docs.relay.link/references/api/get-requests
export const RELAY_REQUESTS_API = "https://api.relay.link/requests/v3";
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];

// Relay chain id -> DefiLlama chain (https://api.relay.link/chains)
export const RELAY_CHAINS: Record<number, string> = {
  1: CHAIN.ETHEREUM, 10: CHAIN.OPTIMISM, 25: CHAIN.CRONOS, 56: CHAIN.BSC, 100: CHAIN.XDAI, 130: CHAIN.UNICHAIN, 137: CHAIN.POLYGON,
  143: CHAIN.MONAD, 146: CHAIN.SONIC, 169: CHAIN.MANTA, 196: CHAIN.XLAYER, 288: CHAIN.BOBA, 324: CHAIN.ERA, 360: CHAIN.SHAPE,
  480: CHAIN.WC, 747: CHAIN.FLOW, 988: CHAIN.STABLE, 999: CHAIN.HYPERLIQUID, 1088: CHAIN.METIS, 1135: CHAIN.LISK,
  1337: CHAIN.HYPERLIQUID, // HyperCore, booked with HyperEVM under hyperliquid
  1868: CHAIN.SONEIUM, 2020: CHAIN.RONIN, 2741: CHAIN.ABSTRACT, 2818: CHAIN.MORPH, 4217: CHAIN.TEMPO, 4326: CHAIN.MEGAETH,
  4663: CHAIN.ROBINHOOD, 5000: CHAIN.MANTLE, 5031: CHAIN.SOMNIA, 5042: CHAIN.ARC, 8453: CHAIN.BASE, 9745: CHAIN.PLASMA,
  33139: CHAIN.APECHAIN, 34443: CHAIN.MODE, 42018: CHAIN.MYTHOS, 42161: CHAIN.ARBITRUM, 42220: CHAIN.CELO, 43114: CHAIN.AVAX,
  48900: CHAIN.ZIRCUIT, 57073: CHAIN.INK, 59144: CHAIN.LINEA, 60808: CHAIN.BOB, 80094: CHAIN.BERACHAIN, 81457: CHAIN.BLAST,
  97477: CHAIN.DOMA, 98866: CHAIN.PLUME, 99901: CHAIN.ELYSIUM, 534352: CHAIN.SCROLL, 537724: CHAIN.RIPPLE, 685689: CHAIN.GENSYN, 747474: CHAIN.KATANA,
  3586256: CHAIN.ZK_LIGHTER, 5064014: CHAIN.ETHEREAL, 7777777: CHAIN.ZORA, 8253038: CHAIN.BITCOIN, 9286185: CHAIN.ECLIPSE, 224235520: CHAIN.TON,
  728126428: CHAIN.TRON, 792703809: CHAIN.SOLANA,
  // superseed (5330): deprecated; robinhood-lighter (548123634): no CHAIN key of its own
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const getRelayApiKey = () => {
  const apiKey = getEnv("RELAY_API_KEY");
  if (!apiKey) throw new Error("relay: RELAY_API_KEY is required");
  return apiKey;
};

export const getRelayPage = async (url: string, apiKey: string) => {
  for (let attempt = 0; ; attempt++) {
    // axios directly so the HTTP status is visible (httpGet drops it); dropped connections resolve to the Error
    const res = await axios.get(url, { headers: { "x-api-key": apiKey }, validateStatus: () => true }).catch((e) => e as Error);
    if (!(res instanceof Error) && res.status === 200) {
      if (!Array.isArray(res.data?.requests)) throw new Error("relay: unexpected API response");
      return res.data;
    }
    // rate limits, server errors and dropped connections are retried with backoff, anything else is a real failure
    const retryable = res instanceof Error || res.status === 429 || res.status >= 500;
    // rethrow only the message: axios errors carry the request headers, including the API key
    if (!retryable || attempt >= RETRY_DELAYS_MS.length)
      throw new Error(`relay: ${res instanceof Error ? res.message : `HTTP ${res.status} ${JSON.stringify(res.data)}`}`);
    await sleep(RETRY_DELAYS_MS[attempt]);
  }
};

type RelayAppFee = { recipient?: string | null; amountUsd?: string | null };
type RelayLeg = { inputCurrency?: { currency?: { chainId?: number }; amountUsd?: string }; outputCurrency?: { currency?: { chainId?: number }; amountUsd?: string } };
export type RelayAppFeeRequest = { fromChainId?: number; toChainId?: number; inUsd: number; outUsd: number; feeUsd: number };

// Filled requests in the window that quote or pay an app fee to feeRecipient, with the app fee paid to it. Relay's v3 API
// returns a request's referrer and app id only to the integrator that made it, but shows every app fee recipient, so an
// integrator's requests are found by scanning all filled requests with app fees (~4k an hour) for its fee wallet.
export const getRelayRequestsPayingAppFee = async (options: FetchOptions, feeRecipient: string): Promise<RelayAppFeeRequest[]> => {
  const apiKey = getRelayApiKey();
  const recipient = feeRecipient.toLowerCase();
  const toRecipient = (fees?: RelayAppFee[] | null) => (fees ?? []).filter((f) => f.recipient?.toLowerCase() === recipient);
  const slices: number[] = [];
  for (let from = options.startTimestamp; from < options.endTimestamp; from += 300) slices.push(from);

  const matches: RelayAppFeeRequest[] = [];
  const { errors } = await PromisePool.withConcurrency(12).for(slices).process(async (from) => {
    // the API's time bounds are inclusive
    const to = Math.min(from + 300, options.endTimestamp) - 1;
    let continuation: string | undefined;
    do {
      const page = await getRelayPage(`${RELAY_REQUESTS_API}?features=app_fees&status=success&startTimestamp=${from}&endTimestamp=${to}&limit=100&sortBy=createdAt&sortDirection=asc${continuation ? `&continuation=${encodeURIComponent(continuation)}` : ""}`, apiKey);
      for (const { data } of page.requests) {
        const paid = toRecipient(data?.appFees?.actual);
        if (!paid.length && !toRecipient(data?.appFees?.quoted).length) continue;
        const route: { origin?: RelayLeg; destination?: RelayLeg } | undefined = data?.route?.actual;
        const sent = route?.origin?.inputCurrency;
        const arrived = route?.destination?.outputCurrency ?? route?.origin?.outputCurrency;
        matches.push({
          fromChainId: sent?.currency?.chainId,
          toChainId: arrived?.currency?.chainId,
          inUsd: Number(sent?.amountUsd),
          outUsd: Number(arrived?.amountUsd),
          feeUsd: paid.reduce((sum, f) => sum + Number(f.amountUsd ?? 0), 0),
        });
      }
      continuation = page.continuation;
    } while (continuation);
  });
  if (errors.length) throw errors[0];
  return matches;
};
