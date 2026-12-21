import assert from "node:assert/strict";
import { test } from "node:test";
import type { FetchOptions } from "../../adapters/types";
import { Balances } from "@defillama/sdk";
import { getERC4626VaultsYield, getERC4626VaultsYieldByVault } from "../../helpers/erc4626";
import adapter from "./index";

const usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

function fixture(vaults = ["a", "unavailable", "b", "reverted"]) {
  const calls: { abi: string, targets: string[] }[] = [];
  const rows: Record<string, Record<string, string | null>> = {
    "address:asset": { a: usdc, unavailable: null, b: usdc, reverted: usdc },
    "uint256:totalSupply": { a: "2000000", b: "7000000000000000000", reverted: "5000000" },
    "uint8:decimals": { a: "6", b: "18", reverted: "6" },
    "uint256:totalAssets": { a: "365000000", b: "10000000", reverted: "35000000" },
    before: { a: "1000000", b: "1000000", reverted: null },
    after: { a: "1090000", b: "900000", reverted: "1200000" },
  };
  function api(snapshot?: "before" | "after") {
    return {
      multiCall({ abi, calls: requests, permitFailure }: {
        abi: string,
        calls: (string | { target: string, params: string[] })[],
        permitFailure: boolean,
      }) {
        assert.equal(permitFailure, true);
        const targets = requests.map(request => typeof request === "string" ? request : request.target);
        calls.push({ abi, targets });
        if (snapshot) {
          assert.deepEqual(requests, [
            { target: "a", params: ["1000000"] },
            { target: "b", params: ["1000000000000000000"] },
            { target: "reverted", params: ["1000000"] },
          ]);
        }
        return Promise.resolve(targets.map(target => rows[snapshot ?? abi][target] ?? null));
      },
    };
  }
  const options = {
    api: api(),
    fromApi: api("before"),
    toApi: api("after"),
    chain: "ethereum",
    fromTimestamp: 0,
    toTimestamp: 86_399,
    createBalances: () => new Balances({ chain: "ethereum" }),
    preFetchedResults: vaults.map(address => ({
      address, chain: 1, internal_type: "tokenizedVault",
      weekly_performance_fee_bps: 10,
      platform_fee_override: { management_fee: 1, is_fee_waived: address === "b" },
    })),
  } as unknown as FetchOptions;
  return { options, calls, vaults };
}

test("batched reads preserve vault order and keep missing conversions separate from drawdowns", async () => {
  const { options, calls, vaults } = fixture();
  assert.deepEqual(await getERC4626VaultsYieldByVault({ options, vaults }), [
    { asset: usdc, yieldAmount: 180_000 },
    { asset: null },
    { asset: usdc, yieldAmount: -700_000 },
    { asset: usdc },
  ]);
  assert.equal(calls.length, 5);
});

test("the existing yield helper still combines vaults with the same asset", async () => {
  const { options, vaults } = fixture();
  const balances = await getERC4626VaultsYield({ options, vaults });
  assert.equal(Number(balances.getBalances()[`ethereum:${usdc}`]), -520_000);
});

test("upshift applies fees and floors drawdowns per vault even when two vaults share an asset", async () => {
  const { options, calls } = fixture();
  const result = await adapter.fetch!(options);
  const total = (key: "dailyFees" | "dailyRevenue" | "dailySupplySideRevenue") =>
    Number((result[key] as Balances).getBalances()[`ethereum:${usdc}`]);
  const management = (365_000_000 + 35_000_000) * 0.01 * 86_399 / (365 * 86_400);
  assert.ok(Math.abs(total("dailyFees") - (200_000 + management)) < 0.001);
  assert.ok(Math.abs(total("dailyRevenue") - (20_000 + management)) < 0.001);
  assert.equal(total("dailySupplySideRevenue"), 180_000);
  assert.equal(calls.length, 6);
});

test("stellar snapshots do not use erc4626 reads", async () => {
  const { options, calls } = fixture([]);
  options.chain = "stellar";
  options.preFetchedResults = [{
    chain: -3, chain_type: "stellar", internal_type: "lendingPool",
    historical_snapshots: [
      { snapshot_datetime: "1970-01-01T00:00:00", asset_share_ratio: 1, total_shares: 160, underlying_price: 1 },
      { snapshot_datetime: "1970-01-01T12:00:00", asset_share_ratio: 1.125, total_shares: 160, underlying_price: 1 },
    ],
  }];
  const result = await adapter.fetch!(options);
  assert.equal(await (result.dailyFees as Balances).getUSDValue(), 20);
  assert.equal(calls.length, 0);
});
