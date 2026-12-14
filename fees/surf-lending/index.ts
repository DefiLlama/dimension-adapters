import * as sdk from "@defillama/sdk";
import PromisePool from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { decodePlutusData, PlutusData } from "../../helpers/cardano";
import { METRIC } from "../../helpers/metrics";
import pools from "./pools.json";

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

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const from = await cardano.getBlockAtTimestamp({ timestamp: options.startTimestamp });
  const to = await cardano.getBlockAtTimestamp({ timestamp: options.endTimestamp });
  const active = pools.filter(p => p.from <= to.number && (!p.to || p.to >= from.number));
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

  const transactions = await PromisePool.withConcurrency(4).for([...marketsByTx]).process(async ([txHash, markets]) => {
    const tx = await cardano.getTxUtxos({ txHash });
    for (const pool of markets) {
      const before = poolState(tx.inputs.filter(i => !i.reference && !i.collateral), pool);
      const after = poolState(tx.outputs.filter(o => !o.collateral), pool);
      // ApplyRepay and ApplyLiquidate reduce principal without minting or burning cTokens.
      // The pool validator credits interest to reserves and compounds the remainder into supply.
      if (!before || !after || after.borrowed >= before.borrowed || after.shares !== before.shares) continue;
      const lenders = after.supplied - before.supplied;
      const protocol = after.reserve - before.reserve;
      if (lenders < 0n || protocol < 0n) throw new Error(`Surf Lending: unexpected repayment accounting in ${txHash}`);
      dailyFees.add(pool.unit, lenders + protocol, METRIC.BORROW_INTEREST);
      dailySupplySideRevenue.add(pool.unit, lenders, TO_LENDERS);
      dailyRevenue.add(pool.unit, protocol, TO_RESERVE);
    }
  });
  if (transactions.errors.length) throw transactions.errors[0];
  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.CARDANO],
  start: "2025-07-15",
  fetch,
  methodology: {
    Fees: "Borrow interest realized on repayments and liquidations. Excludes unpaid interest, batcher charges, staking rewards and fees on external swaps.",
    UserFees: "Interest paid by borrowers when principal is settled.",
    Revenue: "Share of realized interest credited to pool reserves, before any subsequent distributions.",
    SupplySideRevenue: "Share of realized interest credited to lenders through cToken appreciation.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.BORROW_INTEREST]: "Total increase in supplied assets and reserves on principal reductions with unchanged cToken supply." },
    Revenue: { [TO_RESERVE]: "Increase in pool reserves at settlement." },
    SupplySideRevenue: { [TO_LENDERS]: "Increase in supplied assets at settlement." },
  },
};
export default adapter;
