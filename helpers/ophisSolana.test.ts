import assert from "node:assert/strict";
import { test } from "node:test";
import { addOphisUsd, fetchOphisSolanaDay } from "./ophisSolana";

test("missing prices invalidate only the affected daily total", () => {
  const volume = addOphisUsd(12, null);
  const fees = addOphisUsd(0, 0.01);
  assert.equal(volume, null);
  assert.equal(addOphisUsd(volume, 5), null);
  assert.equal(fees, 0.01);
  assert.equal(addOphisUsd(0, 0), 0);
  assert.equal(addOphisUsd(0, Infinity), null);
});

// Live replay of the initialized program and its first six finalized fills.
test("counts settled fills and distinct traders on Solana", { timeout: 240_000 }, async () => {
  const empty = await fetchOphisSolanaDay("2026-11-23");
  assert.deepEqual([empty.trades, empty.users, empty.volumeUsd, empty.feesUsd], [0, 0, 0, 0]);

  const first = await fetchOphisSolanaDay("2026-11-24");
  assert.deepEqual([first.trades, first.transactions, first.users], [6, 6, 1]);
  assert.ok(first.volumeUsd !== null);
  assert.equal(first.volumeUsd.toFixed(6), "14.200796");
  assert.ok(first.feesUsd !== null && first.feesUsd > 0);
  assert.equal(first.revenueUsd, first.feesUsd);
  assert.equal(first.supplySideRevenueUsd, 0);
});
