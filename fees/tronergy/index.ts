import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getTronscanTrxTransfers, TronscanTrxTransfer } from "../../helpers/tron";

// Receives every payment of the shop without an account, shown to each buyer on https://dash.tronergy.io/buy
const SHOP_WALLET = "TCbTQGpXqd1Tcw3SuBQcAMqipVLkWTijnJ";
// Tronergy's own wallet. It sends the refunds and made the first test payment, so its payments are not fees.
const REFUND_WALLET = "TV5R5JTud2iTkneKT8MFShxPGkRw5TaHit";
const REFUND_LOOKBACK_SECONDS = 7 * 86400;

// Tronergy resells energy that it buys from providers. Their part cannot be read from the shop wallet:
// it was 96% of the payments delivered from 2026-12-24 to 2027-01-01, by Tronergy's own books.
const PROVIDER_SHARE = 0.96;

const FEES_LABEL = "Energy Rental Fees";
const REVENUE_LABEL = "Energy Rental Fees To Protocol";
const SUPPLY_LABEL = "Energy Rental Fees To Providers";

const succeeded = (tx: TronscanTrxTransfer) => tx.revert !== 1 && (!tx.contract_ret || tx.contract_ret === "SUCCESS");
const trx = (tx: TronscanTrxTransfer) => Number(tx.amount) / 1e6;

async function fetch({ createBalances, fromTimestamp, endTimestamp }: FetchOptions) {
  const earlier = fromTimestamp - REFUND_LOOKBACK_SECONDS;
  const payments = (await getTronscanTrxTransfers({ address: SHOP_WALLET, fromTimestamp: earlier, endTimestamp, direction: "2" }))
    .filter((tx) => succeeded(tx) && tx.from !== REFUND_WALLET);
  const sent = (await getTronscanTrxTransfers({ address: REFUND_WALLET, fromTimestamp, endTimestamp, direction: "1" })).filter(succeeded);

  const paidBy: Record<string, number> = {};
  let paid = 0;
  for (const tx of payments) {
    paidBy[tx.from] = (paidBy[tx.from] ?? 0) + trx(tx);
    if (tx.block_timestamp >= fromTimestamp * 1000 && tx.block_timestamp < endTimestamp * 1000) paid += trx(tx);
  }
  const refunded = sent.filter((tx) => trx(tx) <= (paidBy[tx.to] ?? 0)).reduce((sum, tx) => sum + trx(tx), 0);

  const fees = paid - refunded;
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();
  dailyFees.addCGToken("tron", fees, FEES_LABEL);
  dailyRevenue.addCGToken("tron", fees * (1 - PROVIDER_SHARE), REVENUE_LABEL);
  dailySupplySideRevenue.addCGToken("tron", fees * PROVIDER_SHARE, SUPPLY_LABEL);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
}

const methodology = {
  Fees: "TRX paid to Tronergy's shop wallet for TRON energy, minus refunds and Tronergy's own payments. Orders of customers with a prepaid account are not included.",
  Revenue: "The estimated 4% of the fees that Tronergy keeps after it pays the energy providers.",
  ProtocolRevenue: "The estimated 4% of the fees that Tronergy keeps after it pays the energy providers.",
  SupplySideRevenue: "The estimated 96% of the fees that goes to the energy providers.",
};

const breakdownMethodology = {
  Fees: { [FEES_LABEL]: "TRX paid by buyers for TRON energy, minus refunds and Tronergy's own payments." },
  Revenue: { [REVENUE_LABEL]: "Estimated part kept by Tronergy (4%)." },
  ProtocolRevenue: { [REVENUE_LABEL]: "Estimated part kept by Tronergy (4%)." },
  SupplySideRevenue: { [SUPPLY_LABEL]: "Estimated part paid to the energy providers (96%)." },
};

const adapter: SimpleAdapter = {
  // refunds are matched with the payments of the days before, so one run for a full UTC day
  version: 1,
  fetch,
  chains: [CHAIN.TRON],
  start: "2026-12-24", // first payment to the shop wallet
  methodology,
  breakdownMethodology,
  // a refund can be larger than the payments of its day
  allowNegativeValue: true,
};

export default adapter;
