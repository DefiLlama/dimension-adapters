// Offline: node --test -r ts-node/register/transpile-only fees/surf-lending/processor.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@defillama/sdk";
import { pendingDelta, verifyPending } from "./carry";
import { account, appliedPayment, serviceFee } from "./service";
import pools from "./pools.json";

const cardano = sdk.chains.cardano;
type Tx = Awaited<ReturnType<typeof cardano.getTxUtxos>>;
const pool = pools.find(p => p.auth && p.vault)!;
const [hash, index] = pool.poolId.split(":");
const processor = "addr1q" + "a".repeat(98);
const ref = "d8799f5820" + hash + Number(index).toString(16).padStart(2, "0") + "ff";
const id = "d8799f5820" + "11".repeat(32) + "00ff";
const owner = "581c" + "22".repeat(28);
const vault = "d8799f" + ref + id + owner + "d87a8001d8799f4040ff00001864ff";
const order = "d87c9f" + ref + "00" + id + owner + "01ff";
const charge = "33".repeat(32), collect = "44".repeat(32), swap = "55".repeat(32);
const output = (address: string, tx_hash: string, inline_datum: string | null, token = true) => ({
  address, tx_hash, output_index: 0, inline_datum, block: "", reference_script_hash: null,
  collateral: false, reference: false, data_hash: null,
  amount: [{unit: "lovelace", quantity: "1000000"}, ...(token ? [{unit: pool.auth!, quantity: "1"}] : [])],
});
const collected = output(processor, collect, vault);
const source = output(pool.vault!, "66".repeat(32), vault);
const funding = output(processor, charge, order, false);
const txs = new Map<string, Tx>([
  [collect, {hash:collect, inputs:[source], outputs:[collected]}],
  [swap, {hash:swap, inputs:[funding,collected], outputs:[output(processor,swap,null)]}],
]);

test("processor custody and repayment receipts require exact authenticated vault provenance", async t => {
  // Replace the SDK at its transport boundary and restore descriptors after the test.
  const mock = (key: keyof typeof cardano, value: unknown) => {
    const original = Object.getOwnPropertyDescriptor(cardano,key)!;
    Object.defineProperty(cardano,key,{configurable:true,value});
    t.after(() => { Object.defineProperty(cardano,key,original); });
  };
  mock("getTxUtxos", async ({txHash}: {txHash:string}) => {
    const tx = txs.get(txHash);
    if (!tx) throw Error("provider unavailable");
    return tx;
  });
  mock("getTxMetadata", async () => [{label:"674",json_metadata:{data:{type:"Repay With Collateral",poolId:pool.poolId}}}]);
  const receipt = (consumed_by_tx?: string, inline_datum = order) => serviceFee({
    hash:charge, inputs:[], outputs:[{...funding, consumed_by_tx, inline_datum},
      {...output(account,charge,null,false),output_index:1}],
  });
  assert.equal(await receipt(), undefined);
  // Funding day has no spending evidence. A later authenticated token
  // spend recovers the charge even if the parent still lacks a backlink.
  txs.set(charge,{hash:charge,inputs:[],outputs:[funding,
    {...output(account,charge,null,false),output_index:1}]});
  assert.equal((await appliedPayment(txs.get(swap)!,funding))?.service,1000000n);
  assert.equal((await receipt(swap))?.service, 1000000n);
  const bundle = "ef".repeat(32), use = "ab".repeat(32);
  const first = {...funding, tx_hash:bundle};
  const other = {...first,address:"addr1q"+"b".repeat(98),output_index:2};
  txs.set(bundle,{hash:bundle,inputs:[],outputs:[first,
    {...output(account,bundle,null,false),output_index:1},other]});
  const bundleSpend = {hash:use,inputs:[first,collected],outputs:[]};
  txs.set(use,bundleSpend);
  await assert.rejects(appliedPayment(bundleSpend,first), /ambiguous service payment/);
  const moved = "77".repeat(32);
  const shifted = {...funding,output_index:4};
  txs.set(moved,{hash:moved,inputs:[shifted,collected],outputs:[]});
  const payment = {...output(account,charge,null,false),output_index:3};
  const movedReceipt = (spender: string, extra: typeof payment[] = []) => serviceFee({
    hash:charge, inputs:[], outputs:[payment, {...shifted,consumed_by_tx:spender},...extra]
  });
  assert.equal((await movedReceipt(moved))?.service,1000000n);
  assert.equal(await movedReceipt(swap),undefined); // same parent, wrong index
  assert.equal(await movedReceipt(moved,[{...payment,output_index:2}]),undefined);
  assert.equal(await receipt(swap,order.replace(owner,"581c"+"99".repeat(28))), undefined);
  assert.equal(await receipt(swap,order.replace(id,id.replace("11","ff"))), undefined);
  for (const inputs of [[funding], [{...funding,reference:true},collected],
    [funding,{...collected,collateral:true}], [funding,{...collected,output_index:1}]]) {
    const hash = txs.size.toString(16).padStart(64,"0");
    txs.set(hash,{hash,inputs,outputs:[]});
    assert.equal(await receipt(hash), undefined);
  }
  await assert.rejects(receipt("aa".repeat(32)), /provider unavailable/);

  let holders = [{address:processor,quantity:"1"}];
  let coins = [collected];
  mock("getAssetAddresses", async () => holders);
  mock("getAddressUtxosByAsset", async () => coins);
  await verifyPending(pool,0n);
  await verifyPending(pool,100n);
  coins = [output(processor,swap,null)];
  await verifyPending(pool,100n);
  await assert.rejects(verifyPending(pool,101n), /missing live vaults/);
  holders = [...holders,...holders];
  await assert.rejects(verifyPending(pool,200n), /unverified pending loan/);
  holders = [];
  await assert.rejects(verifyPending(pool,100n), /missing live vaults/);
});

test("settlement clears the spent collection even when a processor reuses an equal principal", async t => {
  const year = 365 * 86400;
  const market = {...pool,reserveBps:2000};
  const current = "88".repeat(32), paid = "99".repeat(32);
  const newer = vault.replace(id,id.replace("11","12")).replace("00001864ff","1903e8001864ff");
  const next = output(processor,current,newer);
  const event = {time:2*year,tx:{hash:current,inputs:[output(pool.vault!,"ab".repeat(32),newer)],outputs:[next]}};
  const old = "ca".repeat(32), change = "cb".repeat(32);
  const older = vault.replace("00001864ff","1901f4001864ff"); // 5% for one year
  const previous = output(processor,old,older);
  const moved = output(processor,change,null);
  const settlement = {principal:100n,hash:paid,source:moved};
  const rows = [{tx_hash:old,block_time:year},{tx_hash:paid,block_time:2*year},{tx_hash:current,block_time:2*year}];
  const prior = {hash:old,inputs:[{...source,inline_datum:older}],outputs:[previous]};
  const transactions = new Map<string,Tx>([
    [current,event.tx], [old,prior], [change,{hash:change,inputs:[previous],outputs:[moved]}],
  ]);
  for (const [key,value] of Object.entries({
    getAddressTransactions: async () => rows,
    getTxUtxos: async ({txHash}:{txHash:string}) => transactions.get(txHash),
  })) {
    const original = Object.getOwnPropertyDescriptor(cardano,key)!;
    Object.defineProperty(cardano,key,{configurable:true,value});
    t.after(() => { Object.defineProperty(cardano,key,original); });
  }
  const delta = (source = moved) => pendingDelta(market,[event],[{...settlement,source}],year+1);
  assert.deepEqual(await delta(),{principal:0n,interest:15n,reserve:3n});
  assert.deepEqual(await pendingDelta(market,[],[settlement],year+1),{principal:-100n,interest:-5n,reserve:-1n});
  assert.deepEqual(await pendingDelta(market,[event,{tx:prior,time:year}],[settlement],year),
    {principal:100n,interest:20n,reserve:4n});
  assert.deepEqual(await delta(next),{principal:0n,interest:0n,reserve:0n});
  await assert.rejects(delta({...moved,output_index:1}),/unverified settlement/);
  await assert.rejects(pendingDelta(market,[event],[settlement,settlement],year+1),/duplicate settlement/);
});
