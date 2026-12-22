import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import axios from "axios";
import type { CometBftTx } from "../../helpers/cosmosChainFees";
import { getReceiptMetrics } from "../../helpers/evmChainFees";
import { classifyTransactions, fetchMantraFees, MANTRA_START, matchReceipts, verifyArchiveSample } from "./metrics";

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

const startOfCoverage = Date.parse(MANTRA_START) / 1_000;

function mockArchive(t: TestContext, blocks: Map<number, number | null>) {
  const heights = [...blocks.keys()];
  const first = heights[0];
  const last = heights.at(-1)!;
  const at = (time: number) => new Date(time * 1_000).toISOString();
  return t.mock.method(axios, "post", async (url: string, request: { method: string; params?: { height: string } }) => {
    assert.equal(url, "https://rpc.archive.mantrachain.io");
    if (request.method === "status") {
      return { status: 200, data: { result: { sync_info: {
        earliest_block_height: String(first),
        earliest_block_time: at(blocks.get(first)!),
        latest_block_height: String(last),
      } } } };
    }
    assert.equal(request.method, "block");
    const time = blocks.get(Number(request.params?.height));
    const data = time == null
      ? { error: { message: "block height is not available" } }
      : { result: { block: { header: { time: at(time) } } } };
    return { status: 200, data };
  });
}

test("a fully archived empty hour returns zero without querying the transaction index", async t => {
  mockArchive(t, new Map([
    [100, startOfCoverage + 3_599],
    [101, startOfCoverage + 7_200],
    [102, startOfCoverage + 7_203],
  ]));
  assert.deepEqual(await fetchMantraFees(startOfCoverage + 3_600, startOfCoverage + 7_200), {
    nativeFees: 0n, evmFees: 0n, transactionCount: 0,
  });
});

test("an apparently empty hour fails when the preceding block is pruned", async t => {
  mockArchive(t, new Map([
    [200, startOfCoverage],
    [201, null],
    [202, startOfCoverage + 7_200],
    [203, startOfCoverage + 7_203],
  ]));
  await assert.rejects(
    fetchMantraFees(startOfCoverage + 3_600, startOfCoverage + 7_200),
    /archive cannot confirm an empty window/,
  );
});

test("a window after the archive head fails instead of returning zero", async t => {
  mockArchive(t, new Map([
    [300, startOfCoverage],
    [301, startOfCoverage + 10],
    [302, startOfCoverage + 20],
  ]));
  await assert.rejects(
    fetchMantraFees(startOfCoverage + 3_600, startOfCoverage + 7_200),
    /archive block failed/,
  );
});

test("a window that straddles the coverage start is rejected before making requests", async t => {
  const post = t.mock.method(axios, "post", async () => { throw new Error("unexpected rpc request"); });
  await assert.rejects(
    fetchMantraFees(startOfCoverage - 1, startOfCoverage + 3_599),
    /window begins before coverage starts/,
  );
  assert.equal(post.mock.callCount(), 0);
});

test("the first window can start exactly at the coverage floor", async t => {
  mockArchive(t, new Map([
    [400, startOfCoverage - 1],
    [401, startOfCoverage + 3_600],
    [402, startOfCoverage + 3_603],
  ]));
  assert.deepEqual(await fetchMantraFees(startOfCoverage, startOfCoverage + 3_600), {
    nativeFees: 0n, evmFees: 0n, transactionCount: 0,
  });
});
