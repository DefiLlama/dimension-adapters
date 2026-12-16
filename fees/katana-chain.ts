import { Dependencies, FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";
import { getVaultCountersAccruedWei } from "../helpers/ethereum-l2";
import { METRIC } from "../helpers/metrics";

const CG_TOKEN = 'ethereum';
const OPERATOR_FEE_LABEL = 'Transaction Operator Fees';
const BATCH_COSTS = 'Ethereum L1 Batch Posting Costs';
const NET_FEES = 'Transaction Fees Net Of L1 Costs';
// OP-stack OperatorFeeVault (Isthmus). Katana charges an operator fee on every non-deposit tx on top
// of the gas price, so it never shows up in gas_price * gas_used. The vault withdraws into the
// BaseFeeVault, so don't add that vault's counters here or every withdrawal is counted twice.
const OPERATOR_FEE_VAULT = '0x420000000000000000000000000000000000001b';
const L1_BLOCK = '0x4200000000000000000000000000000000000015';
// dispatcherWallet() of the Katana Perps exchange 0x62230cea619f734cc215bb8074bbf07be4eb633e. Since the fee vaults'
// recipient, the Safe 0x7990513f4d64d57524a0b2519759f53b0cb1aebd, first funded it (tx 0x549e1ef8..., 2026-05-30 15:26:56
// UTC) its only ETH comes from that Safe, so from then on its gas and operator fees are the chain's own fee income paid
// back to it, not fees paid by users. Before that it was funded from outside the Safe and its fees count as user fees.
const PERPS_DISPATCHER = '0xbe818e593e8b961c466523e8c1b7d3111b87cca2';
const DISPATCHER_SAFE_FUNDED_FROM = 1780154816;
// Katana's batcher and batch inbox on Ethereum: https://ethbeat.org/layer2s/projects/katana
const BATCHER = '0x1ffda89c755f6d4af069897d77ccabb580fd412a';
const BATCH_INBOX = '0x000d4411cdeb152378626b5c5e33fd5d6808939a';

async function getBatchPostingCost({ startTimestamp, endTimestamp }: FetchOptions): Promise<bigint> {
  const [costs] = await queryAllium(`
    SELECT
      TO_VARCHAR(COALESCE(SUM(receipt_gas_used * receipt_effective_gas_price
        + COALESCE(receipt_blob_gas_used, 0) * COALESCE(receipt_blob_gas_price, 0)), 0)) AS batch_posting_wei,
      (SELECT COUNT(*) FROM ethereum.raw.transactions
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 60})) AS txs_after_window
    FROM ethereum.raw.transactions
    WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})
      AND from_address = '${BATCHER}' AND to_address = '${BATCH_INBOX}'
  `);
  if (!costs || !(Number(costs.txs_after_window) > 0))
    throw new Error(`katana: Allium has not indexed Ethereum past ${new Date(endTimestamp * 1000).toISOString()}`);
  return BigInt(costs.batch_posting_wei);
}

const fetch = async (options: FetchOptions) => {
  // Deposit txs pay no gas price and no operator fee; every other tx pays it.
  const isDispatcher = `(from_address = '${PERPS_DISPATCHER}' AND block_timestamp >= TO_TIMESTAMP_NTZ(${DISPATCHER_SAFE_FUNDED_FROM}))`;
  const query = `
    SELECT
      TO_VARCHAR(COALESCE(SUM(IFF(NOT ${isDispatcher}, gas_price * receipt_gas_used, 0)), 0)) AS tx_fees,
      TO_VARCHAR(COALESCE(SUM(IFF(gas_price > 0, receipt_gas_used, 0)), 0)) AS operator_fee_gas,
      TO_VARCHAR(COALESCE(SUM(IFF(gas_price > 0 AND ${isDispatcher}, receipt_gas_used, 0)), 0)) AS dispatcher_gas,
      COUNT_IF(gas_price > 0) AS operator_fee_txs,
      COUNT_IF(gas_price > 0 AND ${isDispatcher}) AS dispatcher_txs,
      (SELECT COUNT(*) FROM katana.raw.transactions
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 60})) AS txs_after_window
    FROM katana.raw.transactions
    WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `;

  const [res, operatorFeesWei, batchPostingWei, operatorFeeScalar, operatorFeeConstant] = await Promise.all([
    queryAllium(query),
    getVaultCountersAccruedWei(options, [OPERATOR_FEE_VAULT]),
    getBatchPostingCost(options),
    options.api.call({ target: L1_BLOCK, abi: 'uint32:operatorFeeScalar' }),
    options.api.call({ target: L1_BLOCK, abi: 'uint64:operatorFeeConstant' }),
  ]);
  // A SUM over no rows still returns one row of zeros, so check that Allium has Katana blocks (one a second) past the window.
  if (!res?.[0] || !(Number(res[0].txs_after_window) > 0)) {
    throw new Error(`katana: Allium has not indexed Katana past ${new Date(options.endTimestamp * 1000).toISOString()}`);
  }

  // The dispatcher's operator fees are the vault's accrual times its share of what the fee is charged on: a flat
  // operatorFeeConstant per tx until 2026-05 (scalar 0), gas used times operatorFeeScalar since (constant 0).
  const perGas = BigInt(operatorFeeScalar) > 0n, perTx = BigInt(operatorFeeConstant) > 0n;
  if (perGas && perTx) throw new Error(`katana: operator fee has both a scalar and a constant on ${options.dateString}`);
  const [dispatcherBase, operatorFeeBase] = perTx
    ? [BigInt(res[0].dispatcher_txs), BigInt(res[0].operator_fee_txs)]
    : [BigInt(res[0].dispatcher_gas), BigInt(res[0].operator_fee_gas)];
  if (operatorFeeBase === 0n && operatorFeesWei > 0n)
    throw new Error(`katana: OperatorFeeVault accrued ${operatorFeesWei} wei but Allium has no fee-paying txs on ${options.dateString}`);
  const dispatcherOperatorFeesWei = operatorFeeBase > 0n ? operatorFeesWei * dispatcherBase / operatorFeeBase : 0n;
  const txFeesWei = BigInt(res[0].tx_fees);
  const userOperatorFeesWei = operatorFeesWei - dispatcherOperatorFeesWei;

  const dailyFees = options.createBalances();
  dailyFees.addCGToken(CG_TOKEN, Number(txFeesWei) / 1e18, METRIC.TRANSACTION_GAS_FEES);
  dailyFees.addCGToken(CG_TOKEN, Number(userOperatorFeesWei) / 1e18, OPERATOR_FEE_LABEL);
  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addCGToken(CG_TOKEN, Number(batchPostingWei) / 1e18, BATCH_COSTS);
  const dailyRevenue = options.createBalances();
  dailyRevenue.addCGToken(CG_TOKEN, Number(txFeesWei + userOperatorFeesWei - batchPostingWei) / 1e18, NET_FEES);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const revenueLabels = {
  [NET_FEES]: 'Katana gas and operator fees paid by users, less the Ethereum gas and blob gas Katana pays to post its batches.',
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.KATANA],
  start: '2025-05-08',
  protocolType: ProtocolType.CHAIN,
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  allowNegativeValue: true, // the Ethereum batch posting cost can exceed user fees over an hourly window, as it did on early days
  methodology: {
    Fees: 'Transaction fees paid by users for executing transactions on Katana, including the OP-stack operator fee. Excludes the L1 data fee. From 2026-05-30 15:26:56 UTC, when the Safe that receives Katana\'s fees started funding it, the gas and operator fees of the Katana Perps dispatcher wallet are excluded, because they are paid with that Safe\'s ETH.',
    Revenue: 'Katana transaction fees, operator fee included, less the Ethereum cost of posting batches. All four fee vaults pay out to one Katana Safe on Katana. From 2026-05-30 15:26:56 UTC the gas and operator fees of the Katana Perps dispatcher wallet are left out, because the Safe pays them with its own ETH. Excludes the L1 data fee.',
    ProtocolRevenue: 'Katana transaction fees, operator fee included, kept by the chain after the Ethereum cost of posting batches. From 2026-05-30 15:26:56 UTC the gas and operator fees of the Katana Perps dispatcher wallet are left out, because the Safe pays them with its own ETH. Excludes the L1 data fee.',
    SupplySideRevenue: 'Ethereum execution gas and blob gas paid by the Katana batcher to post batches to the batch inbox.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: 'Gas fees paid by users for executing transactions on Katana, excluding the Katana Perps dispatcher wallet from 2026-05-30.',
      [OPERATOR_FEE_LABEL]: 'OP-stack operator fee charged on every non-deposit transaction, collected in the OperatorFeeVault, less the share paid by the Katana Perps dispatcher wallet from 2026-05-30 (its share of the gas used, or of the transaction count while the fee was a flat amount per transaction).',
    },
    Revenue: revenueLabels,
    ProtocolRevenue: revenueLabels,
    SupplySideRevenue: {
      [BATCH_COSTS]: 'Ethereum execution and blob gas paid by the Katana batcher to post batches to the Katana batch inbox.',
    },
  },
};

export default adapter;
