import * as sdk from "@defillama/sdk";
import { decodePlutusData } from "../../helpers/cardano";
import pools from "./pools.json";

// Public service-fee account after the September 2026 migration. Incoming
// transfers, asset sales, payouts and change are not themselves fees.
export const account = "addr1qypf9hhyc05j3wfewcsjqc43em89jg35j0dy5n8mhzfgx7q77wums6slv90ugxa2fja04j98rt2r2mv5566cj6jmnz8qd82y0y";
const markets = new Map(pools.map(p => [p.poolId, p]));
const cardano = sdk.chains.cardano;
type Tx = Awaited<ReturnType<typeof cardano.getTxUtxos>>;
type Output = Tx["outputs"][number];

function payment(o: Output | undefined, expected: string | undefined) {
  if (!o || !expected || o.address !== expected || o.collateral || o.amount.length !== 1 ||
    o.amount[0].unit !== "lovelace" || !/^\d+$/.test(o.amount[0].quantity) ||
    BigInt(o.amount[0].quantity) < 1000000n) throw Error("Surf Lending: unverified service output");
  return BigInt(o.amount[0].quantity);
}

export async function serviceFee(tx: Tx, refunds: Set<Tx>) {
  if (tx.inputs.some(i => !i.reference && !i.collateral && i.address === account)) return;
  const metadata = await cardano.getTxMetadata({ txHash: tx.hash });
  const label = metadata.find(m => String(m.label) === "674")?.json_metadata;
  if (label?.msg?.[0] === "Surf - Liquidate - Refund remaining collateral") {
    refunds.add(tx);
    return;
  }
  const data = label?.data;
  const kind = data?.type;
  if (!["Borrow", "Leveraged Borrow", "Repay", "Repay With Collateral"].includes(kind)) return;
  const pid = Array.isArray(data.poolId) ? data.poolId.join("") : data.poolId;
  const market = markets.get(pid);
  const output = (index: number) => tx.outputs.find(o => o.output_index === index);
  const order = output(0);
  const opening = kind === "Borrow" || kind === "Leveraged Borrow";
  const processor = kind === "Repay With Collateral";
  if (!market || !order?.inline_datum || order.collateral ||
      (processor ? !order.address.startsWith("addr1v") && !order.address.startsWith("addr1q") : order.address !== market.orderAddress))
    throw Error("Surf Lending: unexpected order address");
  const datum = decodePlutusData(order.inline_datum);
  if (typeof datum !== "object" || !("fields" in datum) || datum.constructor !== (opening ? 2 : 3))
    throw Error("Surf Lending: unexpected order type");
  const ref = datum.fields[0];
  if (typeof ref !== "object" || !("fields" in ref) || ref.constructor !== 0 || ref.fields.length !== 2 ||
      ref.fields.join(":") !== pid) throw Error("Surf Lending: order pool mismatch");
  const index = kind === "Leveraged Borrow" ? 2 : 1;
  const service = payment(output(index), account);
  const lp = opening ? payment(output(index + 1), market.feeAddress) : 0n;
  // Both legs independently round and have a 1 ADA minimum. Exclude any
  // optional third-party output and the refundable swap budget.
  const proportional = (service * 3n + 3n) / 7n;
  const expected = proportional < 1000000n ? 1000000n : proportional;
  if (opening && (lp < expected - 1n || lp > expected + 1n))
    throw Error("Surf Lending: opening split changed");
  return { service, lp, opening };
}
