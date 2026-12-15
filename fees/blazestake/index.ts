import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../../helpers/dune";
import { METRIC } from "../../helpers/metrics";

// SPL stake pool stk9ApL5HeVAwPLr3TLhDXdZS8ptVu7zp6ov8HFDuMi (bSOL).
// Verified on-chain 2026-12-15 from SetFee (fee type Epoch) transactions signed by the pool manager.
// SetFee stores the new rate in next_epoch_fee as FutureEpoch::Two, so it is copied into epoch_fee
// two epoch boundaries later and applies to rewards earned from that epoch on. The boundary is the
// block time of the epoch's first slot (slots per epoch 432000). Deposit and withdrawal fees are
// not in this schedule: they are the bSOL transfers into the manager fee account, same as before.
//
// Set in epoch | signature | new rate | takes effect
// 735 | 41aFgjKP8YL3JVogZdBx8q9kDPG82i3ueWEjaSmzcVAaKKH2SpdSsf2eXwnaDTMvmrXjXHWaw6qbj5GRdcEMuim7 | 0%  | epoch 737
// 784 | n18N1XeYtyHixwxSUbQbCiKT3zhW7UkXWKYXQLZMQSpKZb1Xdpo6n7K6nTkpxg9UTe3ys8ekodXfyrZJrE7YrJk | 2%  | epoch 786
// 897 | 2yez7FmYjgyNW4Hoii9Hdw14VCjaDeTd9twAceFUT3izrq11xQ7vXzS5oxKpggCWkrXtpkVN5a2TpbK7vsae4kRa | 3%  | epoch 899
// 899 | caAT2Rj2iXqYcspaWSG3H8hTZXcMjQWnXPQMVfarZrcnrwnSzaaTx5iTu7C77XiL9wsdBgAs8SgX5TfcaVDZp7C | 4%  | epoch 901
// 901 | 2Mk87jj8wtrTnUW1SjnrATsZ5zRxAX4zoKrScUoBiUveapSpFMR8WJsoD9QUzLJXLqcXqmwvDDtg1XH2Fw8NcehY | 5%  | epoch 903
// Epochs 784 and 785 (8 May 2025 16:51 UTC through 12 May 2025 15:30 UTC) stay at 0%.
const STAKE_POOL_RESERVE_ACCOUNT = "rsrxDvYUXjH1RQj2Ke36LNZEVqGztATxFkqNukERqFT";
const STAKE_POOL_WITHDRAW_AUTHORITY = "6WecYymEARvjG5ZyqkrVQ6YkhPfujNzWpSPwNKXHCbV2";
const LST_FEE_TOKEN_ACCOUNT = "Dpo148tVGewDPyh2FkGV18gouWctbdX2fHJopJGe9xv1";
const LST_MINT = "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1";

const EPOCH_FEE_BEFORE = 0.05;
// `from` is the unix time of the first slot of the epoch where the rate starts applying.
const EPOCH_FEE_FROM: { from: number; fee: number }[] = [
  { from: 1738657794, fee: 0 },     // epoch 737, 2025-02-04T08:29:54Z
  { from: 1747063843, fee: 0.02 },  // epoch 786, 2025-05-12T15:30:43Z
  { from: 1766391299, fee: 0.03 },  // epoch 899, 2025-12-22T08:14:59Z
  { from: 1766730559, fee: 0.04 },  // epoch 901, 2025-12-26T06:29:19Z
  { from: 1767070167, fee: 0.05 },  // epoch 903, 2025-12-30T04:49:27Z
];

// A daily window is rated at its start. A UTC day that contains one of these boundaries
// keeps the rate in effect at 00:00 UTC.
function epochFeeAt(timestamp: number): number {
  let fee = EPOCH_FEE_BEFORE;
  for (const step of EPOCH_FEE_FROM) {
    if (timestamp >= step.from) fee = step.fee;
  }
  return fee;
}

const EPOCH_FEE_TEXT = "5% until 4 February 2025, none from 4 February 2025 at 08:29 UTC until 12 May 2025 at 15:30 UTC, 2% from 12 May 2025 at 15:30 UTC until 22 December 2025 at 08:14 UTC, 3% from 22 December 2025 at 08:14 UTC until 26 December 2025 at 06:29 UTC, 4% from 26 December 2025 at 06:29 UTC until 30 December 2025 at 04:49 UTC, and 5% from 30 December 2025 at 04:49 UTC";
const STAKER_SHARE_TEXT = "95% until 4 February 2025, 100% from 4 February 2025 at 08:29 UTC until 12 May 2025 at 15:30 UTC, 98% from 12 May 2025 at 15:30 UTC until 22 December 2025 at 08:14 UTC, 97% from 22 December 2025 at 08:14 UTC until 26 December 2025 at 06:29 UTC, 96% from 26 December 2025 at 06:29 UTC until 30 December 2025 at 04:49 UTC, and 95% from 30 December 2025 at 04:49 UTC";
const WITHDRAW_TEXT = "Includes 0.1% instant withdrawal fee and 0.1% delayed withdrawal fee";
const MEV_TIPS = "Jito MEV tips claimed by the pool's stake accounts";

const fetch = async (options: FetchOptions) => {
  const epochFee = epochFeeAt(options.startTimestamp);
  const supplySideShare = 1 - epochFee;

  const query = getSqlFromFile("helpers/queries/sol-lst.sql", {
    start: options.startTimestamp,
    end: options.endTimestamp,
    stake_pool_reserve_account: STAKE_POOL_RESERVE_ACCOUNT,
    stake_pool_withdraw_authority: STAKE_POOL_WITHDRAW_AUTHORITY,
    lst_fee_token_account: LST_FEE_TOKEN_ACCOUNT,
    lst_mint: LST_MINT,
    exclude_mints_filter: "AND action!='mint'",
  });

  const results = await queryDuneSql(options, query);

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
    Fees: "Staking rewards from staked SOL on BlazeStake plus deposit and withdrawal fees. Also counts the Jito MEV tips claimed by the pool's stake accounts",
    Revenue: `BlazeStake's epoch fee on staking rewards and on Jito MEV tips (${EPOCH_FEE_TEXT}), plus the 0.1% instant withdrawal fee and the 0.1% delayed withdrawal fee`,
    SupplySideRevenue: `The share of staking rewards and Jito MEV tips that stays in the pool for bSOL holders (${STAKER_SHARE_TEXT})`,
    ProtocolRevenue: `Epoch fee on staking rewards and Jito MEV tips (${EPOCH_FEE_TEXT}), plus deposit and withdrawal fees. Half goes to the treasury/DAO and half to the team`,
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
      [METRIC.STAKING_REWARDS]: `Share of staking rewards left for bSOL holders: ${STAKER_SHARE_TEXT}`,
      [METRIC.MEV_REWARDS]: `Share of Jito MEV tips left for bSOL holders: ${STAKER_SHARE_TEXT}`,
    },
  },
};

export default adapter;
