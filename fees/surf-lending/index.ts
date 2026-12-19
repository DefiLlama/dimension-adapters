import rewardAccounts from "./rewards.json";
import { httpGet } from "../../utils/fetchURL";
import { pendingDelta, processorPath, Settlement, verifyPending } from "./carry";
import { liquidation } from "./liquidation";
import * as sdk from "@defillama/sdk";
import PromisePool from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { decodePlutusData, PlutusData } from "../../helpers/cardano";
import { METRIC } from "../../helpers/metrics";
import pools from "./pools.json";
import { openInterest } from "./accrual";
import { appliedPayment } from "./service";

const BATCHER = "Order Processing";
const OPEN = "Loan Opening";
const REPAY = "Repayment Service";

// Live markets from https://surflending.org/api/getPoolIds; `from` is the pool creation block.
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

// Shelley epoch 208 began 2020-07-29 21:44:51 UTC; epochs last 5 days.
const EPOCH_SECONDS = 432000;
const SHELLEY_START = 1596059091;
const epochOf = (timestamp: number) => 208 + Math.floor((timestamp - SHELLEY_START) / EPOCH_SECONDS);
const epochStart = (epoch: number) => SHELLEY_START + (epoch - 208) * EPOCH_SECONDS;
type Reward = { epoch: number; amount: string; type: string };

async function memberRewards(stake: string, fromEpoch: number) {
  const rewards: Reward[] = [];
  for (let page = 1; ; page++) {
    const rows: Reward[] = await cardano.blockfrost({
      path: `/accounts/${stake}/rewards`, params: { order: "desc", count: 100, page }, allowNotFound: true,
    }) ?? [];
    rewards.push(...rows);
    if (rows.length < 100 || rows[rows.length - 1].epoch < fromEpoch) return rewards.filter(r => r.type === "member");
  }
}

// Rewards earned in epoch e are paid at the start of epoch e + 2 and are spread over that epoch,
// so a window's rewards are already published when it runs.
async function stakingIncome(stake: string, start: number, end: number) {
  let total = 0n;
  for (const { epoch, amount } of await memberRewards(stake, epochOf(start) - 2)) {
    const paidFrom = epochStart(epoch + 2);
    const paidBy = (at: number) => BigInt(amount) * BigInt(Math.min(EPOCH_SECONDS, Math.max(0, at - paidFrom))) / BigInt(EPOCH_SECONDS);
    total += paidBy(end) - paidBy(start);
  }
  return total;
}

async function warnOnMarketChanges() {
  const { poolIds } = await httpGet("https://surflending.org/api/getPoolIds");
  const known = pools.map(p => p.poolId);
  if (poolIds.length !== known.length || known.some(id => !poolIds.includes(id)))
    console.warn("Surf Lending: market list changed, update pools.json. Live markets:", poolIds);
}

function matchesApply(kind: number, shares: bigint, debt: bigint) {
  if (kind === 0 || kind === 1) return debt === 0n && (kind === 0 ? shares > 0n : shares < 0n);
  return shares === 0n && (kind === 2 ? debt > 0n : (kind === 3 || kind === 4) && debt < 0n);
}

const fetch = async (options: FetchOptions) => {
  await warnOnMarketChanges().catch(e => console.warn("Surf Lending: market list check failed:", e.message));
  const dailyHoldersRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const from = await cardano.getBlockAtTimestamp({ timestamp: options.startTimestamp });
  const to = await cardano.getBlockAtTimestamp({ timestamp: options.endTimestamp });
  const active = pools.filter(p => p.from <= to.number);
  // Stake accounts of the pools and vaults: rewards on supplied ADA and ADA collateral go to lenders.
  const stakes = [...rewardAccounts.current, ...rewardAccounts.retired];
  const income = await PromisePool.withConcurrency(4).for(stakes).process(stake =>
    stakingIncome(stake, options.startTimestamp, options.endTimestamp));
  if (income.errors.length) throw income.errors[0];
  const staking = income.results.reduce((a, b) => a + b, 0n);
  if (staking) {
    dailyFees.add("lovelace", staking, METRIC.STAKING_REWARDS);
    dailySupplySideRevenue.add("lovelace", staking, METRIC.STAKING_REWARDS);
  }
  // 99% of fee-wallet income goes to SURF stakers, the rest to treasury (SURF admin STAKING_REWARDS_DIST_RATIO).
  const allocate = (unit: string, amount: bigint, label: string) => {
    const holders = amount * 99n / 100n;
    if (holders) dailyHoldersRevenue.add(unit, holders, label);
    dailyProtocolRevenue.add(unit, amount - holders, label);
  };
  const charge = (label: string, amount: bigint, lp = 0n) => {
    dailyFees.add("lovelace", amount + lp, label);
    dailyUserFees.add("lovelace", amount + lp, label);
    dailyRevenue.add("lovelace", amount, label);
    if (label === BATCHER) dailyProtocolRevenue.add("lovelace", amount, label);
    else allocate("lovelace", amount, label);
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

  const usedRefunds = new Set<string>();
  const payouts = new Map<string, Settlement[]>();
  const paid = new Set<string>();
  const recognize = async (spend: Awaited<ReturnType<typeof cardano.getTxUtxos>>, input: typeof spend.inputs[number]) => {
    const fee = await appliedPayment(spend,input);
    if (!fee || paid.has(input.tx_hash)) return;
    paid.add(input.tx_hash);
    charge(fee.opening ? OPEN : REPAY, fee.service, fee.lp);
  };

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
        // Only orders the pool applies earn the batcher fee; placed, cancelled or referenced orders don't.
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
          if (!matchesApply(order.constructor, after.shares - before.shares, after.borrowed - before.borrowed))
            throw Error("Surf Lending: order and pool transition disagree");
          if (order.constructor === 2 || order.constructor === 3) await recognize(tx,input);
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
      const principal = before.borrowed - after.borrowed;
      const processors = tx.inputs.filter(i => !i.reference && !i.collateral && /^addr1[qv]/.test(i.address) &&
        i.amount.some(a => a.unit === pool.auth && a.quantity === "1"));
      if (processors.length > 1) throw Error("Surf Lending: ambiguous settlement");
      if (processors.length) {
        for (const spend of await processorPath(pool,tx,processors[0])) {
          for (const input of spend.inputs) {
            if (input.address === processors[0].address && !input.amount.some(a => a.unit === pool.auth))
              await recognize(spend,input);
          }
        }
        const list = payouts.get(pool.poolId) ?? [];
        list.push({source: processors[0], hash: txHash, principal});
        payouts.set(pool.poolId, list);
      }
      const split = await liquidation(tx, pool, principal, lenders + protocol, protocol);
      if (split) {
        if (usedRefunds.has(split.refund)) throw Error("Surf Lending: reused refund");
        usedRefunds.add(split.refund);
        for (const balance of [dailyFees, dailyUserFees]) {
          balance.add(pool.unit, split.lp, METRIC.LIQUIDATION_FEES);
          balance.add(split.unit, split.service, METRIC.LIQUIDATION_FEES);
        }
        dailySupplySideRevenue.add(pool.unit, split.lp, METRIC.LIQUIDATION_FEES);
        allocate(split.unit, split.service, METRIC.LIQUIDATION_FEES);
        dailyRevenue.add(split.unit, split.service, METRIC.LIQUIDATION_FEES);
      }
      amount.interest += lenders + protocol - (split?.lp ?? 0n);
      amount.reserve += protocol;
    }
  });
  if (transactions.errors.length) throw transactions.errors[0];

  // Fees earned in the window = settlements + closing unpaid - opening unpaid.
  const accruals = await PromisePool.withConcurrency(3).for(active).process(async pool => {
    const { opening, closing, currentCount, events, remember, inherited } = await openInterest(pool, options.startTimestamp, options.endTimestamp, from, to);
    if (!currentCount) {
      // Blockfrost may return 404 for an empty market. Confirm it on the NFT.
      const state = poolState(await cardano.getAddressUtxosByAsset({address: pool.address, asset: pool.nft}), pool);
      if (!state) throw Error("Surf Lending: missing live pool");
      await verifyPending(pool,state.borrowed);
    }
    const settled = realized.get(pool.poolId) ?? { interest: 0n, reserve: 0n, delta: 0n };
    const carry = await pendingDelta(pool,events,payouts.get(pool.poolId) ?? [],options.startTimestamp);
    if (closing.principal - opening.principal + carry.principal !== settled.delta)
      throw Error("Surf Lending: unresolved principal movement " + pool.poolId);
    const gross = settled.interest + closing.interest - opening.interest + carry.interest - inherited.interest;
    const reserve = settled.reserve + closing.reserve - opening.reserve + carry.reserve - inherited.reserve;
    if (gross < 0n || reserve < 0n || reserve > gross)
      throw Error("Surf Lending: unresolved income adjustment " + pool.poolId);
    remember();
    if (gross) {
      dailyFees.add(pool.unit, gross, METRIC.BORROW_INTEREST);
      dailyUserFees.add(pool.unit, gross, METRIC.BORROW_INTEREST);
      dailySupplySideRevenue.add(pool.unit, gross - reserve, TO_LENDERS);
      dailyProtocolRevenue.add(pool.unit, reserve, TO_RESERVE);
      dailyRevenue.add(pool.unit, reserve, TO_RESERVE);
    }
  });
  if (accruals.errors.length) throw accruals.errors[0];
  return { dailyFees, dailyUserFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // each run rebuilds vault history from live UTxOs, too heavy to repeat per hour
  chains: [CHAIN.CARDANO],
  start: "2026-10-01",
  fetch,
  methodology: {
    Fees: "Liquidation charges plus loan interest adjusted by the change in outstanding interest. Adds ADA staking rewards, spread over the epoch in which they are paid. Includes applied order charges and verified service payments at application or processor settlement, excluding cancelled and unverified orders even when their opening charge was retained. Includes contractual prepaid interest at origination. Excludes external swap fees, excess refund change, residual vault deposits and unused repayment buffers.",
    UserFees: "Liquidation charges, accrued borrower interest, order charges and loan service fees.",
    Revenue: "Collateral liquidation proceeds and reserve credits plus batcher and service charges before attribution to SURF stakers and treasury.",
    HoldersRevenue: "99% of fee-wallet service and liquidation income allocated to SURF stakers at source.",
    ProtocolRevenue: "Treasury remainder, lender reserve share and applied order charges before network costs.",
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
      [METRIC.STAKING_REWARDS]: "ADA staking rewards, spread over the epoch in which they are paid (two epochs after they are earned).",
      [BATCHER]: "Actual charge on consumed orders.",
      [OPEN]: "Service and pool payments on standard and leveraged borrows.",
      [REPAY]: "Repayment service payment. Collateral repayments require the funding output spent with the matching authenticated vault token.",
    },
    Revenue: {
      [METRIC.LIQUIDATION_FEES]: "Collateral fee from the processor refund.",
      [TO_RESERVE]: "Reserve credits adjusted for outstanding interest.",
      [BATCHER]: "SURF operates the batcher. Network fees are operating expenses.",
      [OPEN]: "Opening proceeds routed to the SURF service account.",
      [REPAY]: "Service proceeds routed to the SURF service account.",
    },
    HoldersRevenue: {
      [OPEN]: "Staker allocation of opening charges.",
      [REPAY]: "Staker allocation of repayment charges.",
      [METRIC.LIQUIDATION_FEES]: "Staker allocation of collateral fees.",
    },
    ProtocolRevenue: {
      [OPEN]: "Treasury portion of opening charges.",
      [REPAY]: "Treasury portion of repayment charges.",
      [METRIC.LIQUIDATION_FEES]: "Treasury portion of collateral fees.",
      [TO_RESERVE]: "Reserve portion of accrued interest.",
      [BATCHER]: "Retained order processing fees.",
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
