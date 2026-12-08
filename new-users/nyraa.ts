/**
 * Nyraa (https://nyraa.xyz): wallets that traded or launched a Nyraa coin for the first time that day. What a user
 * is, and how Nyraa's calls are told from the rest of Meteora's programs, is in active-users/nyraa.ts.
 */
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { NYRAA_START, getNyraaTargets, indexedSql, nyraaCallsSql } from "../active-users/nyraa";

const FIRST_DAY = Date.parse(`${NYRAA_START}T00:00:00Z`) / 1e3;

const fetch = async (options: FetchOptions) => {
  const start = options.startOfDay;
  const end = start + 86400;
  const targets = await getNyraaTargets();

  // Every wallet's first swap or launch since Nyraa's first day; the new ones are those whose first falls in the day
  const [row] = await queryAllium(`
    WITH first_calls AS (
      SELECT wallet, MIN(block_timestamp) AS first_call
      FROM (${nyraaCallsSql(targets, FIRST_DAY, end)})
      GROUP BY wallet
    )
    SELECT
      COUNT_IF(wallet IS NOT NULL AND first_call >= TO_TIMESTAMP_NTZ(${start})) AS new_users,
      COUNT_IF(wallet IS NULL) AS missing_wallet,
      ${indexedSql(end)} AS indexed
    FROM first_calls`);
  if (!row) throw new Error("nyraa: empty Allium response");
  if (!row.indexed) throw new Error(`nyraa: Allium has not indexed Solana past ${new Date(end * 1e3).toISOString()} yet`);
  if (Number(row.missing_wallet) > 0) throw new Error("nyraa: a swap or launch has no wallet account, an instruction layout changed");

  return { dailyNewUsers: Number(row.new_users) };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: NYRAA_START,
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    NewUsers:
      "Wallets that traded a coin launched on Nyraa (on its bonding curve or on the Meteora pool it graduated to), or launched one, for the first time that day. Excludes app sign-ups that never traded and trades of coins not launched on Nyraa.",
  },
};

export default adapter;
