import { liquidation } from "./liquidation";
import * as sdk from "@defillama/sdk";
import PromisePool from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { decodePlutusData, PlutusData } from "../../helpers/cardano";
import { METRIC } from "../../helpers/metrics";
import pools from "./pools.json";
import { openInterest } from "./accrual";
import { account, serviceFee } from "./service";

const BATCHER = "Order Processing";
const OPEN = "Loan Opening";
const REPAY = "Repayment Service";

// Mainnet pool creation and retirement blocks, identified by the pool NFT.
// Keep retired pools for backfills. New markets can be found via
// https://surflending.org/api/getPoolAddresses and verified at pool creation.
type Market = typeof pools[number];
type Utxo = { address: string; amount: { unit: string; quantity: string }[]; inline_datum: string | null };
const cardano = sdk.chains.cardano;
const TO_LENDERS = "Borrow Interest To Lenders";
const TO_RESERVE = "Borrow Interest To Protocol Reserve";

function fields(value: PlutusData, count: number): PlutusData[] {
  if (typeof value !== "object" || !("fields" in value) || value.constructor !== 0 || value.fields.length !== count)
    throw new Error("Surf Lending: unexpected pool datum");
  return value.fields;
}

function poolState(utxos: Utxo[], pool: Market) {
  const matches = utxos.filter(u => u.address === pool.address && u.amount.some(a => a.unit === pool.nft && a.quantity === "1"));
  if (!matches.length) return;
  if (matches.length !== 1 || !matches[0].inline_datum) throw new Error(`Surf Lending: missing unique datum for ${pool.poolId}`);

  const [ref, supplied, borrowed, reserve, shares] = fields(decodePlutusData(matches[0].inline_datum), 5);
  const [hash, index] = fields(ref, 2);
  if (`${hash}:${index}` !== pool.poolId || typeof supplied !== "bigint" || typeof borrowed !== "bigint" ||
      typeof reserve !== "bigint" || typeof shares !== "bigint" || supplied < 0n || borrowed < 0n || reserve < 0n || shares < 0n)
    throw new Error(`Surf Lending: invalid pool state for ${pool.poolId}`);
  return { supplied, borrowed, reserve, shares };
}

// Mainnet Shelley epoch 208 began on 2020-07-29 at 21:44:51 UTC.
// Blockfrost account rewards use earned epochs. Prorate by overlap, rounding
// cumulative endpoints so adjacent windows conserve the exact lovelace total.
const EPOCH_SECONDS = 432000;
const SHELLEY_START = 1596059091;
type Reward = { epoch: number; amount: string; type: string };

async function stakingIncome(stake: string, start: number, end: number) {
  const rewards = await cardano.blockfrostAll<Reward>({ path: `/accounts/${stake}/rewards` });
  let total = 0n;
  for (const reward of rewards) {
    if (reward.type !== "member") continue;
    if (!Number.isSafeInteger(reward.epoch) || reward.epoch < 208 ||
        typeof reward.amount !== "string" || !/^\d+$/.test(reward.amount))
      throw new Error("Surf Lending: invalid staking reward");
    const epochStart = SHELLEY_START + (reward.epoch - 208) * EPOCH_SECONDS;
    if (epochStart >= end || epochStart + EPOCH_SECONDS <= start) continue;
    const accrued = (at: number) => BigInt(reward.amount) *
      BigInt(Math.min(EPOCH_SECONDS, Math.max(0, at - epochStart))) / BigInt(EPOCH_SECONDS);
    total += accrued(end) - accrued(start);
  }
  return total;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const from = await cardano.getBlockAtTimestamp({ timestamp: options.startTimestamp });
  const to = await cardano.getBlockAtTimestamp({ timestamp: options.endTimestamp });
  const active = pools.filter(p => p.from <= to.number && (!p.to || p.to >= from.number));
  // Pool and vault share one stake credential. ADA collateral rewards are
  // converted into the loan asset later. Neither conversion nor the cToken
  // credit is a second fee, and neither is charged to borrowers.
  const stakes = [...new Set(active.flatMap(p => p.stake ? [p.stake] : []))];
  const income = await PromisePool.withConcurrency(4).for(stakes).process(stake =>
    stakingIncome(stake, options.startTimestamp, options.endTimestamp));
  if (income.errors.length) throw income.errors[0];
  const staking = income.results.reduce((a, b) => a + b, 0n);
  if (staking) {
    dailyFees.add("lovelace", staking, METRIC.STAKING_REWARDS);
    dailySupplySideRevenue.add("lovelace", staking, METRIC.STAKING_REWARDS);
  }
  const charge = (label: string, amount: bigint, lp = 0n) => {
    dailyFees.add("lovelace", amount + lp, label);
    dailyUserFees.add("lovelace", amount + lp, label);
    dailyRevenue.add("lovelace", amount, label);
    if (lp) dailySupplySideRevenue.add("lovelace", lp, label);
  };
  const marketsByTx = new Map<string, Set<Market>>();
  const scans = await PromisePool.withConcurrency(4).for(active).process(async pool => {
    const rows = await cardano.getAddressTransactions({ address: pool.address, from: from.number, to: to.number });
    for (const row of rows) {
      if (row.block_time < options.startTimestamp || row.block_time >= options.endTimestamp) continue;
      if (!marketsByTx.has(row.tx_hash)) marketsByTx.set(row.tx_hash, new Set());
      marketsByTx.get(row.tx_hash)!.add(pool);
    }
  });
  if (scans.errors.length) throw scans.errors[0];

  const refunds = new Set<Awaited<ReturnType<typeof cardano.getTxUtxos>>>();
  if (to.number >= 13950001) {
    const history = await cardano.getAddressTransactions({ address: account, from: from.number, to: to.number });
    const hashes = new Set(history.filter(t => t.block_time >= options.startTimestamp && t.block_time < options.endTimestamp).map(t => t.tx_hash));
    const charges = await PromisePool.withConcurrency(4).for([...hashes]).process(async txHash => {
      const fee = await serviceFee(await cardano.getTxUtxos({ txHash }), refunds);
      if (fee) charge(fee.opening ? OPEN : REPAY, fee.service, fee.lp);
    });
    if (charges.errors.length) throw charges.errors[0];
  }

  const realized = new Map<string, {interest: bigint; reserve: bigint; delta: bigint}>();
  const transactions = await PromisePool.withConcurrency(4).for([...marketsByTx]).process(async ([txHash, markets]) => {
    const tx = await cardano.getTxUtxos({ txHash });
    for (const pool of markets) {
      const before = poolState(tx.inputs.filter(i => !i.reference && !i.collateral), pool);
      const after = poolState(tx.outputs.filter(o => !o.collateral), pool);
      if (before && after) {
        const aggregate = realized.get(pool.poolId) ?? { interest: 0n, reserve: 0n, delta: 0n };
        aggregate.delta += after.borrowed - before.borrowed;
        realized.set(pool.poolId, aggregate);
        // Match the spent order to the actual pool transition. An order being
        // placed, cancelled or referenced does not earn a batcher fee.
        for (const input of tx.inputs) {
          if (input.reference || input.collateral || input.address !== pool.orderAddress) continue;
          if (!input.inline_datum) throw Error("Surf Lending: missing order datum");
          const order = decodePlutusData(input.inline_datum);
          if (typeof order !== "object" || !("fields" in order) || order.constructor < 0 || order.constructor > 4)
            throw Error("Surf Lending: unknown order");
          const ref = fields(order.fields[0], 2);
          const fee = order.fields[order.constructor < 3 ? 3 : 1];
          if (ref.join(":") !== pool.poolId || typeof fee !== "bigint" || fee < 0n)
            throw Error("Surf Lending: invalid batcher fee or pool");
          charge(BATCHER, fee);
        }
      }
      // ApplyRepay and ApplyLiquidate reduce principal without minting or burning cTokens.
      // The pool validator credits interest to reserves and compounds the remainder into supply.
      if (!before || !after || after.borrowed >= before.borrowed || after.shares !== before.shares) continue;
      const lenders = after.supplied - before.supplied;
      const protocol = after.reserve - before.reserve;
      if (lenders < 0n || protocol < 0n) throw new Error(`Surf Lending: unexpected repayment accounting in ${txHash}`);
      const amount = realized.get(pool.poolId)!;
      const split = await liquidation(tx, pool, before.borrowed - after.borrowed, lenders + protocol, protocol, refunds);
      if (split) {
        for (const balance of [dailyFees, dailyUserFees]) {
          balance.add(pool.unit, split.lp, METRIC.LIQUIDATION_FEES);
          balance.add(split.unit, split.service, METRIC.LIQUIDATION_FEES);
        }
        dailySupplySideRevenue.add(pool.unit, split.lp, METRIC.LIQUIDATION_FEES);
        dailyRevenue.add(split.unit, split.service, METRIC.LIQUIDATION_FEES);
      }
      amount.interest += lenders + protocol - (split?.lp ?? 0n);
      amount.reserve += protocol;
    }
  });
  if (transactions.errors.length) throw transactions.errors[0];

  if (refunds.size) throw Error("Surf Lending: unmatched liquidation refund");
  // Fees earned in the window = settlements + closing unpaid - opening unpaid.
  const accruals = await PromisePool.withConcurrency(3).for(active).process(async pool => {
    const { opening, closing, currentCount } = await openInterest(pool, options.startTimestamp, options.endTimestamp, from.number);
    if (!currentCount) {
      // Blockfrost may return 404 for an empty market. Confirm it on the NFT.
      const state = poolState(await cardano.getAddressUtxosByAsset({address: pool.address, asset: pool.nft}), pool);
      if (!state || state.borrowed !== 0n) throw Error("Surf Lending: missing live vaults");
    }
    const settled = realized.get(pool.poolId) ?? { interest: 0n, reserve: 0n, delta: 0n };
    if (closing.principal - opening.principal !== settled.delta)
      throw Error("Surf Lending: unresolved principal movement " + pool.poolId);
    const gross = settled.interest + closing.interest - opening.interest;
    const reserve = settled.reserve + closing.reserve - opening.reserve;
    if (gross < 0n || reserve < 0n || reserve > gross)
      throw Error("Surf Lending: unresolved income adjustment " + pool.poolId);
    if (gross) {
      dailyFees.add(pool.unit, gross, METRIC.BORROW_INTEREST);
      dailyUserFees.add(pool.unit, gross, METRIC.BORROW_INTEREST);
      dailySupplySideRevenue.add(pool.unit, gross - reserve, TO_LENDERS);
      dailyRevenue.add(pool.unit, reserve, TO_RESERVE);
    }
  });
  if (accruals.errors.length) throw accruals.errors[0];
  return { dailyFees, dailyUserFees, dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.CARDANO],
  start: "2026-10-01",
  fetch,
  methodology: {
    Fees: "Liquidation charges plus loan interest adjusted by the change in outstanding interest. Adds ADA staking rewards by earned epoch. Includes applied order charges and service outputs since the September 2026 wallet migration. Excludes external swap fees.",
    UserFees: "Liquidation charges, accrued borrower interest, order charges and loan service fees.",
    Revenue: "Collateral liquidation proceeds and reserve credits plus batcher and service charges retained by SURF before expenses and distributions.",
    SupplySideRevenue: "Pool liquidation proceeds, lender interest, the pool share of opening fees and gross ADA staking rewards from supplied ADA or ADA collateral, before conversion costs.",
  },
  breakdownMethodology: {
    UserFees: {
      [METRIC.LIQUIDATION_FEES]: "Liquidation charges in the loan and collateral assets.",
      [METRIC.BORROW_INTEREST]: "Borrower interest accrued in the reporting window.",
      [BATCHER]: "Order charges at application.",
      [OPEN]: "Both opening fee outputs, excluding third parties.",
      [REPAY]: "Service fee only, excluding swap budget.",
    },
    Fees: {
      [METRIC.LIQUIDATION_FEES]: "Loan asset credited to lenders and collateral charged by SURF.",
      [METRIC.BORROW_INTEREST]: "Settled earnings plus closing unpaid interest less opening unpaid interest.",
      [METRIC.STAKING_REWARDS]: "ADA rewards prorated over the earned epoch.",
      [BATCHER]: "Actual charge on consumed orders.",
      [OPEN]: "Service and pool payments on standard and leveraged borrows.",
      [REPAY]: "Repayment service payment with or without collateral.",
    },
    Revenue: {
      [METRIC.LIQUIDATION_FEES]: "Collateral fee from the processor refund.",
      [TO_RESERVE]: "Reserve credits adjusted for outstanding interest.",
      [BATCHER]: "SURF operates the batcher. Network fees are operating expenses.",
      [OPEN]: "Opening proceeds routed to the SURF service account.",
      [REPAY]: "Service proceeds routed to the SURF service account.",
    },
    SupplySideRevenue: {
      [METRIC.LIQUIDATION_FEES]: "Extra loan asset credited to lenders at liquidation.",
      [TO_LENDERS]: "Accrued interest less the reserve share.",
      [METRIC.STAKING_REWARDS]: "Gross staking income attributed to lenders once, before conversion.",
      [OPEN]: "Opening fee share paid to the pool fee wallet.",
    },
  },
};
export default adapter;
