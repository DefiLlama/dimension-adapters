import * as sdk from "@defillama/sdk";
import { decodePlutusData } from "../../helpers/cardano";
import { processorPayment } from "./carry";
import { historyTx } from "./history";
import pools from "./pools.json";

// Public receipts at https://cardanoscan.io/address/ followed by account below.
// Validate actual outputs rather than computing fees from rounded UI quotes
// (opening 1%, repayment 20% of estimated interest, per-leg ADA minimums).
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

export async function serviceFee(tx: Tx) {
  if (tx.inputs.some(i => !i.reference && !i.collateral && i.address === account)) return;
  // Only the settlement transaction can establish a refund via its
  // processor change out-ref. Public wallet metadata cannot create one.
  let result;
  for (const order of tx.outputs) {
    if (order.collateral || !order.inline_datum || order.address === account) continue;
    const fee = await candidate(tx, order);
    if (!fee) continue;
    // Metadata fixes one pool and operation. Each candidate must independently
    // match the same unique payment outputs. Count those outputs once even
    // when a transaction includes several copies of the order datum.
    if (result && (result.service !== fee.service || result.lp !== fee.lp || result.opening !== fee.opening))
      throw Error("Surf Lending: conflicting service payments");
    result = fee;
  }
  return result;
}

function orderIdentity(order: Output) {
  if (!order?.inline_datum) return;
  // Anyone can send unrelated data to these public addresses. A non-Plutus
  // output cannot identify a service receipt, even if it pays the account.
  let datum;
  try { datum = decodePlutusData(order.inline_datum); } catch { return; }
  if (typeof datum !== "object" || !("fields" in datum) ||
      !((datum.constructor === 2 && datum.fields.length === 8) ||
        (datum.constructor === 3 && datum.fields.length === 5))) return;
  const ref = datum.fields[0];
  if (typeof ref !== "object" || !("fields" in ref) || ref.constructor !== 0 ||
      ref.fields.length !== 2 || typeof ref.fields[0] !== "string" || typeof ref.fields[1] !== "bigint") return;
  const market = markets.get(ref.fields.join(":"));
  if (!market) return;
  const processor = order.address !== market.orderAddress;
  if (processor && (datum.constructor !== 3 || !/^addr1[qv]/.test(order.address))) return;
  let receipt: {id:string; owner:string} | undefined;
  if (processor) {
    const [, fee, loan, owner, time] = datum.fields;
    if (typeof fee !== "bigint" || fee < 0n || typeof loan !== "object" || !("fields" in loan) ||
        loan.constructor !== 0 || loan.fields.length !== 2 || typeof loan.fields[0] !== "string" ||
        loan.fields[0].length !== 64 || typeof loan.fields[1] !== "bigint" || loan.fields[1] < 0n ||
        typeof owner !== "string" || owner.length !== 56 || typeof time !== "bigint" || time < 0n) return;
    receipt = {id:loan.fields.join(":"),owner};
  }
  return { market, processor, receipt, opening: datum.constructor === 2 };
}

async function candidate(tx: Tx, order: Output) {
  if (!order.consumed_by_tx) return;
  const identity = orderIdentity(order);
  if (!identity) return;
  const {market,processor,receipt,opening} = identity;
  const metadata = await cardano.getTxMetadata({ txHash: tx.hash });
  const label = metadata.find(m => String(m.label) === "674")?.json_metadata;
  const data = label?.data;
  const kind = data?.type;
  const pid = Array.isArray(data?.poolId) ? data.poolId.join("") : data?.poolId;
  const matches = (id: ReturnType<typeof orderIdentity>) => id && pid === id.market.poolId && (id.opening
    ? kind === "Borrow" || kind === "Leveraged Borrow"
    : kind === (id.processor ? "Repay With Collateral" : "Repay"));
  // A key-address output alone cannot prove a processor payment.
  const classify = () => {
    if (!matches(identity)) {
      if (processor) return;
      // A different application window may prove the labelled order, or it
      // may never settle. Record the mismatch without assuming future execution.
      const fees = tx.outputs.filter(o => !o.collateral && o.address === account);
      const labelled = tx.outputs.filter(o => !o.collateral && o.address !== account &&
        o.output_index !== order.output_index && matches(orderIdentity(o)));
      if (fees.length === 1 && labelled.length === 1) {
        payment(fees[0], account);
        console.warn("Surf Lending: unresolved service payment " + tx.hash + ":" + fees[0].output_index +
          " labelled for " + tx.hash + ":" + labelled[0].output_index +
          " excluded from applied order " + tx.hash + ":" + order.output_index);
        return;
      }
      throw Error("Surf Lending: verified order metadata mismatch");
    }
    const unique = (address: string | undefined) => {
      const rows = tx.outputs.filter(o => !o.collateral && o.address === address);
      return rows.length === 1 ? rows[0] : undefined;
    };
    if (processor) {
      const o = unique(account);
      if (!o || o.address !== account || o.collateral || o.amount.length !== 1 ||
          o.amount[0].unit !== "lovelace" || !/^\d+$/.test(o.amount[0].quantity) ||
          BigInt(o.amount[0].quantity) < 1000000n) return;
    }
    if (opening && !market.feeAddress) throw Error("Surf Lending: new pool fee destination needs verification " + market.poolId);
    const service = payment(unique(account), account);
    const lp = opening ? payment(unique(market.feeAddress), market.feeAddress) : 0n;
    // Both legs independently round and have a 1 ADA minimum. Exclude any
    // optional third-party output and the refundable swap budget.
    const proportional = (service * 3n + 3n) / 7n;
    const expected = proportional < 1000000n ? 1000000n : proportional;
    if (opening && (lp < expected - 1n || lp > expected + 1n))
      throw Error("Surf Lending: opening split changed");
    return { service, lp, opening };
  };
  if (receipt) {
    const fee = classify();
    if (!fee || !await processorPayment(market,tx.hash,order.address,
        order.consumed_by_tx,receipt.id,receipt.owner,order.output_index)) return;
    return fee;
  }
  const spend = await historyTx(order.consumed_by_tx);
  const pool = (o: Output | Tx["inputs"][number]) => !o.collateral && o.address === market.address &&
    o.amount.some(a => a.unit === market.nft && a.quantity === "1");
  if (!spend.inputs.some(i => !i.reference && !i.collateral && i.address === market.orderAddress &&
      i.tx_hash === tx.hash && i.output_index === order.output_index) ||
      !spend.inputs.some(i => !i.reference && pool(i)) || !spend.outputs.some(pool)) return;
  return classify();
}

// Book at application or processor settlement. Never depend on a later
// refresh of the original payment day or on mutable consumed_by_tx fields.
export async function appliedPayment(spend:Tx, input:Tx["inputs"][number]) {
  if (input.reference || input.collateral || !input.inline_datum) return;
  const parent = await historyTx(input.tx_hash);
  if (!parent.outputs.some(o => !o.collateral && o.address === account)) return;
  const order = parent.outputs.find(o => o.output_index === input.output_index);
  if (!order || order.collateral || order.address !== input.address || order.inline_datum !== input.inline_datum)
    throw Error("Surf Lending: inconsistent payment input");
  const result = await serviceFee({...parent, outputs:parent.outputs.map(o =>
    o === order ? {...o,consumed_by_tx:spend.hash} : o)});
  if (!result) return;
  // The proven order already matched label 674. Only its pool and
  // operation can claim this payment, even across different UTC days.
  const proven = orderIdentity(order)!;
  for (const sibling of parent.outputs) {
    if (sibling === order || sibling.collateral || sibling.address === account) continue;
    const other = orderIdentity(sibling);
    if (!other || other.market.poolId !== proven.market.poolId ||
        other.opening !== proven.opening || other.processor !== proven.processor) continue;
    if (sibling.address !== order.address || !spend.inputs.some(i => !i.reference && !i.collateral &&
        i.tx_hash === parent.hash && i.output_index === sibling.output_index && i.address === sibling.address))
      throw Error("Surf Lending: ambiguous service payment allocation");
  }
  return result;
}
