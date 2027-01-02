import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getTronscanTrxTransfers, TronscanTrxTransfer } from "../../helpers/tron";

// Receives every payment of the shop without an account, shown to each buyer on https://dash.tronergy.io/buy
const SHOP_WALLET = "TCbTQGpXqd1Tcw3SuBQcAMqipVLkWTijnJ";
// Tronergy's own wallet. It sends the refunds and made the first test payment, so its payments are not fees.
const REFUND_WALLET = "TV5R5JTud2iTkneKT8MFShxPGkRw5TaHit";
const REFUND_LOOKBACK_SECONDS = 7 * 86400;

const FEES_LABEL = "Energy Rental Fees";

const succeeded = (tx: TronscanTrxTransfer) => tx.revert !== 1 && (!tx.contract_ret || tx.contract_ret === "SUCCESS");
const trx = (tx: TronscanTrxTransfer) => Number(tx.amount) / 1e6;

async function fetch({ createBalances, fromTimestamp, endTimestamp }: FetchOptions) {
  // The next period starts at endTimestamp, so a transfer at that moment belongs to it
  const isInPeriod = (tx: TronscanTrxTransfer) => tx.block_timestamp >= fromTimestamp * 1000 && tx.block_timestamp < endTimestamp * 1000;
  const earlier = fromTimestamp - REFUND_LOOKBACK_SECONDS;
  const payments = (await getTronscanTrxTransfers({ address: SHOP_WALLET, fromTimestamp: earlier, endTimestamp, direction: "2" }))
    .filter((tx) => succeeded(tx) && tx.from !== REFUND_WALLET);
  const sent = (await getTronscanTrxTransfers({ address: REFUND_WALLET, fromTimestamp, endTimestamp, direction: "1" }))
    .filter((tx) => succeeded(tx) && isInPeriod(tx));

  const paidBy: Record<string, number> = {};
  let paid = 0;
  for (const tx of payments) {
    paidBy[tx.from] = (paidBy[tx.from] ?? 0) + trx(tx);
    if (isInPeriod(tx)) paid += trx(tx);
  }
  const refunded = sent.filter((tx) => trx(tx) <= (paidBy[tx.to] ?? 0)).reduce((sum, tx) => sum + trx(tx), 0);

  const dailyFees = createBalances();
  dailyFees.addCGToken("tron", paid - refunded, FEES_LABEL);
  return { dailyFees };
}

const methodology = {
  Fees: "TRX paid to Tronergy's shop wallet for TRON energy, minus refunds and Tronergy's own payments. Orders of customers with a prepaid account are not included.",
};

const breakdownMethodology = {
  Fees: { [FEES_LABEL]: "TRX paid by buyers for TRON energy, minus refunds and Tronergy's own payments." },
};

const adapter: SimpleAdapter = {
  version: 2,
  // Each run reads the payments of the 7 days before to match refunds, and Tronscan limits requests: once a day is enough
  pullHourly: false,
  fetch,
  chains: [CHAIN.TRON],
  start: "2026-12-24", // first payment to the shop wallet
  methodology,
  breakdownMethodology,
  // Most of the fees go to energy providers, but that part cannot be read on-chain yet, so no split is published
  skipBreakdownValidation: true,
  // a refund can be larger than the payments of its day
  allowNegativeValue: true,
};

export default adapter;
