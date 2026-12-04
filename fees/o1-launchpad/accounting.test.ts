import assert from "node:assert/strict";
import { test } from "node:test";
import { Balances } from "@defillama/sdk";
import { encodeBytes32String, getAddress } from "ethers";
import type { FetchOptions } from "../../adapters/types";
import { accountSuite, Baseline } from "./accounting";
import { chainConfig, ZERO } from "./config";
import { EventKind, events, Log } from "./events";
import adapter from "./index";

const config = chainConfig.base;
const suite = config.suites.find(suite => suite.feeLayout === "inclusive-tax")!;
const block = suite.firstBlock + 100;
const vvv = "0xacfe6019ed1a7dc6f7b508c02d1b04ec88cc21bf";
const stock = "0xb200000000000000000000fec679b39992f67627"; // Valvoline stock, also VVV.
const creator = "0x0000000000000000000000000000000000000001";
const baseline: Baseline = {
  pools: new Map(),
  quotes: new Map([vvv, stock].map(quote => [quote, { registered: true, decimals: 18, tick: 0, creationFee: 0n }])),
  supply: 10n ** 27n,
  nativeFee: 10n,
};

function log(kind: EventKind, logIndex: number, args: Log["args"], address = suite.hook): Log {
  return { kind, address, logIndex, blockNumber: block, transactionHash: "0xtx", args };
}

function trade(logIndex: number, poolId: string, totalFee: bigint, feeCurrency = vvv) {
  return log("trade", logIndex, { poolId, totalFee, feeCurrency });
}

function credit(kind: EventKind, logIndex: number, poolId: string, amount: bigint, currency = vvv) {
  return log(kind, logIndex, { poolId, amount, currency });
}

test("attributes credits after each Tax Trade across pools and repeated swaps in one transaction", () => {
  const cryptoQuotes = config.cryptoQuotes.map(quote => getAddress(quote.toLowerCase()));
  const fees = accountSuite(suite, cryptoQuotes, [
    credit("taxDividendRedirect", 9, "stock", 7n, stock),
    trade(2, "crypto", 100n),
    credit("taxProtocol", 3, "crypto", 20n),
    credit("taxSurcharge", 4, "crypto", 5n),
    credit("taxCreator", 5, "crypto", 25n),
    credit("taxDividend", 6, "crypto", 40n),
    credit("taxIntegrator", 7, "crypto", 10n),
    trade(8, "stock", 7n, stock),
    trade(10, "crypto", 17n),
    credit("taxProtocol", 11, "crypto", 17n),
    trade(12, "crypto", 0n),
  ], block, block, baseline);

  assert.deepEqual(fees.map(({ stockPrice, log, ...fee }) => fee), [
    { market: "Crypto", currency: vvv, fees: 100n, revenue: 25n, creator: 25n, dividend: 40n, integrator: 10n, referrer: 0n, launch: false },
    { market: "Stocks", currency: stock, fees: 7n, revenue: 7n, creator: 0n, dividend: 0n, integrator: 0n, referrer: 0n, launch: false },
    { market: "Crypto", currency: vvv, fees: 17n, revenue: 17n, creator: 0n, dividend: 0n, integrator: 0n, referrer: 0n, launch: false },
    { market: "Crypto", currency: vvv, fees: 0n, revenue: 0n, creator: 0n, dividend: 0n, integrator: 0n, referrer: 0n, launch: false },
  ]);
  assert.equal(fees[1].stockPrice, 4000 / Number(baseline.supply));
});

test("fails the window when a Tax swap credit is missing or belongs to another currency", () => {
  assert.throws(() => accountSuite(suite, config.cryptoQuotes, [trade(0, "pool", 5n)], block, block, baseline),
    /unbalanced Tax swap credits/);
  assert.throws(() => accountSuite(suite, config.cryptoQuotes, [trade(0, "pool", 5n),
    credit("taxProtocol", 1, "pool", 5n, stock)], block, block, baseline), /unmatched Tax swap credit/);
});

test("counts ordinary and atomic Tax launch fees separately from swap fees", () => {
  const launch = (index: number, poolId: string) => log("launch", index, { poolId, creator, quote: vvv }, suite.factory);
  const payment = (index: number) => log("nativeLaunchFee", index, { payer: creator, amount: 10n }, suite.factory);
  const fees = accountSuite(suite, config.cryptoQuotes, [
    payment(1), launch(2, "ordinary"), launch(3, "atomic"),
    trade(4, "atomic", 5n), credit("taxProtocol", 5, "atomic", 5n), payment(6),
    log("launchBuy", 7, { poolId: "atomic", originalCreator: creator }, suite.factory),
  ], block, block, baseline);

  assert.deepEqual(fees.map(fee => [fee.launch, fee.currency, fee.fees, fee.revenue]), [
    [false, vvv, 5n, 5n], [true, ZERO, 10n, 10n], [true, ZERO, 10n, 10n],
  ]);
  assert.deepEqual(fees.filter(fee => fee.launch).map(fee => fee.log.logIndex).sort(), [1, 6]);
});

test("the Base fetch includes the first block and routes Tax fees to their labeled balances", async () => {
  const logs = [{ ...trade(0, "prior-pool", 80n), blockNumber: block - 1 },
    trade(1, "pool", 100n), credit("taxProtocol", 2, "pool", 20n),
    credit("taxCreator", 3, "pool", 25n), credit("taxDividend", 4, "pool", 45n),
    credit("taxIntegrator", 5, "pool", 10n)];
  const options = {
    chain: "base",
    getFromBlock: async () => block,
    getToBlock: async () => block,
    getLogs: async ({ targets, eventAbi }: { targets: string[]; eventAbi: string }) => {
      if (eventAbi === events.credit) assert.ok(!targets.includes(suite.escrow));
      return logs.filter(log => targets.includes(log.address) && events[log.kind] === eventAbi);
    },
    fromApi: {
      multiCall: async () => [{ registered: true, decimals: 18, tick: 0 }],
      call: async ({ abi }: { abi: string }) => abi.includes("launchSupply") ? baseline.supply : baseline.nativeFee,
    },
    createBalances: () => new Balances({ chain: "base" }),
  } as unknown as FetchOptions;

  const result = await adapter.fetch!(options);
  const key = `base:${vvv}`;
  const amount = (balance: Balances, label: string) => BigInt(balance.getBreakdownBalances()[label].getBalances()[key]);
  assert.equal(amount(result.dailyFees as Balances, "Crypto Swap Fees"), 100n);
  assert.equal(amount(result.dailyRevenue as Balances, "Crypto Swap Fees To Protocol"), 20n);
  assert.equal(amount(result.dailyProtocolRevenue as Balances, "Crypto Swap Fees To Protocol"), 20n);
  assert.notEqual(result.dailyProtocolRevenue, result.dailyRevenue);
  const supply = result.dailySupplySideRevenue as Balances;
  assert.equal(amount(supply, "Crypto Swap Fees To Creators"), 25n);
  assert.equal(amount(supply, "Crypto Swap Fees To Token Holders"), 45n);
  assert.equal(amount(supply, "Crypto Swap Fees To Integrators"), 10n);
});

test("the Elysium fetch reconciles minimal and Tax swaps and records native launch fees", async () => {
  const chain = "elysium";
  const { suites: [standard, tax], cryptoQuotes: [, usdc] } = chainConfig[chain];
  const activeBlock = tax.firstBlock + 1;
  const logs = [
    log("credit", 0, { recipient: creator, currency: usdc, amount: 12n }, standard.escrow),
    log("component", 1, { poolId: "standard", componentId: encodeBytes32String("CREATOR"),
      recipient: creator, currency: usdc, amount: 12n }, standard.hook),
    log("trade", 2, { poolId: "standard", totalFee: 12n, feeCurrency: usdc, referrer: ZERO }, standard.hook),
    log("nativeLaunchFee", 3, { payer: creator, amount: 10n }, tax.factory),
    log("launch", 4, { poolId: "tax", quote: ZERO, creator }, tax.factory),
    log("trade", 5, { poolId: "tax", totalFee: 25n, feeCurrency: ZERO }, tax.hook),
    log("taxProtocol", 6, { poolId: "tax", recipient: creator, currency: ZERO, amount: 15n }, tax.hook),
    log("taxDividend", 7, { poolId: "tax", recipient: creator, currency: ZERO, amount: 10n }, tax.hook),
  ].map(event => ({ ...event, blockNumber: activeBlock }));
  const options = {
    chain,
    getFromBlock: async () => activeBlock,
    getToBlock: async () => activeBlock,
    getLogs: async ({ targets, eventAbi }: { targets: string[]; eventAbi: string }) =>
      logs.filter(event => targets.includes(event.address) && events[event.kind] === eventAbi),
    fromApi: {
      multiCall: async () => [{ registered: true, decimals: 18, tick: 0 }],
      call: async () => 10n,
    },
    createBalances: () => new Balances({ chain }),
  } as unknown as FetchOptions;

  const result = await adapter.fetch!(options);
  const fees = (result.dailyFees as Balances).getBreakdownBalances();
  const [native, stable] = [ZERO, usdc].map(asset => `${chain}:${asset.toLowerCase()}`);
  assert.equal(BigInt(fees["Crypto Swap Fees"].getBalances()[native]), 25n);
  assert.equal(BigInt(fees["Crypto Swap Fees"].getBalances()[stable]), 12n);
  assert.equal(BigInt(fees["Crypto Launch Fees"].getBalances()[native]), 10n);
  assert.equal(BigInt((result.dailyRevenue as Balances).getBalances()[native]), 25n);
  assert.deepEqual((result.dailySupplySideRevenue as Balances).getBalances(), { [native]: "10", [stable]: "12" });
});
