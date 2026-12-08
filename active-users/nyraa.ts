/**
 * Nyraa (https://nyraa.xyz) is a memecoin launchpad and trading app on Solana. Its coins launch on Meteora's Dynamic
 * Bonding Curve (DBC) program under Nyraa's own configs and graduate to a Meteora DAMM v2 pool in which Nyraa holds
 * half of the locked liquidity (see fees/nyraa.ts, which this adapter shares its pool discovery with).
 *
 * Nyraa's activity is every swap and launch that names one of Nyraa's configs, and every swap on a pool a Nyraa coin
 * graduated to, whichever app or router sent it. A user is the wallet that acts in such a call, read from the
 * instruction's accounts and not from the transaction's signers, so a routed swap or a sponsored transaction still
 * counts the trader:
 *   DBC swap / swap2                                  config at account 1, payer (the trader) at account 9
 *   DBC initialize_virtual_pool_with_spl_token /
 *       initialize_virtual_pool_with_token2022        config at account 0, creator at account 2
 *   DAMM v2 swap / swap2                              pool at account 1, payer (the trader) at account 8
 * (MeteoraAg/dynamic-bonding-curve and MeteoraAg/damm-v2, programs/<name>/src/instructions)
 *
 * Not counted: what people do in the Nyraa app with coins that were not launched on Nyraa, and liquidity providers
 * of graduated pools.
 */
import { createHash } from "crypto";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { base58Encode, getProgramAccounts } from "../helpers/solana";
import { Config, getGraduatedPools } from "../fees/nyraa";

// Nyraa's revenue wallet, and the fee claimer of its DBC configs
// https://solscan.io/account/HB62sq7jc85nGZMAMZZRa6pyWU1k2FniZdN1Qy7q3L4b
const FEE_CLAIMER = "HB62sq7jc85nGZMAMZZRa6pyWU1k2FniZdN1Qy7q3L4b";
const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
const DAMM_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";

// Anchor discriminators: the first 8 bytes of sha256("account:<Name>") and of sha256("global:<instruction>").
// Both programs name their swaps "swap" and "swap2", so the two share them.
const sha8 = (text: string) => createHash("sha256").update(text).digest().subarray(0, 8);
const POOL_CONFIG = sha8("account:PoolConfig");
const SWAPS = ["swap", "swap2"].map((name) => sha8(`global:${name}`).toString("hex"));
const LAUNCHES = ["initialize_virtual_pool_with_spl_token", "initialize_virtual_pool_with_token2022"].map((name) => sha8(`global:${name}`).toString("hex"));

// The day of Nyraa's first config and first launch
export const NYRAA_START = "2026-10-28";

export type NyraaTargets = { configs: string[]; pools: string[] };

// Nyraa's DBC configs, by fee claimer (DBC PoolConfig: quote_mint at byte 8, fee_claimer at 40,
// creator_trading_fee_percentage at 245), and the DAMM v2 pools their coins graduated to. Unlike the fees adapter,
// which prices fees and so keeps SOL and USDC configs only, every config counts here: a user is a user whatever
// the coin is quoted in. The fee claimer is fixed when a config is created and a graduated pool's locked liquidity
// never leaves, so what is found now holds for every past day.
export const getNyraaTargets = async (): Promise<NyraaTargets> => {
  const accounts = await getProgramAccounts({
    programId: DBC_PROGRAM,
    encoding: "base64",
    filters: [
      { memcmp: { offset: 0, bytes: base58Encode(POOL_CONFIG) } },
      { memcmp: { offset: 40, bytes: FEE_CLAIMER } },
    ],
  });
  if (!accounts.length) throw new Error("nyraa: no DBC config found for the fee claimer");
  const configs: Record<string, Config> = {};
  accounts.forEach(({ pubkey, account }: { pubkey: string; account: { data: string[] } }) => {
    const data = Buffer.from(account.data[0], "base64");
    configs[pubkey] = { quoteMint: base58Encode(data.subarray(8, 40)), creatorPercentage: data.readUInt8(245) };
  });
  const pools = await getGraduatedPools(configs);
  return { configs: Object.keys(configs), pools: Object.keys(pools) };
};

const quoted = (values: string[]) => values.map((value) => `'${value}'`).join(", ");
// "x IN ()" is not SQL: a list with nothing in it matches nothing
const among = (column: string, values: string[]) => (values.length ? `${column} IN (${quoted(values)})` : "FALSE");

// Every swap and launch of Nyraa's between two unix times, with the wallet that made it. The programs are called
// directly by Nyraa's app and from inside a router (Jupiter), so both instruction tables are read.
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

// True once Allium holds blocks past the window: a quiet day is then a quiet day, not ingestion lag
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
  if (!row) throw new Error("nyraa: empty Allium response");
  if (!row.indexed) throw new Error(`nyraa: Allium has not indexed Solana past ${new Date(end * 1e3).toISOString()} yet`);
  if (Number(row.missing_wallet) > 0) throw new Error("nyraa: a swap or launch has no wallet account, an instruction layout changed");

  return {
    dailyActiveUsers: Number(row.active_users),
    dailyTransactionsCount: Number(row.txs),
  };
};

// version 1: a day's unique wallets cannot be summed from hourly slices
const adapter: SimpleAdapter = {
  version: 1,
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
