// One Repay payment beside a Borrow order. Each order is applied in its own transaction.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@defillama/sdk";
import { account, appliedPayment } from "./service";
import pools from "./pools.json";
const cardano = sdk.chains.cardano;
const pool = pools.find((p) => p.auth && p.vault && p.feeAddress)!;
const [hash, index] = pool.poolId.split(":");
const ref = "d8799f5820" + hash + Number(index).toString(16).padStart(2, "0") + "ff";
const borrow = "d87b9f" + ref + "00000000000000ff", repay = "d87c9f" + ref + "00000000ff";
const H = "c1".repeat(32), R = "c2".repeat(32), B = "c3".repeat(32);
const out = (address: string, output_index: number, inline_datum: string | null = null, extra = {}) => ({ address, tx_hash: H, output_index, inline_datum, block: "", reference_script_hash: null, collateral: false, reference: false, data_hash: null, amount: [{ unit: "lovelace", quantity: "1000000" }], ...extra });
const nft = out(pool.address, 0, null, { amount: [{ unit: pool.nft, quantity: "1" }] });
const r = out(pool.orderAddress, 0, repay), b = out(pool.orderAddress, 2, borrow);
const txs: Record<string, any> = {
  [H]: { hash: H, inputs: [], outputs: [r, out(account, 1), b] },
  [R]: { hash: R, inputs: [nft, r], outputs: [nft] },
  [B]: { hash: B, inputs: [nft, b], outputs: [nft] },
};
const mock = (t: any) => {
  for (const [k, value] of Object.entries({
    getTxUtxos: async ({ txHash }: { txHash: string }) => txs[txHash],
    getTxMetadata: async () => [{ label: "674", json_metadata: { data: { type: "Repay", poolId: pool.poolId } } }],
  })) {
    const old = Object.getOwnPropertyDescriptor(cardano, k)!;
    Object.defineProperty(cardano, k, { configurable: true, value });
    t.after(() => { Object.defineProperty(cardano, k, old); });
  }
};
test("the repayment day counts the fee", async t => { mock(t); assert.equal((await appliedPayment(txs[R], r as never))?.service, 1000000n); });
test("the sibling borrow's day does not fail", async t => { mock(t); assert.equal(await appliedPayment(txs[B], b as never), undefined); });

test("a mismatched label without a matching sibling still refuses", async t => {
  mock(t);
  const parent = txs[H];
  const next = "c4".repeat(32), spent = "c5".repeat(32);
  const lone = {...b, tx_hash:next};
  txs[next] = {...parent, hash:next, outputs:[lone, {...out(account,1),tx_hash:next}]};
  txs[spent] = {...txs[B], hash:spent, inputs:[nft,lone]};
  await assert.rejects(appliedPayment(txs[spent], lone as never), /metadata mismatch/);
});

test("an applied borrow cannot silently discard a payment labelled for an unproven repayment", async t => {
  mock(t);
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args.join(" ")));
  // The same immutable parent is observed whether the other order is pending,
  // eventually cancelled, or applied in a different window.
  assert.equal(await appliedPayment(txs[B], b as never), undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /unresolved service payment/);
  assert.ok(warnings[0].includes(H + ":1"));
  assert.ok(warnings[0].includes(H + ":0"));
  assert.ok(warnings[0].includes(H + ":2"));
  assert.equal((await appliedPayment(txs[R], r as never))?.service, 1000000n);
  assert.equal(warnings.length, 1);
});

for (const [id, name, payments, reason] of [
  ["c6", "two candidate payments", [out(account, 1), out(account, 3)], /metadata mismatch/],
  ["c7", "a payment below the minimum", [out(account, 1, null, {
    amount: [{ unit: "lovelace", quantity: "999999" }],
  })], /unverified service output/],
] as const) {
  test(`an unresolved sibling with ${name} refuses instead of warning`, async t => {
    mock(t);
    // Give every immutable fixture a different hash, including in the history cache.
    const hash = id.repeat(32), spent = "cc".repeat(31) + id;
    const borrowed = { ...b, tx_hash: hash };
    txs[hash] = { hash, inputs: [], outputs: [r, ...payments, b]
      .map(o => ({ ...o, tx_hash: hash })).sort((x, y) => x.output_index - y.output_index) };
    txs[spent] = { ...txs[B], hash: spent, inputs: [nft, borrowed] };
    await assert.rejects(appliedPayment(txs[spent], borrowed as never), reason);
  });
}
