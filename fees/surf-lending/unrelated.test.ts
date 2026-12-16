// A valid applied repayment whose transaction also has an unrelated datum output.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@defillama/sdk";
import { account, appliedPayment, serviceFee } from "./service";
import pools from "./pools.json";
const cardano = sdk.chains.cardano;
const pool = pools.find((p) => p.auth && p.vault && p.feeAddress)!;
const [hash, index] = pool.poolId.split(":");
const ref = "d8799f5820" + hash + Number(index).toString(16).padStart(2, "0") + "ff";
const repay = "d87c9f" + ref + "00000000ff";
const H = "33".repeat(32), P = "66".repeat(32);
const out = (address: string, output_index: number, inline_datum: string | null = null, extra = {}) => ({ address, tx_hash: H, output_index, inline_datum, block: "", reference_script_hash: null, collateral: false, reference: false, data_hash: null, amount: [{ unit: "lovelace", quantity: "1000000" }], ...extra });
const nft = out(pool.address, 0, null, { amount: [{ unit: pool.nft, quantity: "1" }] });
const order = out(pool.orderAddress, 0, repay);
const spend = { hash: P, inputs: [nft, order], outputs: [nft] };
for (const [name, extra] of [
  ["control", []],
  ["wallet change with an unrelated datum", [out("addr1q" + "c".repeat(98), 2, "d87980")]],
  ["another protocol's datum", [out("addr1w" + "c".repeat(52), 2, "182a")]],
] as const) test(name, async t => {
  const parent = { hash: H, inputs: [], outputs: [order, out(account, 1), ...extra] };
  for (const [k, value] of Object.entries({
    getTxUtxos: async ({ txHash }: { txHash: string }) => txHash === H ? parent : spend,
    getTxMetadata: async () => [{ label: "674", json_metadata: { data: { type: "Repay", poolId: pool.poolId } } }],
    getEndpoint: () => name,
  })) {
    const old = Object.getOwnPropertyDescriptor(cardano, k)!;
    Object.defineProperty(cardano, k, { configurable: true, value });
    t.after(() => { Object.defineProperty(cardano, k, old); });
  }
  const direct = await serviceFee({ ...parent, outputs: parent.outputs.map(o => o === order ? { ...o, consumed_by_tx: P } : o) } as never);
  assert.equal(direct?.service, 1000000n);
  assert.equal((await appliedPayment(spend as never, order as never))?.service, 1000000n);
});
