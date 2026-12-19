import { Dependencies, FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";
import { getVaultCountersAccruedWei } from "../helpers/ethereum-l2";
import { METRIC } from "../helpers/metrics";

const CG_TOKEN = 'ethereum';
const OPERATOR_FEE_LABEL = 'Transaction Operator Fees';
const BATCH_COSTS = 'Ethereum L1 Batch Posting Costs';
const NET_FEES = 'Transaction Fees Net Of L1 Costs And Buybacks';
// OP-stack OperatorFeeVault (Isthmus). Katana charges an operator fee on every non-deposit tx on top
// of the gas price, so it never shows up in gas_price * gas_used. The vault withdraws into the
// BaseFeeVault, so don't add that vault's counters here or every withdrawal is counted twice.
const OPERATOR_FEE_VAULT = '0x420000000000000000000000000000000000001b';
const L1_BLOCK = '0x4200000000000000000000000000000000000015';
// dispatcherWallet() of the Katana Perps exchange 0x62230cea619f734cc215bb8074bbf07be4eb633e; Katana funds its gas, Perps users pay none
const PERPS_DISPATCHER = '0xbe818e593e8b961c466523e8c1b7d3111b87cca2';
// SystemConfig 0xb6e1f8b589a14b79ddd3ad7f0589ab548c70c174 batcherHash() and Katana's batch inbox on Ethereum
const BATCHER = '0x1ffda89c755f6d4af069897d77ccabb580fd412a';
const BATCH_INBOX = '0x000d4411cdeb152378626b5c5e33fd5d6808939a';
// 30% of sequencer fees buy KAT for avKAT stakers: https://katana.network/blog/kat-tokenomics-update-avkat-katana-revenue
const BUYBACK_SHARE = 0.3;
const BUYBACKS_FROM = 1794873600; // 2026-11-17 00:00 UTC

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
  const query = `
    SELECT
      TO_VARCHAR(COALESCE(SUM(IFF(from_address <> '${PERPS_DISPATCHER}', gas_price * receipt_gas_used, 0)), 0)) AS tx_fees,
      TO_VARCHAR(COALESCE(SUM(IFF(gas_price > 0, receipt_gas_used, 0)), 0)) AS operator_fee_gas,
      TO_VARCHAR(COALESCE(SUM(IFF(gas_price > 0 AND from_address = '${PERPS_DISPATCHER}', receipt_gas_used, 0)), 0)) AS dispatcher_gas,
      COUNT_IF(gas_price > 0) AS operator_fee_txs,
      COUNT_IF(gas_price > 0 AND from_address = '${PERPS_DISPATCHER}') AS dispatcher_txs,
      (SELECT COUNT(*) FROM katana.raw.transactions
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 60})) AS txs_after_window
    FROM katana.raw.transactions
    WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `;

  const [res, operatorFeesWei, batchPostingWei, operatorFeeConstant] = await Promise.all([
    queryAllium(query),
    getVaultCountersAccruedWei(options, [OPERATOR_FEE_VAULT]),
    getBatchPostingCost(options),
    options.api.call({ target: L1_BLOCK, abi: 'uint64:operatorFeeConstant' }),
  ]);
  // A SUM over no rows still returns a row of zeros, so check that Allium has Katana blocks (one a second) past the window.
  if (!res?.[0] || !(Number(res[0].txs_after_window) > 0)) {
    throw new Error(`katana: Allium has not indexed Katana past ${new Date(options.endTimestamp * 1000).toISOString()}`);
  }

  // The operator fee was a flat amount per tx until 2026-04 and is proportional to gas used since.
  const [dispatcherBase, operatorFeeBase] = BigInt(operatorFeeConstant) > 0n
    ? [BigInt(res[0].dispatcher_txs), BigInt(res[0].operator_fee_txs)]
    : [BigInt(res[0].dispatcher_gas), BigInt(res[0].operator_fee_gas)];
  if (operatorFeeBase === 0n && operatorFeesWei > 0n)
    throw new Error(`katana: OperatorFeeVault accrued ${operatorFeesWei} wei but Allium has no fee-paying txs on ${options.dateString}`);
  const dispatcherOperatorFeesWei = operatorFeeBase > 0n ? operatorFeesWei * dispatcherBase / operatorFeeBase : 0n;
  const txFees = Number(res[0].tx_fees) / 1e18;
  const userOperatorFees = Number(operatorFeesWei - dispatcherOperatorFeesWei) / 1e18;
  const batchPostingCost = Number(batchPostingWei) / 1e18;
  const buybacks = options.startTimestamp >= BUYBACKS_FROM ? (txFees + userOperatorFees) * BUYBACK_SHARE : 0;
  const netFees = txFees + userOperatorFees - batchPostingCost - buybacks;

  const dailyFees = options.createBalances();
  dailyFees.addCGToken(CG_TOKEN, txFees, METRIC.TRANSACTION_GAS_FEES);
  dailyFees.addCGToken(CG_TOKEN, userOperatorFees, OPERATOR_FEE_LABEL);
  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addCGToken(CG_TOKEN, batchPostingCost, BATCH_COSTS);
  const dailyRevenue = options.createBalances();
  dailyRevenue.addCGToken(CG_TOKEN, netFees, NET_FEES);
  dailyRevenue.addCGToken(CG_TOKEN, buybacks, METRIC.TOKEN_BUY_BACK);
  const dailyProtocolRevenue = options.createBalances();
  dailyProtocolRevenue.addCGToken(CG_TOKEN, netFees, NET_FEES);
  const dailyHoldersRevenue = options.createBalances();
  dailyHoldersRevenue.addCGToken(CG_TOKEN, buybacks, METRIC.TOKEN_BUY_BACK);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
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
    Fees: 'Gas and OP-stack operator fees paid by users on Katana. Excludes the L1 data fee and the fees of the Katana Perps dispatcher wallet, which Katana funds itself (Perps users pay no gas).',
    Revenue: 'User gas and operator fees less the Ethereum gas and blob gas Katana pays to post its batches.',
    ProtocolRevenue: 'User gas and operator fees less the Ethereum batch posting cost and, from 2026-11-17, less the 30% of fees that buys KAT for avKAT stakers.',
    HoldersRevenue: '30% of user gas and operator fees, used to buy KAT for avKAT stakers from 2026-11-17.',
    SupplySideRevenue: 'Ethereum execution gas and blob gas paid by the Katana batcher to post batches.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: 'Gas fees paid by users on Katana, excluding the Katana Perps dispatcher wallet.',
      [OPERATOR_FEE_LABEL]: 'OP-stack operator fee collected in the OperatorFeeVault, less the Katana Perps dispatcher wallet\'s share (of gas used, or of transactions while the fee was flat per transaction).',
    },
    Revenue: {
      [NET_FEES]: 'User fees less the Ethereum batch posting cost and the KAT buyback share, kept by Katana.',
      [METRIC.TOKEN_BUY_BACK]: '30% of user fees used to buy KAT for avKAT stakers from 2026-11-17.',
    },
    ProtocolRevenue: {
      [NET_FEES]: 'User fees less the Ethereum batch posting cost and the KAT buyback share, kept by Katana.',
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: '30% of user fees used to buy KAT for avKAT stakers from 2026-11-17.',
    },
    SupplySideRevenue: {
      [BATCH_COSTS]: 'Ethereum execution and blob gas paid by the Katana batcher to post batches to the Katana batch inbox.',
    },
  },
};

export default adapter;
