import { createHash } from "crypto";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { DAMM_PROGRAM, DBC_PROGRAM, getConfigs, getGraduatedPools } from "../fees/nyraa";

// Anchor instruction discriminators: first 8 bytes of sha256("global:<name>"); DBC and DAMM v2 share swap/swap2
const discriminator = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8).toString("hex");
const SWAPS = ["swap", "swap2"].map(discriminator);
const LAUNCHES = ["initialize_virtual_pool_with_spl_token", "initialize_virtual_pool_with_token2022"].map(discriminator);

export const NYRAA_START = "2026-10-28";

type NyraaTargets = { configs: string[]; pools: string[] };

// every Nyraa DBC config, whatever its quote token, and the DAMM v2 pools its coins graduated to
export const getNyraaTargets = async (): Promise<NyraaTargets> => {
  const configs = await getConfigs();
  const pools = await getGraduatedPools(configs);
  return { configs: Object.keys(configs), pools: Object.keys(pools) };
};

const quoted = (values: string[]) => values.map((value) => `'${value}'`).join(", ");
const among = (column: string, values: string[]) => (values.length ? `${column} IN (${quoted(values)})` : "FALSE");

// Account positions (MeteoraAg/dynamic-bonding-curve and MeteoraAg/damm-v2 IDLs): DBC swap/swap2 config 1, payer 9;
// DBC launches config 0, creator 2; DAMM v2 swap/swap2 pool 1, payer 8. Inner instructions cover swaps routed via Jupiter.
export const nyraaCallsSql = ({ configs, pools }: NyraaTargets, from: number, to: number) => {
  const calls = (table: string) => `
    SELECT txn_id, block_timestamp,
      CASE
        WHEN program_id = '${DAMM_PROGRAM}' THEN accounts[8]::STRING
        WHEN data_hex_first16 IN (${quoted(SWAPS)}) THEN accounts[9]::STRING
        ELSE accounts[2]::STRING
      END AS wallet
    FROM ${table}
    WHERE program_id IN ('${DBC_PROGRAM}', '${DAMM_PROGRAM}')
      AND parent_tx_success
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${from}) AND block_timestamp < TO_TIMESTAMP_NTZ(${to})
      AND (
        (program_id = '${DBC_PROGRAM}' AND data_hex_first16 IN (${quoted(SWAPS)}) AND ${among("accounts[1]::STRING", configs)})
        OR (program_id = '${DBC_PROGRAM}' AND data_hex_first16 IN (${quoted(LAUNCHES)}) AND ${among("accounts[0]::STRING", configs)})
        OR (program_id = '${DAMM_PROGRAM}' AND data_hex_first16 IN (${quoted(SWAPS)}) AND ${among("accounts[1]::STRING", pools)})
      )`;
  return `${calls("solana.raw.instructions")} UNION ALL ${calls("solana.raw.inner_instructions")}`;
};

// true once Allium holds blocks past the window
export const indexedSql = (to: number) => `
  (SELECT MAX(block_timestamp) >= TO_TIMESTAMP_NTZ(${to}) FROM solana.raw.instructions
    WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${to - 600}) AND block_timestamp < TO_TIMESTAMP_NTZ(${to + 600}))`;

const fetch = async (options: FetchOptions) => {
  const start = options.startOfDay;
  const end = start + 86400;
  const targets = await getNyraaTargets();

  const [row] = await queryAllium(`
    WITH calls AS (${nyraaCallsSql(targets, start, end)})
    SELECT
      COUNT(DISTINCT wallet) AS active_users,
      COUNT(DISTINCT txn_id) AS txs,
      COUNT_IF(wallet IS NULL) AS missing_wallet,
      ${indexedSql(end)} AS indexed
    FROM calls`);
  if (!row?.indexed) throw new Error(`nyraa: Allium has not indexed Solana past ${new Date(end * 1e3).toISOString()} yet`);
  if (Number(row.missing_wallet) > 0) throw new Error("nyraa: a swap or launch has no wallet account, an instruction layout changed");

  return {
    dailyActiveUsers: Number(row.active_users),
    dailyTransactionsCount: Number(row.txs),
  };
};

const adapter: SimpleAdapter = {
  version: 1, // unique wallets per day cannot be summed from hourly counts
  fetch,
  chains: [CHAIN.SOLANA],
  start: NYRAA_START,
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    ActiveUsers:
      "Unique wallets that traded a coin launched on Nyraa, or launched one, that day: the payer of each swap on a Nyraa bonding curve (Meteora's Dynamic Bonding Curve program under Nyraa's configs) or on the Meteora pool a Nyraa coin graduated to, and the creator of each launch. Excludes app sign-ups that never traded and trades of coins not launched on Nyraa.",
    TransactionsCount: "Transactions that day with at least one such swap or launch.",
  },
};

export default adapter;
