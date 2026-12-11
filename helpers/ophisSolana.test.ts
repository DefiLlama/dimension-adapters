import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchOphisSolanaDay } from "./ophisSolana";

// Live replay of the initialized program and its first six finalized fills.
test("counts settled fills and distinct traders on Solana", { timeout: 240_000 }, async () => {
  const empty = await fetchOphisSolanaDay("2026-11-23");
  assert.deepEqual([empty.trades, empty.users, empty.volumeUsd, empty.feesUsd], [0, 0, 0, 0]);

  const first = await fetchOphisSolanaDay("2026-11-24");
  assert.deepEqual([first.trades, first.transactions, first.users], [6, 6, 1]);
  assert.equal(first.volumeUsd.toFixed(6), "14.200796");
  assert.ok(first.feesUsd !== null && first.feesUsd > 0);
  assert.equal(first.revenueUsd, first.feesUsd);
  assert.equal(first.supplySideRevenueUsd, 0);
});
