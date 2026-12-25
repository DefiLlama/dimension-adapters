import { Dependencies, FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";

const LABEL_BLOCK_REWARDS = "Block rewards";
const LABEL_VOTING_REWARDS = "Voting rewards";

// TRX per block, chain parameters getWitnessPayPerBlock and getWitness127PayPerBlock: https://api.trongrid.io/wallet/getchainparameters
// Block 73,045,997 is the first one paid at the rates set by TRON proposal #102
const RATE_CUT_BLOCK = 73045997;
const REWARDS_BEFORE_CUT = { block: 16, voting: 160 };
const REWARDS_AFTER_CUT = { block: 8, voting: 128 };

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const dailyTokenIncentives = options.createBalances();

  // Blocks from the day after the window only show that Allium has indexed past its end
  const [row] = await queryAllium(`
    SELECT
      COUNT_IF(timestamp < TO_TIMESTAMP_NTZ(${endTimestamp}) AND number < ${RATE_CUT_BLOCK}) AS blocks_before_cut,
      COUNT_IF(timestamp < TO_TIMESTAMP_NTZ(${endTimestamp}) AND number >= ${RATE_CUT_BLOCK}) AS blocks_after_cut,
      COUNT_IF(timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp})) > 0 AS indexed
    FROM tron.raw.blocks
    WHERE timestamp >= TO_TIMESTAMP_NTZ(${startTimestamp})
      AND timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 86400})
  `);
  if (!row?.indexed) throw new Error(`Allium has not indexed Tron past ${new Date(endTimestamp * 1e3).toISOString()} yet`);

  const blocksBeforeCut = Number(row.blocks_before_cut);
  const blocksAfterCut = Number(row.blocks_after_cut);

  dailyTokenIncentives.addCGToken("tron", blocksBeforeCut * REWARDS_BEFORE_CUT.block + blocksAfterCut * REWARDS_AFTER_CUT.block, LABEL_BLOCK_REWARDS);
  dailyTokenIncentives.addCGToken("tron", blocksBeforeCut * REWARDS_BEFORE_CUT.voting + blocksAfterCut * REWARDS_AFTER_CUT.voting, LABEL_VOTING_REWARDS);

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.TRON],
  start: "2019-11-06",
  protocolType: ProtocolType.CHAIN,
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    TokenIncentives:
      "New TRX issued with every block to Super Representatives, partners and the accounts that vote for them: 136 TRX per block, 176 TRX before 13 June 2025. Transaction fees are not included.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_BLOCK_REWARDS]:
        "TRX issued to the Super Representative that produces each block, shared with its voters after a commission: 8 TRX per block, 16 TRX before 13 June 2025.",
      [LABEL_VOTING_REWARDS]:
        "TRX issued to the 127 most-voted Super Representatives and partners in proportion to their votes, shared with their voters after a commission: 128 TRX per block, 160 TRX before 13 June 2025.",
    },
  },
};

export default adapter;
