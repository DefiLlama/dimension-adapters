import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";
import { METRIC } from "../../helpers/metrics";
import { getAccountBuffer } from "../../helpers/solana";
import ADDRESSES from "../../helpers/coreAssets.json";

const STAKE_POOL = "stk9ApL5HeVAwPLr3TLhDXdZS8ptVu7zp6ov8HFDuMi";
const STAKE_POOL_RESERVE_ACCOUNT = "rsrxDvYUXjH1RQj2Ke36LNZEVqGztATxFkqNukERqFT";
const STAKE_POOL_WITHDRAW_AUTHORITY = "6WecYymEARvjG5ZyqkrVQ6YkhPfujNzWpSPwNKXHCbV2";
const LST_FEE_TOKEN_ACCOUNT = "Dpo148tVGewDPyh2FkGV18gouWctbdX2fHJopJGe9xv1";
const LST_MINT = ADDRESSES.solana.bSOL;

// Epoch fee set by the pool manager's SetFee (Epoch) txs, each applied two epochs later:
// 41aFgjKP8YL3JVogZdBx8q9kDPG82i3ueWEjaSmzcVAaKKH2SpdSsf2eXwnaDTMvmrXjXHWaw6qbj5GRdcEMuim7 | 0% | epoch 737
// n18N1XeYtyHixwxSUbQbCiKT3zhW7UkXWKYXQLZMQSpKZb1Xdpo6n7K6nTkpxg9UTe3ys8ekodXfyrZJrE7YrJk | 2% | epoch 786
// 2yez7FmYjgyNW4Hoii9Hdw14VCjaDeTd9twAceFUT3izrq11xQ7vXzS5oxKpggCWkrXtpkVN5a2TpbK7vsae4kRa | 3% | epoch 899
// caAT2Rj2iXqYcspaWSG3H8hTZXcMjQWnXPQMVfarZrcnrwnSzaaTx5iTu7C77XiL9wsdBgAs8SgX5TfcaVDZp7C | 4% | epoch 901
// 2Mk87jj8wtrTnUW1SjnrATsZ5zRxAX4zoKrScUoBiUveapSpFMR8WJsoD9QUzLJXLqcXqmwvDDtg1XH2Fw8NcehY | 5% | epoch 903
const EPOCH_FEE_BEFORE = 0.05;
const EPOCH_FEE_FROM: { from: number; fee: number }[] = [
  { from: 1738657794, fee: 0 },     // epoch 737, 2025-02-04T08:29:54Z
  { from: 1747063843, fee: 0.02 },  // epoch 786, 2025-05-12T15:30:43Z
  { from: 1766391299, fee: 0.03 },  // epoch 899, 2025-12-22T08:14:59Z
  { from: 1766730559, fee: 0.04 },  // epoch 901, 2025-12-26T06:29:19Z
  { from: 1767070167, fee: 0.05 },  // epoch 903, 2025-12-30T04:49:27Z
];

// rewards credited on a switch day still pay the old rate, so a day uses the rate in effect at 00:00 UTC
function epochFeeAt(timestamp: number): number {
  let fee = EPOCH_FEE_BEFORE;
  for (const step of EPOCH_FEE_FROM) {
    if (timestamp >= step.from) fee = step.fee;
  }
  return fee;
}

// only recent windows check the live fee, so refills don't depend on today's pool
const EPOCH_FEE_GUARD_SECONDS = 3 * 24 * 60 * 60;

async function assertEpochFeeMatchesSchedule(): Promise<void> {
  const data = await getAccountBuffer({ account: STAKE_POOL });
  if (!data) throw new Error(`blazestake: stake pool account ${STAKE_POOL} not found`);
  // StakePool layout: epoch_fee { denominator u64 at 330, numerator u64 at 338 }
  const epochFee = Number(data.readBigUInt64LE(338)) / Number(data.readBigUInt64LE(330));
  if (epochFee !== epochFeeAt(Date.now() / 1000)) throw new Error(`blazestake: epoch fee is now ${epochFee}, add a dated switch to EPOCH_FEE_FROM`);
}

const EPOCH_FEE_TEXT = "5%, except 0% from 5 Feb to 12 May 2025, then 2% to 22 Dec, 3% to 26 Dec and 4% to 30 Dec 2025";
const STAKER_SHARE_TEXT = "the rest (95-100%) stays in the pool for bSOL holders";
const WITHDRAW_TEXT = "Includes 0.1% instant withdrawal fee and 0.1% delayed withdrawal fee";
const MEV_TIPS = "Jito MEV tips claimed by the pool's stake accounts";

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  const epochFee = epochFeeAt(options.startTimestamp);
  const supplySideShare = 1 - epochFee;
  const checkLiveEpochFee = options.endTimestamp >= Math.floor(Date.now() / 1000) - EPOCH_FEE_GUARD_SECONDS;

  const query = getSqlFromFile("helpers/queries/sol-lst.sql", {
    start: options.startTimestamp,
    end: options.endTimestamp,
    stake_pool_reserve_account: STAKE_POOL_RESERVE_ACCOUNT,
    stake_pool_withdraw_authority: STAKE_POOL_WITHDRAW_AUTHORITY,
    lst_fee_token_account: LST_FEE_TOKEN_ACCOUNT,
    lst_mint: LST_MINT,
    exclude_mints_filter: "AND action!='mint'",
  });

  const [results] = await Promise.all([
    queryDuneSql(options, query),
    checkLiveEpochFee ? assertEpochFeeMatchesSchedule() : Promise.resolve(),
  ]);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  results.forEach((row: any) => {
    if (row.metric_type === "dailyFees" || row.metric_type === "dailyMevRewards") {
      const label = row.metric_type === "dailyMevRewards" ? METRIC.MEV_REWARDS : METRIC.STAKING_REWARDS;
      const amount = row.amount || 0;
      dailyFees.addCGToken("solana", amount, label);
      dailySupplySideRevenue.addCGToken("solana", Number(amount) * supplySideShare || 0, label);
      dailyRevenue.addCGToken("solana", Number(amount) * epochFee || 0, label);
    } else if (row.metric_type === "dailyRevenue") {
      dailyRevenue.addCGToken("blazestake-staked-sol", row.amount || 0, METRIC.DEPOSIT_WITHDRAW_FEES);
      dailyFees.addCGToken("blazestake-staked-sol", row.amount || 0, METRIC.DEPOSIT_WITHDRAW_FEES);
    }
  });

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue: 0,
  };
};

const adapter: SimpleAdapter = {
  version: 1, // Dune query, runs once per day
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2022-12-07",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "Staking rewards from staked SOL on BlazeStake plus withdrawal fees. Also counts the Jito MEV tips claimed by the pool's stake accounts",
    Revenue: `Epoch fee on staking rewards and Jito MEV tips (${EPOCH_FEE_TEXT}), plus the 0.1% instant withdrawal fee and the 0.1% delayed withdrawal fee`,
    SupplySideRevenue: `Of staking rewards and Jito MEV tips, ${STAKER_SHARE_TEXT}`,
    ProtocolRevenue: `Epoch fee on staking rewards and Jito MEV tips (${EPOCH_FEE_TEXT}), plus withdrawal fees. Half goes to the treasury/DAO and half to the team`,
    HoldersRevenue: "No revenue share to BLZE token holders",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.STAKING_REWARDS]: "Staking rewards from staked SOL on BlazeStake",
      [METRIC.DEPOSIT_WITHDRAW_FEES]: WITHDRAW_TEXT,
      [METRIC.MEV_REWARDS]: MEV_TIPS,
    },
    Revenue: {
      [METRIC.DEPOSIT_WITHDRAW_FEES]: WITHDRAW_TEXT,
      [METRIC.STAKING_REWARDS]: `Epoch fee on staking rewards: ${EPOCH_FEE_TEXT}`,
      [METRIC.MEV_REWARDS]: `Epoch fee on Jito MEV tips: ${EPOCH_FEE_TEXT}`,
    },
    ProtocolRevenue: {
      [METRIC.DEPOSIT_WITHDRAW_FEES]: WITHDRAW_TEXT,
      [METRIC.STAKING_REWARDS]: `Epoch fee on staking rewards: ${EPOCH_FEE_TEXT}`,
      [METRIC.MEV_REWARDS]: `Epoch fee on Jito MEV tips: ${EPOCH_FEE_TEXT}`,
    },
    SupplySideRevenue: {
      [METRIC.STAKING_REWARDS]: `Staking rewards: ${STAKER_SHARE_TEXT}`,
      [METRIC.MEV_REWARDS]: `Jito MEV tips: ${STAKER_SHARE_TEXT}`,
    },
  },
};

export default adapter;
