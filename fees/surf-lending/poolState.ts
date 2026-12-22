import { decodePlutusData, PlutusData } from "../../helpers/cardano";
import type pools from "./pools.json";

type Market = Pick<typeof pools[number], "poolId" | "nft" | "address">;
type Utxo = { address: string; amount: { unit: string; quantity: string }[]; inline_datum: string | null };

export function fields(value: PlutusData, count: number): PlutusData[] {
  if (typeof value !== "object" || !("fields" in value) || value.constructor !== 0 || value.fields.length !== count)
    throw new Error("Surf Lending: unexpected pool datum");
  return value.fields;
}

export function poolState(utxos: Utxo[], pool: Market) {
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
