import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { decodePlutusData } from "../helpers/cardano";
import { orderedReads } from "../fees/surf-lending/history";
import { origin } from "../fees/surf-lending/carry";
import { fields, poolState } from "../fees/surf-lending/poolState";
import pools from "../fees/surf-lending/pools.json";

const cardano = sdk.chains.cardano;
const label = "Seized collateral";
type Pool = typeof pools[number];

type Input = Awaited<ReturnType<typeof cardano.getTxUtxos>>["inputs"][number];

function pledged(pool: Pool, vault: Input) {
  const [market, loan,,, quantity, asset,,, principal] = fields(decodePlutusData(vault.inline_datum!), 9);
  const [policy, name] = fields(asset, 2);
  if (fields(market, 2).join(":") !== pool.poolId || typeof quantity !== "bigint" || quantity <= 0n ||
      typeof principal !== "bigint" || principal <= 0n || typeof policy !== "string" || typeof name !== "string")
    throw Error("Surf Lending: invalid loan");
  const unit = policy + name || "lovelace";
  // The original script output also carries extra ADA for min-ADA.
  const held = vault.amount.filter(a => a.unit === unit);
  if (held.length !== 1 || !/^\d+$/.test(held[0].quantity) || BigInt(held[0].quantity) < quantity)
    throw Error("Surf Lending: unbacked collateral");
  return { unit, quantity, principal, id: fields(loan, 2).join(":") };
}

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances();
  const from = await cardano.getBlockAtTimestamp({ timestamp: options.startTimestamp });
  const to = await cardano.getBlockAtTimestamp({ timestamp: options.endTimestamp });
  const settlements = new Map<string, Set<Pool>>();
  await orderedReads(pools.filter(p => p.from <= to.number), async pool => {
    const rows = await cardano.getAddressTransactions({
      address: pool.address, from: from.number, to: to.number,
    });
    for (const row of rows) {
      if (!Number.isSafeInteger(row.block_time)) throw Error("Surf Lending: missing block time");
      if (row.block_time < options.startTimestamp || row.block_time >= options.endTimestamp) continue;
      if (!settlements.has(row.tx_hash)) settlements.set(row.tx_hash, new Set());
      settlements.get(row.tx_hash)!.add(pool);
    }
  });

  const seen = new Set<string>();
  await orderedReads([...settlements], async ([txHash, markets]) => {
    const tx = await cardano.getTxUtxos({ txHash });
    if (tx.hash !== txHash) throw Error("Surf Lending: settlement mismatch");
    for (const pool of markets) {
      const before = poolState(tx.inputs.filter(i => !i.reference && !i.collateral), pool);
      const after = poolState(tx.outputs.filter(o => !o.collateral), pool);
      if (!before || !after || after.borrowed >= before.borrowed || after.shares !== before.shares) continue;
      const reserve = after.reserve - before.reserve;
      const lenders = after.supplied - before.supplied;
      if (reserve < 0n || lenders < 0n) throw Error("Surf Lending: invalid repayment");
      const inputs = tx.inputs.filter(i => !i.reference && !i.collateral);
      const principal = before.borrowed - after.borrowed;
      const record = (vault: Input) => {
        const ref = vault.tx_hash + ":" + vault.output_index;
        if (seen.has(ref)) throw Error("Surf Lending: repeated vault " + ref);
        seen.add(ref);
        const { unit, quantity } = pledged(pool, vault);
        dailyCollateralLiquidated.add(unit, quantity, label);
      };

      // An applied OLiquidate order (constructor 4) spends its vault directly.
      const orders = inputs.filter(i => i.address === pool.orderAddress).map(i => decodePlutusData(i.inline_datum!));
      const direct = orders.filter(o => typeof o === "object" && "fields" in o && o.constructor === 4);
      const tokens = inputs.filter(i => i.amount.some(a => a.unit === pool.auth && a.quantity === "1"));
      if (direct.length) {
        const vaults = tokens.filter(i => i.address === pool.vault);
        let sum = 0n;
        for (const order of direct) {
          if (typeof order !== "object" || !("fields" in order) || order.fields.length !== 4 ||
              fields(order.fields[0], 2).join(":") !== pool.poolId) throw Error("Surf Lending: invalid liquidation order");
          const id = fields(order.fields[3], 2).join(":");
          const matches = vaults.filter(v => pledged(pool,v).id === id);
          if (matches.length !== 1) throw Error("Surf Lending: unmatched liquidation order");
          sum += pledged(pool, matches[0]).principal;
          record(matches[0]);
        }
        if (sum !== principal || vaults.length !== direct.length) throw Error("Surf Lending: wrong direct principal");
        continue;
      }

      // Both forced liquidation and voluntary collateral repayment move the
      // vault token to a processor. Trace the exact spent token to the script.
      const processors = tokens.filter(i => /^addr1[qv]/.test(i.address));
      if (!processors.length) continue;
      if (processors.length !== 1) throw Error("Surf Lending: ambiguous processor settlement");
      const source = processors[0];
      const loan = await origin(pool, source.address, source);
      if (!loan || loan.principal !== principal) throw Error("Surf Lending: unmatched settlement");
      const tags = await cardano.getTxMetadata({ txHash: loan.ref.tx_hash });
      const liquidation = tags.find(t => t.label === "674" && t.json_metadata?.msg?.some(
        (m: unknown) => typeof m === "string" && m.startsWith("Surf - Liquidate - ")));
      if (liquidation) {
        // Surf splits each borrow reference into its 64-character hash and :index.
        const ids = liquidation.json_metadata.data?.borrowIds;
        if (!Array.isArray(ids) || !ids.some((h, i) => i % 2 === 0 && h + ids[i + 1] === loan.id))
          throw Error("Surf Lending: liquidation reference mismatch");
        record(loan.vault);
      } else {
        const closing = await cardano.getTxMetadata({ txHash });
        if (!closing.some(t => t.label === "674" && t.json_metadata?.msg?.some(
          (m: unknown) => typeof m === "string" && m.startsWith("Surf - Repay with Collateral - "))))
          throw Error("Surf Lending: unknown processor settlement " + txHash);
      }
    }
  });
  return { dailyCollateralLiquidated };
};

const description = "Gross collateral of liquidated loans on the Cardano pool settlement date, including direct orders and forced sales with a verified processor path and matching Surf liquidation reference. Excludes extra ADA deposits. No separate addition for debt, fees or swaps.";
const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.CARDANO],
  start: "2026-10-01",
  pullHourly: false,
  fetch,
  methodology: { CollateralLiquidated: description },
  breakdownMethodology: { CollateralLiquidated: { [label]: description } },
};
export default adapter;
