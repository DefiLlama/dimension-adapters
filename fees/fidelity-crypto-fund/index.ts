import { Dependencies, FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { METRIC } from "../../helpers/metrics";
import { httpGet } from "../../utils/fetchURL";

const ROBINHOOD_API_URL = "https://bonfire.robinhood.com/instruments";
// https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=FSOL.
// https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=FBTC
// https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=FETH
// https://www.fidelity.com/etfs/crypto-funds
const MANAGEMENT_FEE = 0.0025;
const ONE_YEAR_IN_SECONDS = 365 * 24 * 60 * 60;
const AUM_SNAPSHOT_MAX_AGE = 2 * 24 * 60 * 60;

const funds = [
  {
    symbol: "FBTC",
    id: "efe26023-af80-41de-b83c-6ce41b5ecf65",
    feeStart: 1722470400,
  },
  {
    symbol: "FETH",
    id: "06374427-17f3-46fa-8b63-b2f0b60f62d8",
    feeStart: 1735689600,
  },
  {
    symbol: "FSOL",
    id: "d6d17376-e25b-4331-911d-3f93bd765311",
    feeStart: 1779148800,
  },
];

// FETH 10-Q Q3 2026, Note 3: https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=2000046&type=10-Q
const FETH_STAKING_FEE = 0.15;
// FETH's staking wallets, every wallet FETH_FUNDERS sent ETH to: each is the depositor, 0x02 withdrawal address and fee recipient of its validators
const FETH_WALLETS = [
  "0x0f465de7f1493080f97f0f1ebf3888d67b05b5ba", "0x1378708a287d3977f6c0826fcb343269cf199a21", "0x13850bd2303ebdf4ec909a9323745f4ede94d929",
  "0x16d068e1e44944d590e5b34cee43ceaad46c52a6", "0x18075896229f1951004d903ff7d228670e78f2a1", "0x1f6d1e1de5497437c543f8feebf6367856434c26",
  "0x23051e85cebd9861fd85b51a4cf3347dd774a23d", "0x33abf1a64c1261e6b24dcfabe29a8d8267c1b68e", "0x3809cc7fc84d7580c759358331366c8f66c5c2b3",
  "0x38cffc844a8f1035e71d4373662dd0dca37a445d", "0x4072afe8bc8937cddf7902105fe457e1a08fc2ea", "0x438d6dde044f5879079fca59ab581d09ce937a8c",
  "0x4c28947c997bf79b949b930f5ead4f655b0a1266", "0x512ba2e9c4f2f4842af667137dd14a98181d97f6", "0x57604decfc0ffae55f09b421f5d16b1fa1388d5d",
  "0x604acd1cde6f25803ef2885b6ce381c735ee673c", "0x629903de16c9eaa8de16f038507317fc0400942f", "0x6d9601eb8b764ea9ca4fb2a6dbbc56847575e675",
  "0x71ae9c9a9700f170fef6ef854b5f205862ea03c9", "0x87f4db67b5612a38e90293314166998384afe5bc", "0x91a964b296688675dec70495a10bb5bf5df89699",
  "0x98c8fff0636783f7256c07ad3047a4363a278760", "0x9a7766392dfea2c0e4dab4742ab74f4a9ba1516b", "0x9c007e0083d91450bf13d4231ca56e0783797fab",
  "0x9e6f1885bbc37f6d56476ad2a39a7129816eaec1", "0xa09743669563674a4d3c00330771b260aeb77bcb", "0xac1d29770b37353671a105bdc369ced02e219160",
  "0xae072c03e244810bf5d42bdd886b84e68c79142c", "0xb6532c86b54a78a3198f4cfe0e0b5d1ce61596e3", "0xbafc19f4bbf68c6bc97843bff7d8f406b56c4eaf",
  "0xd7243586c0bb94789360fcaa9227bf41064d6ab0", "0xdf7ea974bb057b4cb0d02f518060c4f7c054329b", "0xf7485c737b9a6016142b5f706b1a194ae167c6ee",
  "0xfc00bd10d1416e532c46834c279066477a8767af", "0xfe8d545d16059d56b5330c8f2656c72c0db5aad8",
];
// funded the deposits of the 284,400 ETH staked in the 10-Q, Note 4
const FETH_FUNDERS = ["0xd4fcd3c9a1d2e5843d60fe1586a65ffb5c11d78f", "0xf4c18c6fafed72906bbfb97a9f1df819da62bd4d"];

const BEACON_GENESIS = 1606824023; // beacon chain genesis time, slot 0; slots are 12 seconds
const BEACON_EPOCH_SECONDS = 384; // 32 slots per epoch

const STAKING_REWARDS_TO_HOLDERS = "Staking Rewards To Fund Holders";
const STAKING_FEES_TO_FIDELITY = "Staking Fees To Fidelity";

type Fund = typeof funds[number];

async function getFundFees({ id, activeDuration }: Fund & { activeDuration: number }) {
  const response = await httpGet(`${ROBINHOOD_API_URL}/${id}/etp-details`);
  const expenseRatio = response.gross_expense_ratio === undefined || response.gross_expense_ratio === null
    ? MANAGEMENT_FEE
    : Number(response.gross_expense_ratio) / 100;
  return Number(response.aum) * expenseRatio * activeDuration / ONE_YEAR_IN_SECONDS;
}

async function fetch(options: FetchOptions): Promise<FetchResult> {
  if (Date.now() / 1e3 - options.endTimestamp > AUM_SNAPSHOT_MAX_AGE)
    throw new Error(`Robinhood AUM is a live snapshot, ${options.dateString} can't be refilled`);
  const dailyFees = options.createBalances();
  const activeFunds = funds
    .map((fund) => ({
      ...fund,
      activeDuration: Math.max(options.toTimestamp - Math.max(options.fromTimestamp, fund.feeStart), 0),
    }))
    .filter((fund) => fund.activeDuration);


  for (const fund of activeFunds) {
    
    const fees = await getFundFees(fund)
    dailyFees.addUSDValue(fees, METRIC.MANAGEMENT_FEES);
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
}

async function fetchFethStaking(options: FetchOptions): Promise<FetchResult> {
  const wallets = FETH_WALLETS.join(", ");
  const ownAddresses = FETH_WALLETS.concat(FETH_FUNDERS).join(", ");
  const day = options.dateString;
  const startEpoch = Math.floor((options.startTimestamp - BEACON_GENESIS) / BEACON_EPOCH_SECONDS);
  const endEpoch = Math.floor((options.endTimestamp - BEACON_GENESIS) / BEACON_EPOCH_SECONDS);
  const epochsInDay = endEpoch - startEpoch;
  // Compute consensus-layer rewards from streaming beacon tables (beacon.validators, beacon.deposits,
  // beacon.withdrawals, beacon.blocks) instead of beacon.validator_day_summaries, which lands daily at
  // ~05:14 UTC and caused DefiLlama's midnight run to throw. Pool-level balance events enter at
  // GREATEST(activation_epoch, inclusion_epoch) and leave at LEAST(withdrawal_epoch, exit_epoch), so
  // EIP-7251 consolidations among FETH's own 0x02 validators net to zero.
  const rows = await queryDuneSql(options, `
    WITH fund_validators AS (
      SELECT index, public_key, activation_epoch, exit_epoch
      FROM beacon.validators
      WHERE bytearray_substring(withdrawal_credentials, 13, 20) IN (${wallets})
    ),
    bal_events AS (
      SELECT
        GREATEST(v.activation_epoch, CAST(d.inclusion_slot / 32 AS BIGINT)) AS eff_epoch,
        CAST(d.amount AS DOUBLE) AS delta_gwei
      FROM beacon.deposits d
      JOIN fund_validators v ON d.validator_pubkey = v.public_key
      WHERE v.activation_epoch IS NOT NULL
      UNION ALL
      SELECT
        LEAST(w.block_epoch, COALESCE(v.exit_epoch, w.block_epoch)) AS eff_epoch,
        -CAST(w.amount AS DOUBLE) AS delta_gwei
      FROM beacon.withdrawals w
      JOIN fund_validators v ON w.validator_index = v.index
    ),
    active_stake AS (
      SELECT
        COALESCE(SUM(
          delta_gwei * CAST(${endEpoch} - GREATEST(${startEpoch}, eff_epoch) AS DOUBLE)
          / CAST(${epochsInDay} AS DOUBLE)
        ), 0.0) / 1e9 AS active_eth
      FROM bal_events
      WHERE eff_epoch < ${endEpoch}
    ),
    network_stake AS (
      SELECT
        CAST(SUM(effective_balance) AS DOUBLE) AS net_eff_gwei,
        to_unixtime(MAX(updated_at)) AS last_val_time
      FROM beacon.validators
      WHERE effective_balance > 0
    ),
    proposed AS (
      SELECT CAST(execution_payload_block_number AS BIGINT) AS block_number, execution_payload_fee_recipient AS fee_recipient
      FROM beacon.blocks
      WHERE date = DATE '${day}'
        AND proposer_index IN (SELECT index FROM fund_validators)
    ),
    traced AS (
      SELECT tr.block_number, COUNT(*) AS traces,
        SUM(CASE WHEN tr.success
          AND tr.value > 0
          AND (tr.call_type IS NULL OR tr.call_type NOT IN ('delegatecall', 'callcode', 'staticcall'))
          AND (CASE WHEN tr.type = 'suicide' THEN tr.refund_address ELSE tr."to" END) IN (${wallets})
          AND tr."from" NOT IN (${ownAddresses})
          THEN CAST(tr.value AS DOUBLE) END) / 1e18 AS eth
      FROM ethereum.traces tr
      JOIN proposed p ON tr.block_number = p.block_number
      WHERE tr.block_date = DATE '${day}'
      GROUP BY 1
    ),
    tips AS (
      SELECT t.block_number, SUM(CAST(t.gas_used AS DOUBLE) * CAST(t.gas_price - b.base_fee_per_gas AS DOUBLE)) / 1e18 AS eth
      FROM ethereum.transactions t
      JOIN proposed p ON t.block_number = p.block_number AND p.fee_recipient IN (${wallets})
      JOIN ethereum.blocks b ON b.number = t.block_number AND b.date = DATE '${day}'
      WHERE t.block_date = DATE '${day}'
      GROUP BY 1
    ),
    proposal_count AS (
      SELECT COUNT(*) AS props FROM proposed
    )
    SELECT
      'consensus' AS source,
      (SELECT COUNT(*) FROM fund_validators WHERE activation_epoch < ${endEpoch} AND (exit_epoch IS NULL OR exit_epoch > ${startEpoch})) AS validators,
      (
        ${epochsInDay}.0 * a.active_eth * FLOOR(64e9 / SQRT(n.net_eff_gwei)) * (56.0 / 64.0)
        + pc.props * (n.net_eff_gwei / 1e9) * FLOOR(64e9 / SQRT(n.net_eff_gwei)) * (8.0 / 64.0) / 32.0
      ) / 1e9 AS eth,
      (SELECT MAX(slot) FROM beacon.blocks WHERE date = DATE '${day}') AS last_slot,
      (SELECT to_unixtime(MAX(block_time)) FROM ethereum.transactions WHERE block_date = DATE '${day}') AS last_tx_time,
      n.last_val_time,
      CAST(NULL AS BIGINT) AS block_number,
      CAST(NULL AS BIGINT) AS indexed_block,
      CAST(NULL AS BIGINT) AS gas_used,
      CAST(NULL AS BIGINT) AS traces,
      CAST(NULL AS DOUBLE) AS tips_eth
    FROM active_stake a
    CROSS JOIN network_stake n
    CROSS JOIN proposal_count pc
    UNION ALL
    SELECT 'block', NULL, tc.eth, NULL, NULL, NULL, p.block_number, b.number, b.gas_used, tc.traces, tp.eth
    FROM proposed p
    LEFT JOIN ethereum.blocks b ON b.number = p.block_number AND b.date = DATE '${day}'
    LEFT JOIN traced tc ON tc.block_number = p.block_number
    LEFT JOIN tips tp ON tp.block_number = p.block_number
  `);
  const consensus = rows.find((row: any) => row.source === "consensus");
  if (!consensus || !Number(consensus.validators) || !(Number(consensus.eth) > 0)) throw new Error(`No beacon chain data for FETH validators on ${day}`);
  const dayLastSlot = Math.floor((options.endTimestamp - 1 - BEACON_GENESIS) / 12);
  if (!(Number(consensus.last_slot) >= dayLastSlot - 32)) throw new Error(`Beacon blocks not fully loaded for ${day}`);
  if (!(Number(consensus.last_tx_time) >= options.endTimestamp - 600)) throw new Error(`Ethereum transactions not fully loaded for ${day}`);
  if (!(Number(consensus.last_val_time) >= options.endTimestamp - 3600)) throw new Error(`Beacon validators not loaded past ${day}`);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const addRewards = (eth: number) => {
    dailyFees.addGasToken(eth * 1e18, METRIC.STAKING_REWARDS);
    dailySupplySideRevenue.addGasToken(eth * 1e18 * (1 - FETH_STAKING_FEE), STAKING_REWARDS_TO_HOLDERS);
    dailyRevenue.addGasToken(eth * 1e18 * FETH_STAKING_FEE, STAKING_FEES_TO_FIDELITY);
  };
  addRewards(Number(consensus.eth));
  for (const block of rows.filter((row: any) => row.source === "block")) {
    if (block.indexed_block === null || (Number(block.gas_used) > 0 && block.traces === null))
      throw new Error(`Block ${block.block_number} proposed by a FETH validator is not loaded in ethereum.blocks/traces on ${day}`);
    addRewards(Number(block.eth ?? 0) + Number(block.tips_eth ?? 0));
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
}

const methodology = {
  Fees: "Management fees charged by Fidelity's spot crypto exchange-traded products, plus the staking rewards earned by the Fidelity Ethereum Fund's validators.",
  Revenue: "All management fees are retained by Fidelity, plus the 15% Staking Fee the Fidelity Ethereum Fund pays its Sponsor out of its staking rewards.",
  ProtocolRevenue: "All management fees are retained by Fidelity, plus the 15% Staking Fee the Fidelity Ethereum Fund pays its Sponsor out of its staking rewards.",
  SupplySideRevenue: "The 85% of the Fidelity Ethereum Fund's staking rewards that the fund keeps for its shareholders.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.MANAGEMENT_FEES]: "Annual management fees on AUM after each fund's waiver period, using Robinhood ETP AUM and gross expense ratio data.",
    [METRIC.STAKING_REWARDS]: "Gross rewards of the Fidelity Ethereum Fund's validators (all validators withdrawing to the fund's staking wallets): consensus-layer rewards, plus what the fund's fee recipients receive in the blocks those validators propose (builder payments, and priority fees when the fund's address is the block's fee recipient).",
  },
  Revenue: {
    [METRIC.MANAGEMENT_FEES]: "Management fees retained by Fidelity.",
    [STAKING_FEES_TO_FIDELITY]: "15% Staking Fee on the Fidelity Ethereum Fund's staking rewards, paid by the fund to its Sponsor. The Sponsor shares it with the custodians and node operators it engages, in proportions it does not publish, so the whole fee is counted here.",
  },
  ProtocolRevenue: {
    [METRIC.MANAGEMENT_FEES]: "Management fees retained by Fidelity.",
    [STAKING_FEES_TO_FIDELITY]: "15% Staking Fee on the Fidelity Ethereum Fund's staking rewards, paid by the fund to its Sponsor. The Sponsor shares it with the custodians and node operators it engages, in proportions it does not publish, so the whole fee is counted here.",
  },
  SupplySideRevenue: {
    [STAKING_REWARDS_TO_HOLDERS]: "85% of the Fidelity Ethereum Fund's staking rewards, kept by the fund for its shareholders.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.OFF_CHAIN]: { fetch, start: "2024-07-31" },
    [CHAIN.ETHEREUM]: { fetch: fetchFethStaking, start: "2026-10-04" },
  },
  dependencies: [Dependencies.DUNE],
  methodology,
  breakdownMethodology,
};

export default adapter;
