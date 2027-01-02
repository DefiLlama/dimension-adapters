// Tron REST helpers (not RPC): paging over Tronscan's `/api/transfer/trx` (`sdk.chains.tron` only provides
// the endpoint, `TRONSCAN_API`) and over TronGrid's contract events.
import * as sdk from "@defillama/sdk";
import { fetchURLAutoHandleRateLimit, httpGet } from "../utils/fetchURL";
import { sleep } from "../utils/utils";
import { getEnv } from "./env";
const plimit = require('p-limit');

// Tronscan rate limits aggressively, keep the transfer walks sequential across adapters.
const limits = plimit(1);
const PAGE_LIMIT = 50;

export interface TronscanTrxTransfer {
    amount: string;
    block_timestamp: number;
    from: string;
    to: string;
    revert?: number;
    contract_ret?: string;
    [key: string]: any;
}

interface TronscanTransferResponse {
    data: TronscanTrxTransfer[];
    page_size: number;
    Error?: string;
}

async function fetchTrxTransferPage(params: {
    address: string;
    fromTimestamp: number;
    endTimestamp: number;
    start: number;
    direction?: "1" | "2";
}): Promise<TronscanTransferResponse> {
    const url = new URL(`${sdk.chains.tron.getTronscanEndpoint()}/api/transfer/trx`);
    const queryParams = {
        address: params.address,
        start: params.start.toString(),
        limit: PAGE_LIMIT.toString(),
        direction: params.direction ?? "2",
        reverse: "false",
        // FetchOptions timestamps are in seconds; Tronscan expects milliseconds.
        start_timestamp: (params.fromTimestamp * 1000).toString(),
        end_timestamp: (params.endTimestamp * 1000).toString(),
    };

    Object.entries(queryParams).forEach(([key, value]) =>
        url.searchParams.append(key, value)
    );

    const apiKey = getEnv("TRONSCAN_API_KEY");
    if (!apiKey) throw new Error("TRONSCAN_API_KEY is not set");
    const headers = { "TRON-PRO-API-KEY": apiKey };
    return limits(() => httpGet(url.toString(), { headers }));
}

// Fetch TRX transfers for `address` between the two timestamps (seconds), walking every Tronscan
// `/api/transfer/trx` page. direction: "1" = outgoing, "2" = incoming.
export async function getTronscanTrxTransfers({
    address,
    fromTimestamp,
    endTimestamp,
    direction = "2",
}: {
    address: string;
    fromTimestamp: number;
    endTimestamp: number;
    direction?: "1" | "2";
}): Promise<TronscanTrxTransfer[]> {
    let start = 0;
    const transfers: TronscanTrxTransfer[] = [];

    while (true) {
        const response = await fetchTrxTransferPage({ address, fromTimestamp, endTimestamp, start, direction });
        if (response?.Error) throw new Error(`Tronscan error: ${response.Error}`);

        if (response?.page_size === 0) break;
        if (!response?.data?.length) break;

        transfers.push(...response.data);

        if (response?.page_size < PAGE_LIMIT) break;
        start += PAGE_LIMIT;
        if (start >= 10_000) throw new Error(`Tronscan transfer pagination exceeded 10,000 rows for ${address}`);
    }

    return transfers;
}

// Sum of TRX (in TRX, not SUN) received by `address` between the two timestamps (seconds), walking
// every Tronscan `/api/transfer/trx` page. Transfers sent by an address in `excludeFrom` are skipped.
export async function sumTronscanTrxTransfers({ address, fromTimestamp, endTimestamp, excludeFrom = [] }: { address: string; fromTimestamp: number; endTimestamp: number; excludeFrom?: string[] }): Promise<number> {
    const transfers = await getTronscanTrxTransfers({ address, fromTimestamp, endTimestamp, direction: "2" });
    return transfers.reduce(
        (acc, tx) => excludeFrom.includes(tx?.from) ? acc : acc + Number(tx?.amount || 0) / 1_000_000,
        0
    );
}

const TRONGRID_PAGE_SIZE = 200;
const TRONGRID_PAGES_MAX = 200;
// Public TronGrid answers 429 for longer than the default 3 tries, 5 s apart.
const TRONGRID_TRIES = 12;
// Pause to keep between two TronGrid requests.
export const TRONGRID_DELAY_MS = 2500;

export interface TronGridEvent {
    event_name: string;
    contract_address: string;
    transaction_id: string;
    block_timestamp: number; // milliseconds
    result: Record<string, string>; // event arguments by name, numbers as decimal strings
}

/**
 * Fetches all events of one kind that a contract emitted in the window, walking every TronGrid page.
 * @param contract base58 address
 * @param fromTimestamp first second of the window, included
 * @param toTimestamp last second of the window, included
 * @returns the events, oldest first
 */
export async function getTronGridEvents(contract: string, eventName: string, fromTimestamp: number, toTimestamp: number): Promise<TronGridEvent[]> {
    const events: TronGridEvent[] = [];
    let fingerprint: string | undefined;
    for (let page = 0; page < TRONGRID_PAGES_MAX; page++) {
        const params = [
            `event_name=${eventName}`,
            `min_block_timestamp=${fromTimestamp * 1000}`,
            // toTimestamp is the last second of the window: take that second whole
            `max_block_timestamp=${toTimestamp * 1000 + 999}`,
            "order_by=block_timestamp,asc",
            `limit=${TRONGRID_PAGE_SIZE}`,
        ];
        if (fingerprint) params.push(`fingerprint=${fingerprint}`);
        const res = await fetchURLAutoHandleRateLimit(`https://api.trongrid.io/v1/contracts/${contract}/events?${params.join("&")}`, TRONGRID_TRIES);
        if (res?.success !== true || !Array.isArray(res.data)) throw new Error(`TronGrid ${eventName} request failed on ${contract}`);
        events.push(...res.data);
        fingerprint = res.meta?.fingerprint;
        if (!fingerprint || res.data.length === 0) return events;
        await sleep(TRONGRID_DELAY_MS);
    }
    throw new Error(`TronGrid: more than ${TRONGRID_PAGES_MAX} pages of ${eventName} on ${contract}`);
}
