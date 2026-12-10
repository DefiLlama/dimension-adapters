import * as sdk from "@defillama/sdk";
import { Dependencies, FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";
import { getVaultCountersAccruedWei } from "../helpers/ethereum-l2";
import { METRIC } from "../helpers/metrics";

const OPERATOR_FEE_VAULT = '0x420000000000000000000000000000000000001b';
const FEE_VAULTS = [
  '0x4200000000000000000000000000000000000011', // SequencerFeeVault
  '0x4200000000000000000000000000000000000019', // BaseFeeVault
  '0x420000000000000000000000000000000000001a', // L1FeeVault
  OPERATOR_FEE_VAULT,
];

// RISE's BatchInbox and DisputeGameFactory on Ethereum: https://ethbeat.org/layer2s/projects/rise
const BATCH_INBOX = '0x00bb2bf8245e13498af31fb3647e26694cdc9d4a';
const DISPUTE_GAME_FACTORY = '0x6a4139810986cf13408330e14c4ac9daf0511aa3';
// SystemConfig.batcherHash() used 0x499a…8a41 at launch and rotated to 0x0ae4…b67d on 2026-07-28.
const BATCHERS = ['0x499a15427f46685a362dab7886a491fefdf68a41', '0x0ae4b35f7f5efeb4c651684e1bca12993dcbb67d'];
// The first and current proposers can be checked on the factory's Ethereum transaction history.
const PROPOSERS = ['0xec112bf7acf4782e1555e3680f5ca955c9156b82', '0xa069f839728264e2eada60d98bb303859de154ba'];
const GAME_CREATED = '0x5b565efe82411da98814f356d0e7bcb8f0219b8d970307c5afb4a6903a8b2e35'; // DisputeGameCreated(address,uint32,bytes32)
const CREATE_GAME = '0x82ecf2f6'; // create(uint32,bytes32,bytes)
const CREATE_GAME_WITH_INIT_DATA = '0x1011f377'; // createWithInitData(uint32,bytes32,bytes,bytes)
const RESOLVE_GAME = '0x2810e1d6'; // resolve()
const GENESIS = 1767605759; // 2026-01-05 09:35:59 UTC, RISE block 0
const FIRST_BATCH = 1767609239; // 2026-01-05 10:33:59 UTC, first transaction to the batch inbox
const BATCHER_SILENCE = 24 * 60 * 60;

const BATCH_COSTS = 'Ethereum L1 Batch Posting Costs';
const STATE_ROOT_COSTS = 'Ethereum L1 State Root Proposal Costs';
const NET_FEES = 'Transaction Fees Net Of L1 Costs';

type SettlementCosts = {
  batch_posting_wei: string;
  state_root_wei: string;
  recent_batch_posts: number;
  txs_after_window: number;
};

async function getSettlementCosts({ startTimestamp, endTimestamp }: FetchOptions) {
  const batchers = BATCHERS.map(address => `'${address}'`).join(', ');
  const proposers = PROPOSERS.map(address => `'${address}'`).join(', ');
  const [costs]: SettlementCosts[] = await queryAllium(`
    WITH candidates AS (
      SELECT to_address, LEFT(input, 10) AS selector,
        receipt_gas_used * receipt_effective_gas_price
          + COALESCE(receipt_blob_gas_used, 0) * COALESCE(receipt_blob_gas_price, 0) AS gas_cost
      FROM ethereum.raw.transactions
      WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})
        AND ((from_address IN (${batchers}) AND to_address = '${BATCH_INBOX}')
          OR (from_address IN (${proposers}) AND (
            (to_address = '${DISPUTE_GAME_FACTORY}' AND LEFT(input, 10) IN ('${CREATE_GAME}', '${CREATE_GAME_WITH_INIT_DATA}'))
            OR LEFT(input, 10) = '${RESOLVE_GAME}'
          )))
    ),
    rise_games AS (
      SELECT DISTINCT CONCAT('0x', RIGHT(topic1, 40)) AS game_address
      FROM ethereum.raw.logs
      WHERE address = '${DISPUTE_GAME_FACTORY}' AND topic0 = '${GAME_CREATED}'
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${FIRST_BATCH})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})
        AND topic1 IN (
          SELECT CONCAT('0x000000000000000000000000', SUBSTR(to_address, 3))
          FROM candidates WHERE selector = '${RESOLVE_GAME}'
        )
    )
    SELECT
      TO_VARCHAR(COALESCE(SUM(IFF(to_address = '${BATCH_INBOX}', gas_cost, 0)), 0)) AS batch_posting_wei,
      TO_VARCHAR(COALESCE(SUM(IFF(to_address = '${DISPUTE_GAME_FACTORY}' OR game_address IS NOT NULL, gas_cost, 0)), 0)) AS state_root_wei,
      (SELECT COUNT(*) FROM ethereum.raw.transactions
        WHERE to_address = '${BATCH_INBOX}' AND from_address IN (${batchers})
          AND block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp - BATCHER_SILENCE})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})) AS recent_batch_posts,
      (SELECT COUNT(*) FROM ethereum.raw.transactions
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 60})) AS txs_after_window
    FROM candidates
    LEFT JOIN rise_games ON to_address = game_address
  `);

  if (!costs || !(Number(costs.txs_after_window) > 0))
    throw new Error(`rise: Allium has not indexed Ethereum past ${new Date(endTimestamp * 1000).toISOString()}`);
  if (endTimestamp >= FIRST_BATCH + BATCHER_SILENCE && !(Number(costs.recent_batch_posts) > 0))
    throw new Error(`rise: no batch posted by a known batcher in the 24 hours before ${new Date(endTimestamp * 1000).toISOString()}`);

  return { batchPosting: BigInt(costs.batch_posting_wei), stateRoots: BigInt(costs.state_root_wei) };
}

async function getUserFees(options: FetchOptions) {
  if (options.endTimestamp <= GENESIS) return 0n;
  // Use the genesis state as the opening snapshot for the first window.
  const vaultOptions = options.startTimestamp <= GENESIS
    ? { ...options, getFromBlock: async () => 1 }
    : options;

  // OperatorFeeVault forwards to BaseFeeVault on RISE, so its withdrawals never leave the tracked vaults.
  const totalProcessed = (block: number) => sdk.api2.abi.call({
    target: OPERATOR_FEE_VAULT, abi: 'uint256:totalProcessed', chain: options.chain, block,
  }).then(BigInt);
  const [firstBlock, lastBlock] = await Promise.all([vaultOptions.getFromBlock(), vaultOptions.getToBlock()]);
  const [grossAccrual, forwardedBefore, forwardedAfter] = await Promise.all([
    getVaultCountersAccruedWei(vaultOptions, FEE_VAULTS),
    totalProcessed(firstBlock - 1),
    totalProcessed(lastBlock),
  ]);
  const userFees = grossAccrual - (forwardedAfter - forwardedBefore);
  if (userFees < 0n || forwardedAfter < forwardedBefore)
    throw new Error(`rise: inconsistent fee vault counters over blocks ${firstBlock}-${lastBlock}`);
  return userFees;
}

async function fetch(options: FetchOptions) {
  const [userFees, { batchPosting, stateRoots }] = await Promise.all([
    getUserFees(options), getSettlementCosts(options),
  ]);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  dailyFees.addCGToken('ethereum', Number(userFees) / 1e18, METRIC.TRANSACTION_GAS_FEES);
  dailySupplySideRevenue.addCGToken('ethereum', Number(batchPosting) / 1e18, BATCH_COSTS);
  dailySupplySideRevenue.addCGToken('ethereum', Number(stateRoots) / 1e18, STATE_ROOT_COSTS);
  dailyRevenue.addCGToken('ethereum', Number(userFees - batchPosting - stateRoots) / 1e18, NET_FEES);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
}

const revenueLabels = {
  [NET_FEES]: 'RISE transaction fees after the Ethereum cost of posting batches and proposing and resolving state roots.',
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.RISE],
  start: '2026-01-05',
  protocolType: ProtocolType.CHAIN,
  dependencies: [Dependencies.ALLIUM],
  allowNegativeValue: true, // Ethereum settlement costs can exceed user fees over an hourly window.
  fetch,
  methodology: {
    Fees: 'Transaction fees paid by RISE users, measured from accrual into the chain fee vaults.',
    Revenue: 'RISE transaction fees less the Ethereum cost of posting batches and proposing and resolving state roots. Off-chain EigenDA charges are outside this measure.',
    ProtocolRevenue: 'RISE transaction fees retained by the chain after the Ethereum cost of posting batches and proposing and resolving state roots.',
    SupplySideRevenue: 'Ethereum gas paid by the RISE batcher and proposer to post batches and propose and resolve state roots, including blob gas when used.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: 'User gas fees accrued by the sequencer, base, L1 data and operator fee vaults, counted once.',
    },
    Revenue: revenueLabels,
    ProtocolRevenue: revenueLabels,
    SupplySideRevenue: {
      [BATCH_COSTS]: 'Ethereum execution and blob gas paid to post batches to the RISE batch inbox.',
      [STATE_ROOT_COSTS]: 'Ethereum gas paid by RISE proposers to create and resolve RISE dispute games.',
    },
  },
};

export default adapter;
