// An order-shaped output and payments alone do not prove application.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as sdk from "@defillama/sdk";
import { account, appliedPayment, serviceFee } from "./service";
import pools from "./pools.json";
const cardano = sdk.chains.cardano;
const pool = pools.find((p) => p.auth && p.vault && p.feeAddress)!;
const [hash, index] = pool.poolId.split(":");
const ref = "d8799f5820" + hash + Number(index).toString(16).padStart(2, "0") + "ff";
const borrow = "d87b9f" + ref + "00000000000000ff";
const repay = "d87c9f" + ref + "00000000ff";
const H = "33".repeat(32);
const out = (address: string, output_index: number, inline_datum: string | null = null, extra = {}) => ({ address, tx_hash: H, output_index, inline_datum, block: "", reference_script_hash: null, collateral: false, reference: false, data_hash: null, amount: [{ unit: "lovelace", quantity: "1000000" }], ...extra });
const spendHash = "55".repeat(32);
const nft = out(pool.address, 0, null, {amount:[{unit:pool.nft, quantity:"1"}]});
const run = (t: TestContext, type: string, outputs: ReturnType<typeof out>[], spend?: object) => {
  const old = Object.getOwnPropertyDescriptor(cardano,"getTxUtxos")!;
  Object.defineProperty(cardano,"getTxUtxos",{configurable:true,value:async () => spend});
  t.after(() => { Object.defineProperty(cardano, "getTxUtxos", old); });
  const original = Object.getOwnPropertyDescriptor(cardano, "getTxMetadata")!;
  Object.defineProperty(cardano, "getTxMetadata", {
    configurable: true,
    value: async () => [{ label: "674", json_metadata: { data: { type, poolId: pool.poolId } } }],
  });
  t.after(() => { Object.defineProperty(cardano, "getTxMetadata", original); });
  return serviceFee({ hash: H, inputs: [], outputs });
};

test("a reordered opening receipt identifies both payment destinations", async t => {
  const fee = await run(t, "Borrow", [out(pool.feeAddress!, 0), out(pool.orderAddress, 1, borrow, {consumed_by_tx:spendHash}), out(account, 2)],
    {hash:spendHash, inputs:[nft,out(pool.orderAddress,1,borrow)], outputs:[nft]});
  assert.deepEqual(fee, {service:1000000n, lp:1000000n, opening:true});
});

test("two unapplied borrow orders do not double count a single payment", async t => {
  const fee = await run(t, "Borrow", [
    out(pool.orderAddress, 0, borrow), out(account, 1), out(pool.feeAddress!, 2), out(pool.orderAddress, 3, borrow),
  ]);
  assert.equal(fee, undefined);
});

test("two unapplied repay orders do not double count a single payment", async t => {
  const fee = await run(t, "Repay", [out(pool.orderAddress, 0, repay), out(account, 1), out(pool.orderAddress, 2, repay)]);
  assert.equal(fee, undefined);
});

test("an unapplied order with two service payments is not attributed", async t => {
  const fee = await run(t, "Repay", [out(pool.orderAddress, 0, repay), out(account, 1), out(account, 2)]);
  assert.equal(fee, undefined);
});

for (const [n,[name,inputs,outputs]] of ([
  ["cancellation", [out(pool.orderAddress,0,repay)], []],
  ["unrelated order index", [nft,out(pool.orderAddress,1,repay)], [nft]],
  ["reference only", [nft,out(pool.orderAddress,0,repay,{reference:true})], [nft]],
  ["missing successor", [nft,out(pool.orderAddress,0,repay)], []],
] as const).entries()) test("exclude service fee on " + name, async t => {
  const spendHash = (80+n).toString(16).repeat(32);
  assert.equal(await run(t,"Repay",[out(pool.orderAddress,0,repay,{consumed_by_tx:spendHash}),out(account,1)],
    {hash:spendHash, inputs, outputs}), undefined);
});

test("one payment cannot fund independent recognition on different days", async t => {
  const first = out(pool.orderAddress,0,borrow), other = out(pool.orderAddress,3,borrow);
  const parent = {hash:H,inputs:[],outputs:[first,out(account,1),out(pool.feeAddress!,2),other]};
  const spend = {hash:"66".repeat(32),inputs:[nft,first],outputs:[nft]};
  const old = Object.getOwnPropertyDescriptor(cardano,"getTxUtxos")!;
  const meta = Object.getOwnPropertyDescriptor(cardano,"getTxMetadata")!;
  Object.defineProperty(cardano,"getTxUtxos",{configurable:true,
    value:async ({txHash}:{txHash:string}) => txHash === H ? parent : spend});
  Object.defineProperty(cardano,"getTxMetadata",{configurable:true,
    value:async () => [{label:"674",json_metadata:{data:{type:"Borrow",poolId:pool.poolId}}}]});
  t.after(() => {
    Object.defineProperty(cardano,"getTxUtxos",old);
    Object.defineProperty(cardano,"getTxMetadata",meta);
  });
  await assert.rejects(appliedPayment(spend,first), /ambiguous service payment/);
});

for (const [n,kind] of (["processor","opening","same repayment"] as const).entries()) {
  test("ordinary Repay beside " + kind, async t => {
    const parentHash = (160+n).toString(16).repeat(32);
    const spendId = (176+n).toString(16).repeat(32);
    const receipt = "d87c9f" + ref + "00d8799f5820" + "11".repeat(32) + "00ff581c" + "22".repeat(28) + "01ff";
    const first = {...out(pool.orderAddress,0,repay),tx_hash:parentHash};
    const other = kind === "processor" ? out("addr1q"+"a".repeat(98),2,receipt)
      : out(pool.orderAddress,2,kind === "opening" ? borrow : repay);
    const parent = {hash:parentHash,inputs:[],outputs:[first,out(account,1),other]};
    const spend = {hash:spendId,inputs:[nft,first],outputs:[nft]};
    const old = Object.getOwnPropertyDescriptor(cardano,"getTxUtxos")!;
    const meta = Object.getOwnPropertyDescriptor(cardano,"getTxMetadata")!;
    Object.defineProperty(cardano,"getTxUtxos",{configurable:true,
      value:async ({txHash}:{txHash:string}) => txHash === parentHash ? parent : spend});
    Object.defineProperty(cardano,"getTxMetadata",{configurable:true,
      value:async () => [{label:"674",json_metadata:{data:{type:"Repay",poolId:pool.poolId}}}]});
    t.after(() => {
      Object.defineProperty(cardano,"getTxUtxos",old);
      Object.defineProperty(cardano,"getTxMetadata",meta);
    });
    const result = appliedPayment(spend,first);
    if (kind === "same repayment") await assert.rejects(result,/ambiguous service payment/);
    else assert.deepEqual(await result,{service:1000000n,lp:0n,opening:false});
  });
}
