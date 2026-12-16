// Forged public outputs. Nothing here needs the pool to apply an order.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as sdk from "@defillama/sdk";
import { account, serviceFee } from "./service";
import pools from "./pools.json";
const cardano = sdk.chains.cardano;
const pool = pools.find((p) => p.auth && p.vault && p.feeAddress)!;
const [hash, index] = pool.poolId.split(":");
const ref = "d8799f5820" + hash + Number(index).toString(16).padStart(2, "0") + "ff";
const borrow = "d87b9f" + ref + "00000000000000ff";
const repay = "d87c9f" + ref + "00000000ff";
const H = "33".repeat(32);
const out = (address: string, output_index: number, inline_datum: string | null = null, extra = {}) => ({ address, tx_hash: H, output_index, inline_datum, block: "", reference_script_hash: null, collateral: false, reference: false, data_hash: null, amount: [{ unit: "lovelace", quantity: "1000000" }], ...extra });
const run = (t: TestContext, type: string, outputs: ReturnType<typeof out>[]) => {
  const original = Object.getOwnPropertyDescriptor(cardano, "getTxMetadata")!;
  Object.defineProperty(cardano, "getTxMetadata", {
    configurable: true,
    value: async () => [{ label: "674", json_metadata: { data: { type, poolId: pool.poolId } } }],
  });
  t.after(() => { Object.defineProperty(cardano, "getTxMetadata", original); });
  return serviceFee({ hash: H, inputs: [], outputs });
};

test("a reordered opening receipt identifies both payment destinations", async t => {
  const fee = await run(t, "Borrow", [out(pool.feeAddress!, 0), out(pool.orderAddress, 1, borrow), out(account, 2)]);
  assert.deepEqual(fee, {service:1000000n, lp:1000000n, opening:true});
});

test("two unapplied borrow orders do not double count a single payment", async t => {
  const fee = await run(t, "Borrow", [
    out(pool.orderAddress, 0, borrow), out(account, 1), out(pool.feeAddress!, 2), out(pool.orderAddress, 3, borrow),
  ]);
  assert.deepEqual(fee, {service:1000000n, lp:1000000n, opening:true});
});

test("two unapplied repay orders do not double count a single payment", async t => {
  const fee = await run(t, "Repay", [out(pool.orderAddress, 0, repay), out(account, 1), out(pool.orderAddress, 2, repay)]);
  assert.deepEqual(fee, {service:1000000n, lp:0n, opening:false});
});

test("an unapplied order with two service payments is not attributed", async t => {
  const fee = await run(t, "Repay", [out(pool.orderAddress, 0, repay), out(account, 1), out(account, 2)]);
  assert.equal(fee, undefined);
});
