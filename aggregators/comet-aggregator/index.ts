import PromisePool from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import {
  getSignaturesForAddress,
  getSlotAtTimestamp,
  getTransaction,
  solanaRpc,
} from "../../helpers/solana";

// Comet Aggregator on-chain Pinocchio CPI router on Solana mainnet-beta
// Deployed 2026-12-24 (tx 3mWvB8nQ3kMokrMmamNSHhzpv8E5ZyUc7UJdbvCAkT9DpsBmp6M6wL4SZLG87HxrLHRbvysfgynJpYeMPcD8mi3y)
const COMET_ROUTER_PROGRAM = "CMTnaDZdQPigs71reh9p8CuD1vjCPi7VtXQnBVbUHm6J";

// Short-lived in-process cache of the newest signature page so running 24 consecutive hourly
// slices in `testAdapter` doesn't hammer the Solana RPC with 24 identical calls.
let latestPageCache: { fetchedAt: number; promise: Promise<any[]> } | undefined;

const getLatestPage = (): Promise<any[]> => {
  const now = Date.now();
  if (!latestPageCache || now - latestPageCache.fetchedAt > 60_000) {
    latestPageCache = {
      fetchedAt: now,
      promise: getSignaturesForAddress({
        address: COMET_ROUTER_PROGRAM,
        limit: 1000,
      }),
    };
  }
  return latestPageCache.promise;
};

// Fetch finalized non-errored signatures in [fromTimestamp, toTimestamp).
// Checks the newest page first (1 RPC call for live hourly runs), and only uses
// `getSlotAtTimestamp` to jump back when >1000 txs have occurred since `toTimestamp`.
const routerSignatures = async (
  fromTimestamp: number,
  toTimestamp: number,
): Promise<string[]> => {
  const signatures: string[] = [];
  const collectPage = (page: any[]): boolean => {
    for (const s of page) {
      if (
        !s.err &&
        s.blockTime != null &&
        s.blockTime >= fromTimestamp &&
        s.blockTime < toTimestamp
      ) {
        signatures.push(s.signature);
      }
    }
    const oldest = page[page.length - 1];
    return (
      page.length < 1000 ||
      (oldest?.blockTime != null && oldest.blockTime < fromTimestamp)
    );
  };

  const firstPage = await getLatestPage();
  if (!firstPage.length || collectPage(firstPage)) {
    return signatures;
  }

  let before: string | undefined = firstPage[firstPage.length - 1].signature;
  const oldestFirst = firstPage[firstPage.length - 1];
  if (oldestFirst.blockTime != null && oldestFirst.blockTime > toTimestamp) {
    const anchorSlot = await getSlotAtTimestamp(toTimestamp + 60);
    const blocks: number[] = await solanaRpc("getBlocks", [
      anchorSlot,
      anchorSlot + 100,
    ]);
    if (blocks.length > 0) {
      const block = await solanaRpc("getBlock", [
        blocks[0],
        {
          transactionDetails: "signatures",
          rewards: false,
          maxSupportedTransactionVersion: 1,
        },
      ]);
      if (block?.signatures?.[0]) before = block.signatures[0];
    }
  }

  while (true) {
    const page = await getSignaturesForAddress({
      address: COMET_ROUTER_PROGRAM,
      limit: 1000,
      before,
    });
    if (!page.length || collectPage(page)) break;
    before = page[page.length - 1].signature;
  }
  return signatures;
};

interface RouterTransfer {
  source: string;
  destination: string;
  mint: string;
  amount: string;
  isUserOut: boolean;
}

const addRouteVolume = async (
  signature: string,
  dailyVolume: FetchOptions["createBalances"] extends () => infer B ? B : any,
): Promise<void> => {
  const tx = await getTransaction({
    signature,
    encoding: "jsonParsed",
    maxSupportedTransactionVersion: 1,
  });
  if (!tx?.meta) {
    throw new Error(`comet-aggregator: no Solana transaction ${signature}`);
  }
  if (tx.meta.err) return;

  const { accountKeys, instructions } = tx.transaction.message;
  const signers = new Set<string>();
  const keyAt = (idx: number): string => {
    const k = accountKeys[idx];
    return typeof k === "string" ? k : k.pubkey;
  };
  for (const k of accountKeys) {
    if (typeof k !== "string" && k.signer) signers.add(k.pubkey);
  }

  const mints: Record<string, string> = {};
  for (const bal of [
    ...(tx.meta.preTokenBalances ?? []),
    ...(tx.meta.postTokenBalances ?? []),
  ]) {
    if (bal.mint) mints[keyAt(bal.accountIndex)] = bal.mint;
  }

  const transfers: RouterTransfer[] = [];
  const innerList = tx.meta.innerInstructions ?? [];

  instructions.forEach((ix: any, index: number) => {
    if (ix.programId !== COMET_ROUTER_PROGRAM) return;
    const inner = innerList.find((i: any) => i.index === index)?.instructions ?? [];
    for (const call of inner) {
      if (call.program !== "spl-token" && call.program !== "spl-token-2022") {
        continue;
      }
      const parsed = call.parsed;
      if (!parsed || (parsed.type !== "transfer" && parsed.type !== "transferChecked")) {
        continue;
      }
      const info = parsed.info;
      const source: string | undefined = info?.source;
      const destination: string | undefined = info?.destination;
      const authority: string | undefined = info?.authority ?? info?.multisigAuthority;
      const amount: string | undefined =
        parsed.type === "transferChecked" ? info?.tokenAmount?.amount : info?.amount;
      const mint: string | undefined =
        info?.mint ?? (source ? mints[source] : undefined) ?? (destination ? mints[destination] : undefined);

      if (!source || !destination || !amount || !mint) continue;
      transfers.push({
        source,
        destination,
        mint,
        amount,
        isUserOut: Boolean(authority && signers.has(authority)),
      });
    }
  });

  if (!transfers.length) return;

  // Exclude same-pool round-trips: if the same pair of token accounts moves funds in both
  // directions inside one transaction (buying from a pool vault and immediately selling back
  // into the same vault), that only cycles the pool's spread rather than genuine user volume.
  const directedEdges = new Set<string>();
  for (const t of transfers) {
    if (directedEdges.has(`${t.destination}:${t.source}`)) return;
    directedEdges.add(`${t.source}:${t.destination}`);
  }

  // Value each routed transaction once on the entry mint (first outgoing signer-authorized
  // transfer). Summing outgoing transfers of that mint before any return of the same mint
  // counts parallel split legs in full while skipping intermediate multi-hop legs.
  let entryMint: string | undefined;
  for (const t of transfers) {
    if (!entryMint) {
      if (!t.isUserOut) continue;
      entryMint = t.mint;
      dailyVolume.add(entryMint, t.amount);
    } else if (t.isUserOut && t.mint === entryMint) {
      dailyVolume.add(entryMint, t.amount);
    } else if (!t.isUserOut && t.mint === entryMint) {
      break;
    }
  }
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const signatures = await routerSignatures(
    options.fromTimestamp,
    options.toTimestamp,
  );
  const { errors } = await PromisePool.withConcurrency(2)
    .for(signatures)
    .process((signature) => addRouteVolume(signature, dailyVolume));
  if (errors.length) throw errors[0];
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-24",
  methodology: {
    Volume:
      "USD volume of swaps routed through the Comet Aggregator on-chain router program (CMTnaDZdQPigs71reh9p8CuD1vjCPi7VtXQnBVbUHm6J) on Solana. Each routed transaction is counted once on its entry token (summing parallel split legs while excluding intermediate multi-hop legs and same-pool round-trips).",
  },
};

export default adapter;
