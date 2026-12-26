import { PromisePool } from "@supercharge/promise-pool";
import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addAsset } from "../helpers/haystack";

// ALGORANGLE fee account published in the team listing: https://github.com/DefiLlama/dimension-adapters/pull/12467
const treasury = "G2LKV4EKTFFJMVPPMQ2E23DLD7SZ52LQ2GAROXRXKR7MNUE4SQ6EJICY4M";

// Source: ALGORANGLE games.rs and portfolio.rs round half up in base units.
// wallet/algo-tools.mjs swapGroup truncates each P2P fee and verifySwap requires
// exactly 1,000 microALGO per transaction. This is a group fingerprint, not revenue.
const gameDivisor = 100n; // 1%
const transferDivisor = 200n; // 0.5%, also used on each P2P leg
const p2pNetworkFee = 1000;
const pageSize = 1000; // Bound the size of each indexer response; follow continuation tokens.
const roundedFee = (amount: bigint, divisor: bigint) => (amount + divisor / 2n) / divisor;

const fees = {
  "Game deposits": "1% of gross ALGO deposited, rounded half up, in matching game payment groups.",
  "Portfolio transfers": "0.5% of ALGO sent, rounded half up, in matching portfolio payment groups.",
  "P2P settlement": "0.5% of each reciprocal transfer, rounded down separately in each asset.",
};
const revenue = {
  "Game Deposit Fees To Protocol": "External game deposit fees paid to the ALGORANGLE treasury.",
  "Portfolio Transfer Fees To Protocol": "External portfolio transfer fees paid to the ALGORANGLE treasury.",
  "P2P Settlement Fees To Protocol": "External P2P fees received by ALGORANGLE in each leg's asset.",
};
export const breakdownMethodology = { Fees: fees, UserFees: fees, Revenue: revenue, ProtocolRevenue: revenue };

type Tx = {
  id: string;
  sender: string;
  group?: string;
  note?: string;
  fee: number;
  "round-time": number;
  "confirmed-round": number;
  "intra-round-offset": number;
  "rekey-to"?: string;
  "payment-transaction"?: { receiver: string; amount: number | string; "close-remainder-to"?: string };
  "asset-transfer-transaction"?: { receiver: string; amount: number | string; "asset-id": number; sender?: string; "close-to"?: string };
};

async function* transactions(coverage: { round: number; pagesLeft: number }, params: Record<string, string | number>) {
  let next: string | undefined;
  const cursors = new Set<string>();
  const seen = new Set<string>();
  do {
    if (coverage.pagesLeft-- <= 0) throw new Error("Algorand scan budget exhausted; retry a smaller window");
    const page = await sdk.chains.algorand.lookupTransactions({ params: { ...params, limit: pageSize, next } });
    const head = page["current-round"];
    if (!Number.isSafeInteger(head) || head <= 0) throw new Error("Missing Algorand indexer height");
    coverage.round = Math.min(coverage.round, head);
    for (const tx of page.transactions as Tx[]) {
      if (!seen.has(tx.id)) yield tx;
      seen.add(tx.id);
    }
    next = page["next-token"];
    if (next && cursors.has(next)) throw new Error("Repeated Algorand indexer cursor");
    if (next) cursors.add(next);
  } while (next);
}

function leg(tx: Tx) {
  const pay = tx["payment-transaction"];
  const asa = tx["asset-transfer-transaction"];
  const move = pay ?? asa;
  if (!move || tx["rekey-to"] || pay?.["close-remainder-to"] || asa?.["close-to"] || asa?.sender) return;
  const raw = move.amount;
  if (typeof raw === "number" ? !Number.isSafeInteger(raw) : typeof raw !== "string" || !/^[0-9]{1,20}$/.test(raw)) return;
  const amount = BigInt(raw);
  if (amount <= 0n || amount > 0xffffffffffffffffn) return;
  return { from: tx.sender, to: move.receiver, asset: asa?.["asset-id"] ?? 0, amount,
    note: Buffer.from(tx.note ?? "", "base64").toString() };
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  // Shared across pagination and all workers. Never publish a truncated total.
  const hours = Math.max(1, Math.ceil((options.endTimestamp - options.startTimestamp) / 3600));
  const coverage = { round: Infinity, pagesLeft: 128 * hours };
  const iso = (sec: number) => new Date(sec * 1000).toISOString();
  // At most 12 range scans per hour, independent of the number of receipts.
  const ranges = new Map<number, Map<string, Tx[]>>();
  for await (const tx of transactions(coverage, {
    address: treasury, "address-role": "receiver",
    "after-time": iso(options.startTimestamp - 1), "before-time": iso(options.endTimestamp),
  })) {
    const t = tx["round-time"];
    const payment = leg(tx);
    if (!tx.group || t < options.startTimestamp || t >= options.endTimestamp || payment?.to !== treasury) continue;
    if (payment.note) {
      if (payment.asset || payment.from === treasury || !/^ALGORANGLE (games|portfolio) fee [a-f0-9-]{36}$/.test(payment.note)) continue;
    } else if (tx.fee !== p2pNetworkFee) continue;
    const bucket = Math.floor((t - options.startTimestamp) / 300);
    if (!ranges.has(bucket)) ranges.set(bucket, new Map());
    const candidates = ranges.get(bucket)!;
    if (!candidates.has(tx.group)) candidates.set(tx.group, []);
    candidates.get(tx.group)!.push(tx);
  }

  // A note-free P2P group always pays two different assets. Ignore isolated deposits.
  const { errors } = await PromisePool.withConcurrency(3).for([...ranges.values()]).process(async candidates => {
    const groups = new Map<string, Tx[]>();
    let first = Infinity, last = 0;
    for (const [id, receipts] of candidates) {
      if (!receipts.some(tx => tx.note) && new Set(receipts.map(tx => leg(tx)!.asset)).size < 2) continue;
      const round = receipts[0]["confirmed-round"];
      if (!Number.isSafeInteger(round) || round <= 0) throw new Error("Missing Algorand receipt round");
      first = Math.min(first, round);
      last = Math.max(last, round);
      groups.set(id, []);
    }
    if (!groups.size) return;
    for await (const tx of transactions(coverage, { "min-round": first, "max-round": last })) {
      if (tx.group) groups.get(tx.group)?.push(tx);
    }
    for (const [id, group] of groups) {
      if (!candidates.get(id)!.every(receipt => group.some(tx => tx.id === receipt.id)))
        throw new Error("Missing Algorand group receipts");
      countGroup(group);
    }
  });
  if (errors.length) throw errors[0];

  function countGroup(group: Tx[]) {
    group.sort((a, b) => a["intra-round-offset"] - b["intra-round-offset"]);
    const [a, b, c, d] = group.map(leg);
    if (!a || !b || a.from === a.to) return;
    if (group.length === 2 && !a.asset && !b.asset && a.from === b.from && b.to === treasury) {
      const match = /^ALGORANGLE (games|portfolio) fee ([a-f0-9-]{36})$/i.exec(b.note);
      if (!match) return;
      const games = match[1] === "games";
      if (a.note !== "ALGORANGLE " + (games ? "games" : "portfolio transfer") + " " + match[2]) return;
      if (games && a.to !== treasury && a.from !== treasury) return;
      // A withdrawal's retained fee is a self-payment. Exclude it from realized external receipts.
      if (b.from === treasury) return;
      const expected = games ? roundedFee(a.amount + b.amount, gameDivisor) : roundedFee(a.amount, transferDivisor);
      if (b.amount !== expected) return;
      addAsset(dailyFees, 0, b.amount, games ? "Game deposits" : "Portfolio transfers");
      addAsset(dailyRevenue, 0, b.amount, games ? "Game Deposit Fees To Protocol" : "Portfolio Transfer Fees To Protocol");
      return;
    }
    if (group.length !== 4 || !c || !d || group.some(tx => tx.note || tx.fee !== p2pNetworkFee)) return;
    if (a.from !== b.to || b.from !== a.to || a.asset === b.asset) return;
    if (c.to !== treasury || d.to !== treasury || c.from !== a.from || d.from !== b.from) return;
    if (a.asset !== c.asset || b.asset !== d.asset || c.amount !== a.amount / transferDivisor || d.amount !== b.amount / transferDivisor) return;
    for (const fee of [c, d]) {
      if (fee.from === treasury) continue;
      addAsset(dailyFees, fee.asset, fee.amount, "P2P settlement");
      addAsset(dailyRevenue, fee.asset, fee.amount, "P2P Settlement Fees To Protocol");
    }
  }
  // Check the lowest reported indexer watermark, even for empty windows.
  const head = await sdk.chains.algorand.getBlock({ round: coverage.round });
  if (!Number.isSafeInteger(head.timestamp) || head.timestamp < options.endTimestamp)
    throw new Error("Algorand indexer has not covered the full window; retry later");

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ALGORAND],
  start: "2026-12-12",
  fetch,
  breakdownMethodology,
  methodology: {
    Fees: "Estimated external fees from pattern-matched Algorand treasury receipts. Payment notes and group structure do not prove app participation. Rates: 1% on game deposits, 0.5% on portfolio ALGO transfers and 0.5% per P2P leg. Excludes withdrawals retained internally, principal, bets, network fees and third-party fees.",
    Revenue: "The pattern-matched fee is paid directly to the ALGORANGLE fee account.",
    ProtocolRevenue: "All measured service fees accrue to ALGORANGLE.",
  },
};
export default adapter;
