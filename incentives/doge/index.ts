import { Dependencies, FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { CHAIN } from "../../helpers/chains";

const LABEL_MINING = "Mining rewards";
// Block 145,000 (2014-03-17T22:17:59Z) switched Dogecoin from random rewards to fixed block subsidies.
// Ref: https://github.com/dogecoin/dogecoin/blob/master/src/chainparams.cpp
const FIXED_REWARD_ERA_TIMESTAMP = Date.UTC(2014, 2, 17, 23, 0, 0) / 1000;

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  let blocks = 0;
  let dogeMined = 0;

  if (options.startTimestamp >= FIXED_REWARD_ERA_TIMESTAMP) {
    // Blocks >= 145,000 have deterministic per-block subsidies from block height.
    const [row] = await queryAllium(`
      SELECT
        COUNT(*) AS blocks,
        COALESCE(SUM(
          CASE
            WHEN number >= 600000 THEN 10000
            WHEN number >= 500000 THEN 15625
            WHEN number >= 400000 THEN 31250
            WHEN number >= 300000 THEN 62500
            WHEN number >= 200000 THEN 125000
            ELSE 250000
          END
        ), 0) AS doge_mined
      FROM dogecoin.raw.blocks
      WHERE number >= 145000
        AND timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    `);
    blocks = Number(row?.blocks ?? 0);
    dogeMined = Number(row?.doge_mined ?? 0);
  } else {
    // Early era (blocks 1..144,999 had random subsidies): combine observed coinbase outputs
    // for blocks < 145,000 with deterministic subsidies for any blocks >= 145,000 in the window.
    const [row] = await queryAllium(`
      WITH early AS (
        SELECT
          COUNT(*) AS blocks,
          COALESCE(SUM(output_value_float), 0) AS doge_mined
        FROM dogecoin.raw.transactions
        WHERE is_coinbase = TRUE
          AND block_number > 0
          AND block_number < 145000
          AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      ),
      fixed AS (
        SELECT
          COUNT(*) AS blocks,
          COALESCE(SUM(
            CASE
              WHEN number >= 600000 THEN 10000
              WHEN number >= 500000 THEN 15625
              WHEN number >= 400000 THEN 31250
              WHEN number >= 300000 THEN 62500
              WHEN number >= 200000 THEN 125000
              ELSE 250000
            END
          ), 0) AS doge_mined
        FROM dogecoin.raw.blocks
        WHERE number >= 145000
          AND timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
          AND timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      )
      SELECT
        early.blocks + fixed.blocks AS blocks,
        early.doge_mined + fixed.doge_mined AS doge_mined
      FROM early, fixed
    `);
    blocks = Number(row?.blocks ?? 0);
    dogeMined = Number(row?.doge_mined ?? 0);
  }

  if (blocks === 0) {
    throw new Error(`No Dogecoin blocks indexed in Allium for window ${options.startTimestamp}..${options.endTimestamp}`);
  }

  if (dogeMined > 0) {
    dailyTokenIncentives.addCGToken("dogecoin", dogeMined, LABEL_MINING);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.DOGE],
  start: "2013-12-08",
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    TokenIncentives:
      "Tracks actual DOGE block subsidies issued to miners from dogecoin.raw.blocks (and coinbase transactions for pre-block 145,000 random-reward blocks) on Allium.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]:
        "DOGE block subsidies mined and issued to miners.",
    },
  },
};

export default adapter;
