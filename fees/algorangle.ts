import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addAsset } from "../helpers/haystack";

const treasury = "G2LKV4EKTFFJMVPPMQ2E23DLD7SZ52LQ2GAROXRXKR7MNUE4SQ6EJICY4M";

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
  "payment-transaction"?: { receiver: string; amount: number; "close-remainder-to"?: string };
  "asset-transfer-transaction"?: { receiver: string; amount: number; "asset-id": number; sender?: string; "close-to"?: string };
};

async function* transactions(params: Record<string, string | number>) {
  let next: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await sdk.chains.algorand.lookupTransactions({ params: { ...params, limit: 1000, next } });
    for (const tx of page.transactions as Tx[]) {
      if (!seen.has(tx.id)) yield tx;
      seen.add(tx.id);
    }
    next = page.transactions.length ? page["next-token"] : undefined;
  } while (next);
}

function leg(tx: Tx) {
  const pay = tx["payment-transaction"];
  const asa = tx["asset-transfer-transaction"];
  const move = pay ?? asa;
  if (!move || tx["rekey-to"] || pay?.["close-remainder-to"] || asa?.["close-to"] || asa?.sender) return;
  if (!Number.isSafeInteger(move.amount) || move.amount <= 0) return;
  return { from: tx.sender, to: move.receiver, asset: asa?.["asset-id"] ?? 0, amount: BigInt(move.amount),
    note: Buffer.from(tx.note ?? "", "base64").toString() };
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const iso = (sec: number) => new Date(sec * 1000).toISOString();
  const rounds = new Map<number, Set<string>>();
  for await (const tx of transactions({
    address: treasury, "address-role": "receiver",
    "after-time": iso(options.startTimestamp - 1), "before-time": iso(options.endTimestamp),
  })) {
    const t = tx["round-time"];
    const payment = leg(tx);
    if (!tx.group || t < options.startTimestamp || t >= options.endTimestamp || payment?.to !== treasury) continue;
    if (payment.from === treasury && payment.note) continue;
    if (payment.note && !/^ALGORANGLE (games|portfolio) fee /.test(payment.note)) continue;
    const round = tx["confirmed-round"];
    if (!rounds.has(round)) rounds.set(round, new Set());
    rounds.get(round)!.add(tx.group);
  }

  // Verify the whole atomic group. A treasury deposit alone is never revenue.
  for (const [round, ids] of rounds) {
    const groups = new Map<string, Tx[]>();
    for await (const tx of transactions({ round })) {
      if (!tx.group || !ids.has(tx.group)) continue;
      if (!groups.has(tx.group)) groups.set(tx.group, []);
      groups.get(tx.group)!.push(tx);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => a["intra-round-offset"] - b["intra-round-offset"]);
      const [a, b, c, d] = group.map(leg);
      if (!a || !b || a.from === a.to) continue;
      if (group.length === 2 && !a.asset && !b.asset && a.from === b.from && b.to === treasury) {
        const match = /^ALGORANGLE (games|portfolio) fee ([a-f0-9-]{36})$/i.exec(b.note);
        if (!match) continue;
        const games = match[1] === "games";
        if (a.note !== "ALGORANGLE " + (games ? "games" : "portfolio transfer") + " " + match[2]) continue;
        if (games && a.to !== treasury && a.from !== treasury) continue;
        // A withdrawal's retained fee is a self-payment. Exclude it from realized external receipts.
        if (b.from === treasury) continue;
        const expected = games ? (a.amount + b.amount + 50n) / 100n : (a.amount + 100n) / 200n;
        if (b.amount === expected) addAsset(dailyFees, 0, b.amount, games ? "Game deposits" : "Portfolio transfers");
      }
      if (group.length !== 4 || !c || !d || group.some(tx => tx.note || tx.fee !== 1000)) continue;
      if (a.from !== b.to || b.from !== a.to || a.asset === b.asset) continue;
      if (c.to !== treasury || d.to !== treasury || c.from !== a.from || d.from !== b.from) continue;
      if (a.asset !== c.asset || b.asset !== d.asset || c.amount !== a.amount / 200n || d.amount !== b.amount / 200n) continue;
      for (const fee of [c, d]) if (fee.from !== treasury) addAsset(dailyFees, fee.asset, fee.amount, "P2P settlement");
    }
  }
  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ALGORAND],
  start: "2026-12-12",
  fetch,
  methodology: {
    Fees: "External service fees in verified Algorand atomic groups: 1% on game deposits, 0.5% on portfolio ALGO transfers and 0.5% per P2P leg. Excludes withdrawals retained internally, principal, bets, network fees and third-party fees.",
    Revenue: "The service fee is paid directly to the ALGORANGLE fee account.",
    ProtocolRevenue: "All measured service fees accrue to ALGORANGLE.",
  },
};
export default adapter;
