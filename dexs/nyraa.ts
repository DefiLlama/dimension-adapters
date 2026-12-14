/**
 * Nyraa (https://nyraa.xyz) is a memecoin launchpad on Solana. Coins launch on Meteora's Dynamic Bonding Curve (DBC)
 * program under Nyraa's own config and, once their curve is full, graduate to a Meteora DAMM v2 pool whose liquidity
 * is locked for good.
 *
 * Volume is the quote-token side of every swap of a coin launched on Nyraa: on its bonding curve, then in the pool it
 * graduated to. The configs, the graduated pools and the swap events are the ones fees/nyraa.ts reads its fees from.
 */
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { queryAllium } from "../helpers/allium";
import { timeFilter, u64, u8 } from "../helpers/alliumSolanaEvents";
import { base58Decode } from "../helpers/solana";
import { DAMM_PROGRAM, DBC_PROGRAM, getConfigs, getGraduatedPools } from "../fees/nyraa";

// Meteora emits its events with emit_cpi!, as calls to itself: an 8-byte tag, the 8-byte event discriminator (first
// 8 bytes of sha256("event:<Name>")), then the Borsh body.
// A DBC swap emits EvtSwap, EvtSwap2 and EvtSwap3 for the same trade, so only EvtSwap3 is counted; EvtSwap2 is read
// only to check that every trade still has its EvtSwap3.
const EVENT_CPI_TAG = "e445a52e51cb9a1d";
const DBC_EVT_SWAP2 = "bd4233a826507599";
const DBC_EVT_SWAP3 = "bb77f80dafff403f";
const DAMM_EVT_SWAP2 = "bd4233a826507599";
// event lengths in bytes, tag and discriminator included
const DBC_EVT_SWAP2_LENGTH = 195;
const DBC_EVT_SWAP3_LENGTH = 172;
const DAMM_EVT_SWAP2_LENGTH = 196;

// As in fees/nyraa.ts: volume is counted in a config's quote token when it is one of these. Nyraa's other configs are
// quoted in tokenized stocks and commodities, which have no reliable price here, and are left out.
const QUOTE_MINTS = [ADDRESSES.solana.SOL, ADDRESSES.solana.USDC];

const toHex = (address: string) => Buffer.from(base58Decode(address)).toString("hex");

const fetch = async (options: FetchOptions) => {
  const configs = await getConfigs(QUOTE_MINTS);
  const graduatedPools = await getGraduatedPools(configs);

  const configByHex: Record<string, string> = {};
  Object.keys(configs).forEach((config) => { configByHex[toHex(config)] = config; });
  const poolByHex: Record<string, string> = {};
  Object.keys(graduatedPools).forEach((pool) => { poolByHex[toHex(pool)] = pool; });
  const configHexes = Object.keys(configByHex).map((hex) => `'${hex}'`);
  const poolHexes = Object.keys(poolByHex).map((hex) => `'${hex}'`);

  const rows = await queryAllium(`
    WITH events AS (
      SELECT txn_id, program_id, SUBSTR(data_hex, 17, 16) AS event, LENGTH(data_hex) / 2 AS len, data_hex
      FROM solana.raw.inner_instructions
      WHERE program_id IN ('${DBC_PROGRAM}', '${DAMM_PROGRAM}')
        AND parent_tx_success
        AND ${timeFilter(options)}
        AND LEFT(data_hex, 16) = '${EVENT_CPI_TAG}'
        AND (
          -- DBC EvtSwap2 / EvtSwap3: pool at 16, config at 48
          (program_id = '${DBC_PROGRAM}' AND SUBSTR(data_hex, 17, 16) IN ('${DBC_EVT_SWAP2}', '${DBC_EVT_SWAP3}')
            AND ${configHexes.length ? `SUBSTR(data_hex, 97, 64) IN (${configHexes.join(", ")})` : "FALSE"})
          -- DAMM v2 EvtSwap2: pool at 16
          OR (program_id = '${DAMM_PROGRAM}' AND SUBSTR(data_hex, 17, 16) = '${DAMM_EVT_SWAP2}'
            AND ${poolHexes.length ? `SUBSTR(data_hex, 33, 64) IN (${poolHexes.join(", ")})` : "FALSE"})
        )
    ),
    curve AS (
      -- EvtSwap3 (MeteoraAg/dynamic-bonding-curve event.rs): trade_direction at 80 (0: the coin is sold for the quote
      -- token, 1: the quote token is paid for the coin), included_transfer_fee_amount_in at 84,
      -- included_transfer_fee_amount_out at 100. The quote side: what the trader pays on a buy, what the curve pays
      -- out on a sell, the same sides dexs/meteora-dbc counts.
      SELECT txn_id, SUBSTR(data_hex, 97, 64) AS id, ${u8("data_hex", 80)} AS direction,
        IFF(direction = '01', ${u64("data_hex", 84)}, ${u64("data_hex", 100)}) AS quote_amount
      FROM events
      WHERE program_id = '${DBC_PROGRAM}' AND event = '${DBC_EVT_SWAP3}' AND len = ${DBC_EVT_SWAP3_LENGTH}
    ),
    amm AS (
      -- EvtSwap2 (MeteoraAg/damm-v2 event.rs): trade_direction at 48 (0: token A to token B, 1: token B to token A),
      -- included_transfer_fee_amount_in at 148, included_transfer_fee_amount_out at 156. A pool migrated from DBC has
      -- the coin as token A and the quote token as token B.
      SELECT txn_id, SUBSTR(data_hex, 33, 64) AS id, ${u8("data_hex", 48)} AS direction,
        IFF(direction = '01', ${u64("data_hex", 148)}, ${u64("data_hex", 156)}) AS quote_amount
      FROM events
      WHERE program_id = '${DAMM_PROGRAM}' AND len = ${DAMM_EVT_SWAP2_LENGTH}
    ),
    unexpected AS (
      -- events of an unknown layout (the program was likely upgraded) or with a trade direction this adapter does not know
      SELECT txn_id FROM events
      WHERE NOT (program_id = '${DBC_PROGRAM}' AND event = '${DBC_EVT_SWAP2}' AND len = ${DBC_EVT_SWAP2_LENGTH})
        AND NOT (program_id = '${DBC_PROGRAM}' AND event = '${DBC_EVT_SWAP3}' AND len = ${DBC_EVT_SWAP3_LENGTH})
        AND NOT (program_id = '${DAMM_PROGRAM}' AND len = ${DAMM_EVT_SWAP2_LENGTH})
      UNION ALL
      SELECT txn_id FROM curve WHERE direction NOT IN ('00', '01')
      UNION ALL
      SELECT txn_id FROM amm WHERE direction NOT IN ('00', '01')
    ),
    unpaired AS (
      SELECT txn_id
      FROM events
      WHERE program_id = '${DBC_PROGRAM}'
      GROUP BY txn_id
      HAVING COUNT_IF(event = '${DBC_EVT_SWAP2}') <> COUNT_IF(event = '${DBC_EVT_SWAP3}')
    ),
    checks AS (
      SELECT
        (SELECT COUNT(*) FROM unexpected) AS unexpected_count,
        (SELECT MIN(txn_id) FROM unexpected) AS unexpected_tx,
        (SELECT COUNT(*) FROM unpaired) AS unpaired_count,
        (SELECT MIN(txn_id) FROM unpaired) AS unpaired_tx,
        -- the transfers table is built from the raw ones, so rows past the window mean the window is complete
        EXISTS (SELECT 1 FROM solana.assets.transfers
          WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    )
    SELECT 'check' AS kind, unexpected_count, unexpected_tx, unpaired_count, unpaired_tx, indexed, NULL AS id, NULL AS volume
    FROM checks
    UNION ALL
    -- sums are returned as text so they reach the balances exactly
    SELECT 'curve', NULL, NULL, NULL, NULL, NULL, id, TO_VARCHAR(SUM(quote_amount))
    FROM curve
    GROUP BY id
    UNION ALL
    SELECT 'pool', NULL, NULL, NULL, NULL, NULL, id, TO_VARCHAR(SUM(quote_amount))
    FROM amm
    GROUP BY id
  `);

  const check = rows.find((row: any) => String(row.kind).toLowerCase() === "check");
  if (!check) throw new Error("nyraa: empty Allium response");
  if (!check.indexed) throw new Error(`nyraa: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  if (Number(check.unexpected_count) > 0)
    throw new Error(`nyraa: ${check.unexpected_count} Meteora swap events that cannot be read (unknown layout or trade direction), e.g. in ${check.unexpected_tx}`);
  if (Number(check.unpaired_count) > 0)
    throw new Error(`nyraa: DBC swaps in ${check.unpaired_tx} (and ${Number(check.unpaired_count) - 1} others) do not emit one EvtSwap3 per EvtSwap2`);

  const dailyVolume = options.createBalances();

  rows.forEach((row: any) => {
    const kind = String(row.kind).toLowerCase();
    if (kind === "check") return;
    const id = String(row.id).toLowerCase();

    if (kind === "curve") {
      const config = configByHex[id];
      if (!config) throw new Error(`nyraa: Allium returned volume for unknown DBC config ${row.id}`);
      dailyVolume.add(configs[config].quoteMint, String(row.volume));
      return;
    }

    const pool = poolByHex[id];
    if (!pool) throw new Error(`nyraa: Allium returned volume for unknown DAMM v2 pool ${row.id}`);
    dailyVolume.add(graduatedPools[pool].quoteMint, String(row.volume));
  });

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-10-28", // Nyraa's config was created on 2026-10-28 07:39 UTC, its first coin the same day
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  doublecounted: true, // Nyraa coins trade on Meteora DBC curves and DAMM v2 pools, also counted on Meteora's listings
  methodology: {
    Volume: "The quote-token (SOL) side of every swap of a coin launched on Nyraa: on its Meteora DBC bonding curve and, once the coin has graduated, in its Meteora DAMM v2 pool, whichever app or router the trade came through. Swaps of other tokens made in the Nyraa app are not included.",
  },
};

export default adapter;
