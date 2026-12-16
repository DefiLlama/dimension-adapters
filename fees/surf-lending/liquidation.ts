import { BPS, YEAR_MS, orderedReads } from "./history";
import * as sdk from "@defillama/sdk";
import { decodePlutusData } from "../../helpers/cardano";
import { account } from "./service";

const cardano = sdk.chains.cardano;
type Tx = Awaited<ReturnType<typeof cardano.getTxUtxos>>;
type Market = {poolId: string; auth?: string; reserveBps?: number};

// The processor spends the vault token at pool settlement. Trace it back
// one hop to the seized loan and forward to the refund spending its change.
export async function liquidation(tx: Tx, pool: Market, principal: bigint, gross: bigint, reserve: bigint) {
  const live = (i: Tx["inputs"][number]) => !i.reference && !i.collateral;
  const hasToken = (i: Tx["inputs"][number]) => live(i) && i.amount.some(a => a.unit === pool.auth && a.quantity === "1");
  const sources = tx.inputs.filter(i => hasToken(i) && /^addr1[qv]/.test(i.address));
  // Ordinary repayments do not include a lender liquidation penalty.
  if (gross * BigInt(pool.reserveBps!) / BPS === reserve) return;
  if (sources.length !== 1) throw Error("Surf Lending: unresolved liquidation " + tx.hash);
  const processor = sources[0].address;
  const change = tx.outputs.filter(o => !o.collateral && o.address === processor);
  if (!change.length) throw Error("Surf Lending: no processor change");
  // Resolve the actual spender even if the refund lands on another UTC day.
  // A source without consumed_by_tx must provide address history instead.
  const spenders = new Set(change.flatMap(o => o.consumed_by_tx ? [o.consumed_by_tx] : []));
  if (!spenders.size) {
    for (const row of await cardano.getAddressTransactions({address:processor}))
      if (row.tx_hash !== tx.hash) spenders.add(row.tx_hash);
  }
  const matched: Tx[] = [];
  const refunds = await orderedReads([...spenders], txHash => cardano.getTxUtxos({txHash}));
  for (const refund of refunds) {
    if (!refund.inputs.some(i => live(i) && i.tx_hash === tx.hash && i.address === processor &&
        change.some(o => o.output_index === i.output_index))) continue;
    if (!refund.outputs.some(o => !o.collateral && o.output_index === 0 && o.address === account)) continue;
    matched.push(refund);
  }
  if (matched.length !== 1) throw Error("Surf Lending: missing or ambiguous refund " + tx.hash);
  const source = sources[0];
  const parent = await cardano.getTxUtxos({txHash: source.tx_hash});
  const vaults = parent.inputs.filter(i => hasToken(i) && i.address === source.address);
  if (vaults.length !== 1 || !vaults[0].inline_datum) throw Error("Surf Lending: missing seized loan");
  const d = decodePlutusData(vaults[0].inline_datum);
  if (typeof d !== "object" || !("fields" in d) || d.constructor !== 0 || d.fields.length !== 9)
    throw Error("Surf Lending: unknown seized loan");
  const [ref,,,,,asset,rate,start,amount] = d.fields;
  if (typeof ref !== "object" || !("fields" in ref) || ref.fields.join(":") !== pool.poolId ||
      typeof asset !== "object" || !("fields" in asset) || asset.fields.length !== 2 ||
      !asset.fields.every(f => typeof f === "string") || typeof rate !== "bigint" || rate < 0n ||
      typeof start !== "bigint" || start < 0n || amount !== principal) throw Error("Surf Lending: wrong seized loan");
  const {invalid_hereafter: slot, valid_contract: valid} = await cardano.blockfrost({path: "/txs/" + source.tx_hash});
  if (valid !== true || !/^\d+$/.test(slot)) throw Error("Surf Lending: missing liquidation cutoff");
  const elapsed = (BigInt(slot) + BigInt(cardano.SHELLEY_SLOT_OFFSET)) * 1000n - start;
  const interest = principal * (rate * elapsed / YEAR_MS) / BPS;
  if (elapsed < 0n || interest > gross || interest * BigInt(pool.reserveBps!) / BPS !== reserve)
    throw Error("Surf Lending: liquidation interest mismatch");
  // Output zero is the staker charge. Ignore token min-ADA, admin swap
  // reimbursement, borrower refunds and any other change to the fee wallet.
  const unit = asset.fields.join("") || "lovelace";
  const out = matched[0].outputs.find(o => o.output_index === 0 && !o.collateral && o.address === account);
  const fees = out?.amount.filter(a => a.unit === unit);
  if (!fees || fees.length !== 1 || !/^[1-9]\d*$/.test(fees[0].quantity) ||
      out!.amount.some(a => a.unit !== unit && a.unit !== "lovelace")) throw Error("Surf Lending: liquidation fee missing");

  return {refund: matched[0].hash, unit, service: BigInt(fees[0].quantity), lp: gross - interest};
}
