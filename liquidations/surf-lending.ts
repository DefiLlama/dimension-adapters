import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { decodePlutusData } from "../helpers/cardano";
import { orderedReads } from "../fees/surf-lending/history";
import retired from "./surf-lending/retired.json";
import { fields, poolState } from "../fees/surf-lending/poolState";
import pools from "../fees/surf-lending/pools.json";

const cardano = sdk.chains.cardano;
const label = "Seized collateral";
// Retired scripts are bounded by their historical lifetime. Some markets
// rotated vault credentials before the migration to the current pools.
const markets = [...pools, ...retired];
type Pool = typeof markets[number];

type Input = Awaited<ReturnType<typeof cardano.getTxUtxos>>["inputs"][number];

// SPLASH, ASCEND and HOSKY lack historical Cardano prices on coins.llama.fi.
// Bind each ADA market to its collateral unit and oracle NFT policy.
const adaOracles: Record<string, [string, string]> = {
  "4b8e6ac1ff7c38c855d1bf76309f37f43548ec8de3eaaf294430120056ae1161:1": [
    "ececc92aeaaac1f5b665f567b01baec8bc2771804b4c21716a87a4e353504c415348",
    "655c9dbc5435691ef03acc64fa7c6701cd7ad4ae749599a82504b6f4"
  ],
  "196a4fff6b8fa9663e23ee221d30b6ee1104320a5d8d979fd5983bc81cba3a78:1": [
    "eb7a93ebc321647673490810f618b548d7c24aa64d30ae342dba70760014df10415343454e44",
    "787dd5fdcafcbca379c26a66b06b4d7d01c8458e4601a69e15f05f78"
  ],
  "6377285f571261a992571fbdc3a042ffcd9330a567e524f4c2783a83466ff889:1": [
    "a0028f350aaabe0545fdcb56b039bfb08e4bb4d8c4d7c3c7d481c235484f534b59",
    "03fd801b85ab157610fa9965a4d8904e58ab36175e3c3c34a581b052"
  ],
  "31b1101a422007f8fc4af37787be2185747e1ce8e55ef6568baf887d4d0a5433:2": [
    "eb7a93ebc321647673490810f618b548d7c24aa64d30ae342dba70760014df10415343454e44",
    "ea8ded36e77d9f6050fe8fe6f6c20aef12bd7f7deaff60fb64d2b6cc"
  ]
};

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
  const times = new Map<string, number>();
  const transactions = new Map<string, Set<Pool>>();
  await orderedReads(markets.filter(p => p.from <= to.number && (!("to" in p) || p.to >= from.number)), async pool => {
    const rows = await cardano.getAddressTransactions({
      address: pool.vault, from: from.number, to: to.number,
    }).catch(async error => {
      // Blockfrost returns 404 before a market has its first vault.
      // Confirm independently and propagate failures on known addresses.
      if (!("to" in pool) && String(error).includes("/transactions failed [404]") &&
          await cardano.getAddress({ address: pool.vault }) === null) return [];
      throw error;
    });
    for (const row of rows) {
      if (!Number.isSafeInteger(row.block_time)) throw Error("Surf Lending: missing block time");
      if (row.block_time < options.startTimestamp || row.block_time >= options.endTimestamp) continue;
      times.set(row.tx_hash, row.block_time);
      if (!transactions.has(row.tx_hash)) transactions.set(row.tx_hash, new Set());
      transactions.get(row.tx_hash)!.add(pool);
    }
  });

  const seen = new Set<string>();
  await orderedReads([...transactions], async ([txHash, affected]) => {
    const tx = await cardano.getTxUtxos({ txHash });
    if (tx.hash !== txHash) throw Error("Surf Lending: transaction mismatch");
    const inputs = tx.inputs.filter(i => !i.reference && !i.collateral);
    const outputs = tx.outputs.filter(o => !o.collateral);
    // A market can spend vaults from both sides of a script rotation in one
    // batch. Match its shared orders and debt reduction once across both.
    const groups = new Map<string, { pool: Pool; addresses: Set<string> }>();
    for (const pool of affected) {
      const group = groups.get(pool.poolId);
      if (!group) {
        groups.set(pool.poolId, { pool, addresses: new Set([pool.vault]) });
        continue;
      }
      if (group.pool.auth !== pool.auth || group.pool.orderAddress !== pool.orderAddress ||
          group.pool.nft !== pool.nft || group.pool.address !== pool.address)
        throw Error("Surf Lending: conflicting market configuration");
      group.addresses.add(pool.vault);
    }
    for (const { pool, addresses } of groups.values()) {
      const vaults = inputs.filter(i => addresses.has(i.address) &&
        i.amount.some(a => a.unit === pool.auth && a.quantity === "1"));
      if (!vaults.length) continue;
      const record = (vault: Input) => {
        const { unit, quantity, id } = pledged(pool, vault);
        const key = pool.poolId + "/" + id;
        if (seen.has(key)) throw Error("Surf Lending: repeated loan " + key);
        seen.add(key);
        const oracle = adaOracles[pool.poolId];
        if (oracle && oracle[0] === unit) {
          // The reference input quotes lovelace per raw collateral unit.
          // Skip the 28-byte (56 hex character) Cardano policy ID to get the asset name.
          const nft = oracle[1] + unit.slice(56) + "5f4f5241434c45"; // _ORACLE
          const refs = tx.inputs.filter(i => i.reference && i.amount.some(a => a.unit === nft && a.quantity === "1"));
          if (refs.length !== 1 || !refs[0].inline_datum) throw Error("Surf Lending: missing liquidation oracle");
          const [price, scale, timestamp] = fields(decodePlutusData(refs[0].inline_datum), 3);
          const at = BigInt(times.get(txHash)!) * 1000n;
          // Surf V1 oracle freshness limit at seizure is one hour, in milliseconds.
          if (typeof price !== "bigint" || price <= 0n || typeof scale !== "bigint" || scale <= 0n ||
              typeof timestamp !== "bigint" || timestamp > at || at - timestamp > 3_600_000n)
            throw Error("Surf Lending: invalid liquidation oracle");
          dailyCollateralLiquidated.add("lovelace", quantity * price / scale, label);
        } else {
          dailyCollateralLiquidated.add(unit, quantity, label);
        }
      };

      // Seizure occurs at vault spend. A processor may settle multiple loans
      // later, or carry the debt through migration. Never count that cash again.
      const transferred = outputs.some(o => /^addr1[qv]/.test(o.address) &&
        o.amount.some(a => a.unit === pool.auth && BigInt(a.quantity) > 0n));
      if (transferred) {
        const tags = await cardano.getTxMetadata({ txHash });
        const tag = tags.find(t => t.label === "674" && Array.isArray(t.json_metadata?.msg) &&
          t.json_metadata.msg.some((m: unknown) => typeof m === "string" && /^(Flow|Surf) - Liquidate - /.test(m)));
        // Voluntary repayments and script rotations also move tokens. An
        // unlabelled transfer alone cannot establish a forced liquidation.
        if (tag) {
          const ids = tag.json_metadata.data?.borrowIds;
          if (!Array.isArray(ids) || ids.length % 2) throw Error("Surf Lending: missing loan IDs");
          // Some historical tags list more loans than the transaction spends.
          for (const vault of vaults) {
            const { id } = pledged(pool, vault);
            if (!ids.some((h, i) => i % 2 === 0 && h + ids[i + 1] === id))
              throw Error("Surf Lending: liquidation reference mismatch");
            record(vault);
          }
          continue;
        }
      }

      // The retired pilot missing order configuration had no direct settlements.
      if (!pool.orderAddress || !pool.nft || !pool.address) continue;
      const market = { poolId: pool.poolId, nft: pool.nft, address: pool.address };
      const before = poolState(inputs, market);
      const after = poolState(outputs, market);
      if (!before || !after || after.borrowed >= before.borrowed || after.shares !== before.shares) continue;
      const principal = before.borrowed - after.borrowed;
      // An applied OLiquidate order (constructor 4) spends its vault directly.
      const orders = inputs.filter(i => i.address === pool.orderAddress).map(i => decodePlutusData(i.inline_datum!));
      const direct = orders.filter(o => typeof o === "object" && "fields" in o && o.constructor === 4);
      if (direct.length) {
        let sum = 0n;
        for (const order of direct) {
          if (typeof order !== "object" || !("fields" in order) || order.fields.length !== 4 ||
              fields(order.fields[0], 2).join(":") !== pool.poolId) throw Error("Surf Lending: invalid liquidation order");
          const id = fields(order.fields[3], 2).join(":");
          const matches = vaults.filter(v => pledged(pool, v).id === id);
          if (matches.length !== 1) throw Error("Surf Lending: unmatched liquidation order");
          sum += pledged(pool, matches[0]).principal;
          record(matches[0]);
        }
        if (sum !== principal || vaults.length !== direct.length) throw Error("Surf Lending: wrong direct principal");
        continue;
      }
    }
  });
  return { dailyCollateralLiquidated };
};

const description = "Gross pledged collateral on the UTC day the vault is seized. Direct liquidations match an applied liquidation order and pool debt reduction. Forced liquidations match the spent vault, authentication token transfer and Flow or Surf liquidation metadata by loan ID. SPLASH, ASCEND and HOSKY in the mapped ADA markets are converted to ADA using the liquidation transaction’s oracle reference. Excludes extra ADA, voluntary repayments, fees and downstream swaps.";
const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.CARDANO],
  start: "2025-07-15",
  pullHourly: true,
  fetch,
  methodology: { CollateralLiquidated: description },
  breakdownMethodology: { CollateralLiquidated: { [label]: description } },
};
export default adapter;
