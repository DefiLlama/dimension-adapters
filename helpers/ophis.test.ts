import assert from "node:assert/strict";
import { test } from "node:test";
import runAdapter, { setModuleDefaults } from "../adapters/utils/runAdapter";
import activity from "../active-users/ophis";
import volume from "../aggregators/ophis";
import fees from "../fees/ophis";
import { CHAIN } from "./chains";
import * as ophis from "./ophis";

test("initializing Ophis adapters together preserves each metric's fetch function", async () => {
  for (const adapter of [activity, volume, fees]) await setModuleDefaults(adapter);
  for (const adapter of [activity, volume, fees]) {
    for (const config of Object.values(adapter.adapter!)) assert.equal(config.fetch, adapter.fetch);
  }
});

test("a failed global lookup cannot turn per-chain counts into a user total", async (t) => {
  const run = (onlyChains?: Set<string>) => runAdapter({
    module: activity, endTimestamp: Date.parse("2026-12-22T00:00:00Z") / 1000,
    withMetadata: true, allowChainFailures: true, onlyChains,
  });
  t.mock.method(ophis, "fetchOphisChainDay", async () => ({ users: 1, transactions: 1 }));
  let outage = false;
  t.mock.method(ophis, "fetchOphisProtocolDay", async () => {
    if (outage) throw new Error("missing Solana history");
    return { users: 1, transactions: 2 };
  });
  const healthy = await run(new Set([CHAIN.CHAIN_GLOBAL, CHAIN.ETHEREUM, CHAIN.BASE]));
  assert.ok("adaptorRecordV2JSON" in healthy);
  assert.equal(healthy.adaptorRecordV2JSON.aggregated.dailyActiveUsers.value, 1);
  assert.equal(healthy.adaptorRecordV2JSON.aggregated.dailyTransactionsCount.value, 2);
  outage = true;
  await assert.rejects(run(), /missing Solana history/);
  const refill = await run(new Set([CHAIN.ETHEREUM]));
  assert.ok("adaptorRecordV2JSON" in refill);
  assert.equal(refill.adaptorRecordV2JSON.aggregated.dailyActiveUsers.value, 1);
});

test("withhold only the affected chain and date without emitting a zero", async () => {
  for (const [chain, day] of [
    [CHAIN.INK, "2026-08-01"], [CHAIN.INK, "2026-12-18"],
    [CHAIN.ROBINHOOD, "2026-12-15"], [CHAIN.OPTIMISM, "2026-12-16"],
  ]) {
    for (const module of [activity, volume, fees]) {
      assert.ok(module.adapter![chain]);
      const run = await runAdapter({
        module, endTimestamp: Date.parse(day) / 1000 + 86400,
        onlyChains: new Set([chain]), withMetadata: true,
      });
      assert.ok("adaptorRecordV2JSON" in run);
      assert.deepEqual(run.adaptorRecordV2JSON.aggregated, {});
      assert.ok(module.adapter![CHAIN.BSC]);
    }
  }
});
