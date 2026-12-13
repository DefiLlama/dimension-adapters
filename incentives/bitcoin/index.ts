import { Dependencies, FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { CHAIN } from "../../helpers/chains";

const LABEL_MINING = "Mining rewards";
// Bitcoin halving interval is 210,000 blocks with an initial subsidy of 50 BTC (5e9 sats).
const GENESIS_RESUME_TIMESTAMP = 1231459200; // 2009-01-09 UTC (no blocks were mined Jan 4-8, 2009)

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const [row] = await queryAllium(`
    SELECT
      COUNT(*) AS blocks,
      COALESCE(SUM(FLOOR(5000000000 / POWER(2, FLOOR(number / 210000))) / 1e8), 0) AS btc_mined
    FROM bitcoin.raw.blocks
    WHERE timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `);

  const blocks = Number(row?.blocks ?? 0);
  const isFullDayOrLonger = options.endTimestamp - options.startTimestamp >= 86400;
  if (!row || (isFullDayOrLonger && blocks === 0 && options.startTimestamp >= GENESIS_RESUME_TIMESTAMP)) {
    throw new Error(`No Bitcoin blocks indexed in Allium for window ${options.startTimestamp}..${options.endTimestamp}`);
  }

  const btcMined = Number(row.btc_mined);
  if (btcMined > 0) {
    dailyTokenIncentives.addCGToken("bitcoin", btcMined, LABEL_MINING);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BITCOIN],
  start: "2009-01-03",
  protocolType: ProtocolType.CHAIN,
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    TokenIncentives:
      "Tracks BTC block subsidies issued to miners from bitcoin.raw.blocks on Allium using Bitcoin's 210,000-block halving schedule.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_MINING]:
        "BTC block subsidies mined and issued to miners.",
    },
  },
};

export default adapter;
