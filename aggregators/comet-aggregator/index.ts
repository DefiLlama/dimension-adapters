import PromisePool from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import {
  getSignaturesForAddress,
  getSlotAtTimestamp,
  getTransaction,
  solanaRpc,
} from "../../helpers/solana";

// Comet Aggregator on-chain Pinocchio CPI router on Solana mainnet-beta (deployed 2026-12-24)
const COMET_ROUTER_PROGRAM = "CMTnaDZdQPigs71reh9p8CuD1vjCPi7VtXQnBVbUHm6J";

// Comet Aggregator on-chain Pinocchio metrics program attached to Comet-routed swaps (deployed 2026-11-18)
const COMET_METRICS_PROGRAM = "EqMyHzicoEJkH7UhYpfbZd6Y1xJ2ESeYp1ieghCMo9BQ";

// Transactions invoking any of these programs at top-level or via CPI are excluded in full:
// - Lending / flash-loan programs (so borrowed swap legs in flash-loan round trips are never counted)
// - Jupiter v4 / v6 (already counted under Jupiter's own DefiLlama listing)
const EXCLUDED_TX_PROGRAMS = new Set<string>([
  "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD", // Kamino Lending
  "So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo", // Solend / Save
  "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA", // Marginfi
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter v6
  "JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB", // Jupiter v4
]);

// Non-DEX utility programs excluded when scanning top-level instructions of
// unwrapped swaps tagged by COMET_METRICS_PROGRAM so account setup transfers
// are never mistaken for swap legs.
const NON_DEX_PROGRAMS = new Set<string>([
  "11111111111111111111111111111111", // System Program
  "ComputeBudget111111111111111111111111111111", // Compute Budget
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", // Associated Token Program
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", // SPL Token
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", // Memo v2
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo", // Memo v1
  ...EXCLUDED_TX_PROGRAMS,
  COMET_METRICS_PROGRAM,
]);

// Short-lived per-address cache of the newest signature page so running 24 consecutive hourly
// slices in `testAdapter` doesn't hit Solana RPC rate limits with identical calls.
const latestPageCache = new Map<string, { fetchedAt: number; promise: Promise<any[]> }>();

const getLatestPage = (address: string): Promise<any[]> => {
  const now = Date.now();
  const cached = latestPageCache.get(address);
  if (cached && now - cached.fetchedAt <= 60_000) {
    return cached.promise;
  }
  const promise = getSignaturesForAddress({ address, limit: 1000 });
  latestPageCache.set(address, { fetchedAt: now, promise });
  return promise;
};

// Fetch finalized non-errored signatures for `address` in [fromTimestamp, endTimestamp).
// Checks the newest page first (1 RPC call for live hourly runs), and only uses
// `getSlotAtTimestamp` to jump back when >1000 txs have occurred since `endTimestamp`.
const addressSignatures = async (
  address: string,
  fromTimestamp: number,
  endTimestamp: number,
): Promise<string[]> => {
  const signatures: string[] = [];
  const collectPage = (page: any[]): boolean => {
    for (const s of page) {
      if (
        !s.err &&
        s.blockTime != null &&
        s.blockTime >= fromTimestamp &&
        s.blockTime < endTimestamp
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

  const firstPage = await getLatestPage(address);
  if (!firstPage.length || collectPage(firstPage)) {
    return signatures;
  }

  let before: string | undefined = firstPage[firstPage.length - 1].signature;
  const oldestFirst = firstPage[firstPage.length - 1];
  if (oldestFirst.blockTime != null && oldestFirst.blockTime > endTimestamp) {
    const anchorSlot = await getSlotAtTimestamp(endTimestamp + 60);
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
      address,
      limit: 1000,
      before,
    });
    if (!page.length || collectPage(page)) break;
    before = page[page.length - 1].signature;
  }
  return signatures;
};

interface SwapTransfer {
  source: string;
  destination: string;
  mint: string;
  amount: bigint;
  isUserOut: boolean;
}

const txInvokesExcludedProgram = (
  instructions: any[],
  innerList: any[],
): boolean => {
  for (const ix of instructions) {
    if (ix?.programId && EXCLUDED_TX_PROGRAMS.has(ix.programId)) {
      return true;
    }
  }
  for (const group of innerList) {
    for (const call of group?.instructions ?? []) {
      if (call?.programId && EXCLUDED_TX_PROGRAMS.has(call.programId)) {
        return true;
      }
    }
  }
  return false;
};

const addSwapVolume = async (
  signature: string,
  dailyVolume: FetchOptions["createBalances"] extends () => infer B ? B : any,
): Promise<void> => {
  const tx = await getTransaction({
    signature,
    encoding: "jsonParsed",
    maxSupportedTransactionVersion: 1,
  });
  if (!tx?.meta || !Array.isArray(tx.meta.innerInstructions)) {
    throw new Error(
      `comet-aggregator: incomplete Solana transaction metadata for ${signature}`,
    );
  }
  if (tx.meta.err) return;

  const { accountKeys, instructions } = tx.transaction.message;
  const innerList = tx.meta.innerInstructions;

  // Drop the entire transaction if it invokes any flash-loan/lending program or Jupiter v4/v6
  // (either at top-level or via CPI), so borrowed round-trip legs and Jupiter-routed volume
  // are never counted.
  if (txInvokesExcludedProgram(instructions, innerList)) return;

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

  // Prefer CPI transfers inside COMET_ROUTER_PROGRAM when present; for unwrapped swaps
  // tagged by COMET_METRICS_PROGRAM, derive volume from the actual inner SPL Token /
  // Token-2022 transfers of the swap instructions (never from unverified metrics args).
  const usesRouter = instructions.some(
    (ix: any) => ix.programId === COMET_ROUTER_PROGRAM,
  );
  const transfers: SwapTransfer[] = [];

  instructions.forEach((ix: any, index: number) => {
    if (usesRouter) {
      if (ix.programId !== COMET_ROUTER_PROGRAM) return;
    } else if (!ix.programId || NON_DEX_PROGRAMS.has(ix.programId)) {
      return;
    }
    const inner = innerList.find((i: any) => i.index === index)?.instructions ?? [];
    for (const call of inner) {
      if (call.program !== "spl-token" && call.program !== "spl-token-2022") {
        continue;
      }
      const parsed = call.parsed;
      if (
        !parsed ||
        (parsed.type !== "transfer" && parsed.type !== "transferChecked")
      ) {
        continue;
      }
      const info = parsed.info;
      const source: string | undefined = info?.source;
      const destination: string | undefined = info?.destination;
      const authority: string | undefined =
        info?.authority ?? info?.multisigAuthority;
      const amountRaw: string | undefined =
        parsed.type === "transferChecked"
          ? info?.tokenAmount?.amount
          : info?.amount;
      const mint: string | undefined =
        info?.mint ??
        (source ? mints[source] : undefined) ??
        (destination ? mints[destination] : undefined);

      if (!source || !destination || !amountRaw || !mint) continue;
      let amount: bigint;
      try {
        amount = BigInt(amountRaw);
      } catch {
        continue;
      }
      if (amount <= 0n) continue;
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

  // Reject same-pool reverse-edge round-trips before accumulating any volume,
  // while allowing parallel split legs across distinct pools.
  const seenEdges = new Set<string>();
  for (const t of transfers) {
    if (seenEdges.has(`${t.destination}->${t.source}`)) {
      return;
    }
    seenEdges.add(`${t.source}->${t.destination}`);
  }

  // Value each routed transaction once on the entry mint (first outgoing signer-authorized
  // transfer). Sum parallel split legs of that mint before any return of the same mint,
  // and reject cross-pool round-trips that return the entry mint in the same transaction.
  let entryMint: string | undefined;
  let totalEntryOut = 0n;
  let returnedEntry = 0n;
  let seenEntryReturn = false;
  let hasOtherOutputMint = false;

  for (const t of transfers) {
    if (!entryMint) {
      if (!t.isUserOut) continue;
      entryMint = t.mint;
      totalEntryOut += t.amount;
      continue;
    }
    if (!t.isUserOut && t.mint !== entryMint) {
      hasOtherOutputMint = true;
    }
    if (!seenEntryReturn && t.isUserOut && t.mint === entryMint) {
      totalEntryOut += t.amount;
    } else if (!t.isUserOut && t.mint === entryMint) {
      seenEntryReturn = true;
      returnedEntry += t.amount;
    }
  }

  if (!entryMint || totalEntryOut <= 0n) return;
  // Drop round-trips (no distinct output mint received, or >=50% of entry mint returned)
  if (returnedEntry > 0n && (!hasOtherOutputMint || returnedEntry * 2n >= totalEntryOut)) {
    return;
  }

  const netEntryOut = totalEntryOut - returnedEntry;
  if (netEntryOut <= 0n) return;
  dailyVolume.add(entryMint, netEntryOut.toString());
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const routerSigs = await addressSignatures(
    COMET_ROUTER_PROGRAM,
    options.startTimestamp,
    options.endTimestamp,
  );
  const metricsSigs = await addressSignatures(
    COMET_METRICS_PROGRAM,
    options.startTimestamp,
    options.endTimestamp,
  );

  const uniqueSignatures = Array.from(new Set([...routerSigs, ...metricsSigs]));
  const { errors } = await PromisePool.withConcurrency(2)
    .for(uniqueSignatures)
    .process((signature) => addSwapVolume(signature, dailyVolume));
  if (errors.length) throw errors[0];
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-18",
  methodology: {
    Volume:
      "USD volume of swaps routed by Comet Aggregator on Solana via its on-chain CPI router (CMTnaDZdQPigs71reh9p8CuD1vjCPi7VtXQnBVbUHm6J) and metrics program (EqMyHzicoEJkH7UhYpfbZd6Y1xJ2ESeYp1ieghCMo9BQ). Volume is derived from verified on-chain SPL Token / Token-2022 inner transfers of each swap, deduplicated by transaction signature and counted once on the entry token (summing parallel split legs while skipping intermediate multi-hop legs). Excludes transactions invoking lending/flash-loan programs (Kamino Lending, Solend/Save, Marginfi), Jupiter v4/v6 (already counted under Jupiter's listing), same-pool reverse-edge round-trips, and cross-pool round-trips returning the entry token.",
  },
};

export default adapter;
