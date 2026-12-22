import assert from "node:assert/strict";
import { test } from "node:test";
import type { CometBftTx } from "../../helpers/cosmosChainFees";
import { getReceiptMetrics } from "../../helpers/evmChainFees";
import { classifyTransactions, matchReceipts, verifyArchiveSample } from "./metrics";

const evmHash = "0x" + "a1".repeat(32);
const secondEvmHash = "0x" + "b2".repeat(32);

function event(type: string, key: string, value: string) {
  return { type, attributes: [{ key, value }] };
}

function tx(hash: string, events: NonNullable<NonNullable<CometBftTx["tx_result"]>["events"]>): CometBftTx {
  return { hash, height: "42", tx_result: { events } };
}

test("counts native charges exactly and ignores prepaid evm gas", () => {
  const result = classifyTransactions([
    tx("native", [event("tx", "fee", "9007199254740993amantra")]),
    {
      hash: "failed-native",
      height: "42",
      tx_result: { code: 1, gas_wanted: "2", events: [event("tx", "fee", "1amantra")] },
    },
    {
      hash: "pseudo",
      height: "42",
      tx_result: { code: 1 },
    },
    tx("evm", [
      event("tx", "fee", "70000000000amantra"),
      event("ethereum_tx", "ethereumTxHash", evmHash),
      event("ethereum_tx", "ethereumTxHash", evmHash.toUpperCase()),
      event("ethereum_tx", "ethereumTxHash", secondEvmHash),
    ]),
  ]);
  assert.equal(result.nativeFees, 9_007_199_254_740_994n);
  assert.equal(result.nativeCount, 2);
  assert.deepEqual(result.evmTransactions, [
    { hash: evmHash, height: 42 },
    { hash: secondEvmHash, height: 42 },
  ]);
});

test("rejects duplicate transactions, missing evm hashes, and unsupported fee coins", () => {
  const native = tx("native", [event("tx", "fee", "1amantra")]);
  assert.throws(() => classifyTransactions([native, native]), /duplicate cosmos transaction/);
  assert.throws(() => classifyTransactions([tx("evm", [
    event("message", "action", "/cosmos.evm.vm.v1.MsgEthereumTx"),
  ])]), /missing its hash/);
  assert.throws(() => classifyTransactions([tx("invalid", [event("tx", "fee", "10uom")])]), /unexpected native fee/);
});

test("counts reverted evm receipts and matches a batch that arrived out of order", () => {
  const transactions = [{ hash: evmHash, height: 42 }, { hash: secondEvmHash, height: 42 }];
  const receipts = [
    { id: 1, result: { transactionHash: secondEvmHash, blockNumber: "0x2a", gasUsed: "0x5", effectiveGasPrice: "0x7", status: "0x0" } },
    { id: 0, result: { transactionHash: evmHash, blockNumber: "0x2a", gasUsed: "0x3", effectiveGasPrice: "0xb", status: "0x1" } },
  ];
  const ordered = matchReceipts(transactions, receipts);
  assert.equal(ordered[0].transactionHash, evmHash);
  const { totalFeesWei, transactionCount } = getReceiptMetrics(ordered);
  assert.equal(totalFeesWei, 68n);
  assert.equal(transactionCount, 2);
  assert.throws(() => matchReceipts(transactions, receipts.slice(0, 1)), /incomplete receipt batch/);
  assert.throws(() => matchReceipts(transactions, [receipts[0], receipts[0]]), /missing or invalid receipt/);
  assert.throws(() => matchReceipts(transactions, [
    receipts[0], { ...receipts[1], result: { ...receipts[1].result, blockNumber: "0x2b" } },
  ]), /missing or invalid receipt/);
});

test("an empty transaction index fails when the archive has a transaction", () => {
  const sample = [
    { header: { height: "43" }, num_txs: "0" },
    { header: { height: "42" }, num_txs: "1" },
  ];
  assert.doesNotThrow(() => verifyArchiveSample(42, 43, sample, [tx("native", [])]));
  assert.throws(() => verifyArchiveSample(42, 43, sample, []), /disagrees with archive at block 42/);
  assert.throws(() => verifyArchiveSample(42, 43, sample.slice(0, 1), []), /incomplete archive sample/);
  assert.throws(() => verifyArchiveSample(42, 43, [sample[0], sample[0]], []), /invalid archive sample/);
});
