import assert from "node:assert/strict";
import { canonicalSuiCoin, readAftermathReceipt } from "./sui";
import test from "node:test";
import { Balances } from "@defillama/sdk";
import { sumReceiptBalances } from "./index";

const receiver = "0x" + "a".repeat(64);
const other = "0x" + "b".repeat(64);
const amount = Buffer.alloc(8);
amount.writeBigUInt64LE(9007199254740993n);
const pure = (x: Buffer) => ({ kind: "PURE", pure: x.toString("base64") });
const input = (i: number) => ({ kind: "INPUT", input: i });
const result = (i: number, subresult?: number) => ({ kind: "RESULT", result: i, subresult });
function tx(suffix = false, nonZeroIndex = false, address = receiver, suffixRate = 0) {
  const obj = [
    "0x" + "8".repeat(64),
    "0xb4bfb0f917f12ad2a772bea9b4f22431f6f5f9653162c3ae6fae5b99b21392b7",
    "0xfcc774493db2c45c79f688f88d28023a3e7d98e4ee9f48bbf5c7990f651577ae",
    "0xf194d9b1bcad972e45a7dd67dd49b3ee1e3357a00a50850c52cd51bb450e13b4",
    "0x28e499dff5e864a2eafe476269a4f5035f1c16f338da7be18b103499abf271ce",
    "0xf0c40d67b078000e18032334c3325c47b9ec9f3d9ae4128be820d54663d14e3b",
    "0x35d35b0e5b177593d8c3a801462485572fc30861e6ce96a55af6dc4730709278",
  ].map(objectId => ({ kind: "SHARED", objectId }));
  const feeRate = Buffer.alloc(4);feeRate.writeUInt32LE(suffixRate);
  const inputs = [...obj, pure(Buffer.from(address.slice(2), "hex")), pure(amount), pure(feeRate)];
  const sui = "0x2::sui::SUI", token = "0x3::coin::COIN";
  const cetus = "0xffd4058af7d6f6d66c335930cced8c91e38ec943e2392232aee27e8127e684e9";
  const commands: NonNullable<NonNullable<Parameters<typeof readAftermathReceipt>[0]["kind"]>["programmableTransaction"]>["commands"] = [{ moveCall: {
    package: "0x5ad6890968efcf3d20899e0cec735214f1067b96e77e77d86408989998468bb2",
    module: "swap", function: "swap_exact_in", arguments: Array.from({length:10},(_,i)=>input(i)), typeArguments: [token, sui, token],
  } }];
  if (suffix) commands.push(
    { moveCall: {package:cetus,module:"router",function:"new_swap_context_v3",arguments:[input(0),input(0),input(0),input(0),input(0),result(0,0),input(9)],typeArguments:[token,sui]} },
    { moveCall: {package:cetus,module:"router",function:"confirm_swap_v3",arguments:[result(1)],typeArguments:[sui]} },
  );
  const i=commands.length;
  commands.push({splitCoins:{coin:result(i-1),amounts:[input(8)]}},{transferObjects:{objects:[result(i, nonZeroIndex ? 1 : 0)], address:input(7)}});
  return {digest:"test",kind:{kind:"PROGRAMMABLE_TRANSACTION",programmableTransaction:{inputs,commands}}};
}
test("Aftermath counts the exact swap output split without rounding", () => {

  assert.deepEqual(readAftermathReceipt(tx(), "test", receiver), [{source:"aftermath",token:"sui:0x" + "3".padStart(64, "0") + "::coin::COIN",retained:9007199254740993n,supply:0n}]);
  assert.equal(readAftermathReceipt(tx(true), "test", receiver)[0].token, "sui:0x2::sui::SUI");
  assert.deepEqual(readAftermathReceipt(tx(false,true), "test", receiver), []);
  assert.deepEqual(readAftermathReceipt(tx(false,false,other), "test", receiver), []);
  assert.deepEqual(readAftermathReceipt(tx(true,false,receiver,1), "test", receiver), []);
  assert.throws(()=>readAftermathReceipt(tx(),"wrong",receiver),/mismatched/);
});

test("uses canonical Sui price keys and keeps gross fees when attribution is unknown", () => {
  const token = "sui:0x2::sui::SUI";
  const createBalances = () => new Balances({ chain: "sui", timestamp: 1795651200 });
  const fee = { source: "curve_swaps" as const, token, retained: 23n, supply: 19n };
  const complete = sumReceiptBalances([fee], createBalances);
  assert.deepEqual(complete.dailyFees.getBalances(), { [token]: "42" });
  assert.ok("dailyRevenue" in complete);

  assert.deepEqual(complete.dailyRevenue?.getBalances(), { [token]: "23" });
  assert.deepEqual(complete.dailySupplySideRevenue?.getBalances(), { [token]: "19" });
  const partial = sumReceiptBalances([{ ...fee, unresolved: true }], createBalances);
  assert.deepEqual(partial.dailyFees.getBalances(), { [token]: "42" });
  assert.deepEqual(Object.keys(partial).sort(), ["dailyFees", "dailyUserFees"]);
});

test("normalizes leading-zero package IDs and nested Move types without changing native SUI", () => {
  const a = "0x" + "a1".padStart(64, "0");
  const wbtc = "0x027792d9fed7f9844eb4839566001bb6f6cb4804f66aa2da6fe1ee242d896881::coin::COIN";
  assert.equal(canonicalSuiCoin(wbtc), "sui:" + wbtc);

  const b = "0x" + "b2".padStart(64, "0");
  const suiLong = "0x" + "2".padStart(64, "0");
  assert.equal(canonicalSuiCoin(suiLong + "::sui::SUI"), "sui:0x2::sui::SUI");
  assert.equal(canonicalSuiCoin("0xa1::wrapped::Coin<0xb2::p::T<0x2::sui::SUI, vector<u8>>>"),
    `sui:${a}::wrapped::Coin<${b}::p::T<${suiLong}::sui::SUI,vector<u8>>>`);
  assert.throws(() => canonicalSuiCoin("0xa1::wrapped::Coin<0xb2::p::T,,u8>"), /empty/);
  assert.throws(() => readAftermathReceipt({ digest: "test" }, "test", receiver), /missing transaction kind/);
});
