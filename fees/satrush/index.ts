import ADDRESSES from "../../helpers/coreAssets.json";
import {
  Dependencies,
  FetchOptions,
  FetchResult,
  SimpleAdapter,
} from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { u64 } from "../../helpers/alliumSolanaEvents";

const USDC_MINT = ADDRESSES.solana.USDC;

// Satrush on-chain program; owner of all protocol PDAs below
// (verifiable via getAccountInfo: each account's owner is this program).
const SATRUSH_PROGRAM = "satRushGBRY2vgapeTAkoxz26vL2cYqyPi6CnBj7Tco";

// PDAs owned by the Satrush program:
// Board account that receives miner USDC deployments and stores Sat Strike prize pool
const BOARD_PDA = "FbVd1fsYKpEj1Bzupbjo2VGJyfgLU9aw4r8U5uuR8v6s";
// Vault accumulating the Epoch prize pool
const EPOCH_VAULT_PDA = "Ei1gqB9fyR7F7JBPz49YjkAD5karR4iqxPoyYczJGk8Q";
// Vault accumulating the 1 BTC prize pool
const ONE_BTC_VAULT_PDA = "9xMBPy3aRD92QvkhYZfVwJ6ZvfLTzM84pX6ZbjBnHfGP";
// Treasury collecting the protocol fees
const TREASURY_PDA = "FP7MRz61w5HEhFa3s4ifn26A3yQGHVdvPjhqu34jfQPt";

// ---------------------------------------------------------------------------
// Legacy V2 fee model, before the 2026-12-17 program upgrade. Kept for
// historical windows so refills before the upgrade stay reproducible.
// ---------------------------------------------------------------------------

// blockTime of the update_deploy_fees config tx that set the V2 fee rates.
// https://solscan.io/tx/28aFtbspjjdDB7Ags2q7tEWFME6zm1RZeBhnXaA1XQx3GaJYT8Ha28hT1F4TD5bSwFWm1CArGaLnAC3F4VLF4p4B
const V2_FEE_RATE_SLOT = 1789066062;

// Share of miner deployments that stays on the board as the Sat Strike prize pool.
// Sourced from the on-chain config account 5pJUG7jjfQxQ8jmrbdpNNCZrNmqXXkppKPNMs4Twfyfc;
// any fee rate change will be preceded by a timestamp update in that account.
// Ordered most recent first; `from` is the blockTime of the config update tx.
const SAT_STRIKE_FEE_SCHEDULE = [
  { from: V2_FEE_RATE_SLOT, bps: 208 },
  // https://solscan.io/tx/VhfQdM5peym4ceKzSyTC6FGSj8sTUb2QjG7LyGVrahES3N67BGs54BwQU4oXAMDLAZgm2n16B4dVXpM4gwoUP4d
  { from: 1786633366, bps: 294 },
  // https://solscan.io/tx/4Ljdn8QsPGBUX9UJLr7o6Qkgz7NZcoPewTt3vmbtBDQRbW3posSfXT5LX8v8ax9QLG18MUaHxsFoFN3uNpqrAGrZ
  { from: 1786488229, bps: 280 },
  { from: 0, bps: 264 },
];
const BPS_DENOMINATOR = 10000;

// SQL expression resolving the Sat Strike fee BPS in effect at a transfer's
// block_timestamp, so windows straddling a rate change stay accurate.
const SAT_STRIKE_BPS_SQL = `CASE ${SAT_STRIKE_FEE_SCHEDULE.slice(0, -1)
  .map(
    ({ from, bps }) =>
      `WHEN block_timestamp >= TO_TIMESTAMP_NTZ(${from}) THEN ${bps}`
  )
  .join(" ")} ELSE ${
  SAT_STRIKE_FEE_SCHEDULE[SAT_STRIKE_FEE_SCHEDULE.length - 1].bps
} END`;

// Protocol fees are measured directly as treasury inflows. Since the fee
// update above the protocol fee is 150 bps of miner deployments, of which
// 50 bps are reserved for buybacks: 71% for token buybacks & burn, 29% for
// staking BTC buybacks & rewards. Only the remaining 100 bps count as revenue.
const V2_PROTOCOL_FEE_BPS = 150;
const V2_BUYBACK_RESERVE_BPS = 50;
const V2_TOKEN_BUYBACK_SHARE = 0.71;
const V2_STAKING_BTC_BUYBACK_SHARE = 0.29;

// SQL expression resolving the share of a treasury inflow reserved for buybacks
// at the transfer's block_timestamp; nothing was reserved before the fee update.
const BUYBACK_SHARE_SQL = `CASE WHEN block_timestamp >= TO_TIMESTAMP_NTZ(${V2_FEE_RATE_SLOT}) THEN ${V2_BUYBACK_RESERVE_BPS} / ${V2_PROTOCOL_FEE_BPS} ELSE 0 END`;

// ---------------------------------------------------------------------------
// Current fee model (program upgrade at slot 482659717, blockTime
// 2026-12-17T15:42:04Z). The program now charges a protocol fee on every
// deploy and the remaining fee legs on losing tiles at rotation, and emits
// them in the roundRevealed event.
// ---------------------------------------------------------------------------

const CURRENT_FEE_MODEL_FROM = 1797522124; // 2026-12-17T15:42:04Z, slot 482659717

// Anchor emit_cpi tag, followed by the event discriminator (8 bytes) and the
// Borsh payload. Source: https://github.com/Sat-Rush/satrush-sdk/blob/main/idl/satrush.json
const EVENT_CPI_TAG = "e445a52e51cb9a1d";

// publicDeployCreated: deployedUsdAmount (u64, USD base units) at byte 52;
// fixed 75-byte payload (16 tag+discriminator, 32 authority, 4 round_id,
// 8 deployed_usd, 8 total_stake_usd, 4 selection_mask, 3 bools).
const PUBLIC_DEPLOY_CREATED = "a315fedb4bc6b96e";
const PUBLIC_DEPLOY_CREATED_LENGTH = 75;
const PUBLIC_DEPLOY_DEPLOYED_OFFSET = 52;

// roundRevealed: 198-byte payload. Fee legs are u64 amounts in USD base units
// (6 decimals) at the following offsets from the start of data_hex:
const ROUND_REVEALED = "63d5760537d33947";
const ROUND_REVEALED_LENGTH = 198;
const ROUND_REVEALED_FEE_OFFSETS = {
  epoch: 86,
  oneBtc: 94,
  protocol: 102,
  affiliates: 110,
  buybacks: 118,
  strike: 174,
  staking: 182,
  sats: 190,
} as const;

const SAT_STRIKE_FEES = "Mining fees to Sat Strike";
const EPOCH_VAULT_FEES = "Mining fees to Epoch Vault";
const ONE_BTC_VAULT_FEES = "Mining fees to 1 BTC Vault";
const PROTOCOL_FEES = "Mining fees to Protocol";
const TOKEN_BUYBACKS = "Mining fees to Token buybacks & burn";
const STAKING_BTC_BUYBACKS = "Mining fees to Staking BTC buybacks & rewards";
const AFFILIATE_FEES = "Mining fees to Affiliates";
const ROUND_SATS_FEES = "Mining fees to Round BTC rewards";

const VAULT_PDAS = [
  BOARD_PDA,
  EPOCH_VAULT_PDA,
  ONE_BTC_VAULT_PDA,
  TREASURY_PDA,
];

const legacyFetch = async (
  options: FetchOptions,
  from: number,
  to: number
): Promise<FetchResult> => {
  const vaultPdaList = VAULT_PDAS.map((a) => `'${a}'`).join(", ");

  // Miners deploy USDC to the board; the board later forwards the epoch,
  // 1 BTC and protocol fee cuts to their vaults, so board inflows are
  // counted only when they come from outside the tracked accounts.
  // The outer_program_id filter keeps only transfers executed by Satrush
  // program instructions, ignoring direct/arbitrary transfers into the PDAs.
  const rows: {
    to_address: string;
    amount: number;
    strike_fee_amount: number;
    buyback_amount: number;
  }[] = await queryAllium(`
    SELECT
      to_address,
      SUM(raw_amount) AS amount,
      SUM(raw_amount * (${SAT_STRIKE_BPS_SQL})) / ${BPS_DENOMINATOR} AS strike_fee_amount,
      SUM(raw_amount * (${BUYBACK_SHARE_SQL})) AS buyback_amount
    FROM solana.assets.transfers
    WHERE mint = '${USDC_MINT}'
      AND (
        block_timestamp >=
        TO_TIMESTAMP_NTZ(${from})
        AND block_timestamp <
        TO_TIMESTAMP_NTZ(${to})
      )
      AND to_address IN (${vaultPdaList})
      AND outer_program_id = '${SATRUSH_PROGRAM}'
    GROUP BY to_address
  `);

  const inflows: Record<string, number> = {};
  const strikeFeesByAddress: Record<string, number> = {};
  const buybacksByAddress: Record<string, number> = {};
  rows.forEach((row) => {
    inflows[row.to_address] = Number(row.amount) || 0;
    strikeFeesByAddress[row.to_address] = Number(row.strike_fee_amount) || 0;
    buybacksByAddress[row.to_address] = Number(row.buyback_amount) || 0;
  });

  const boardInflow = inflows[BOARD_PDA] ?? 0;
  const strikeFees = strikeFeesByAddress[BOARD_PDA] ?? 0;
  const epochFees = inflows[EPOCH_VAULT_PDA] ?? 0;
  const oneBtcFees = inflows[ONE_BTC_VAULT_PDA] ?? 0;
  const treasuryInflow = inflows[TREASURY_PDA] ?? 0;
  const buybackReserve = buybacksByAddress[TREASURY_PDA] ?? 0;
  const protocolFees = treasuryInflow - buybackReserve;
  const tokenBuybacks = buybackReserve * V2_TOKEN_BUYBACK_SHARE;
  const stakingBtcBuybacks = buybackReserve * V2_STAKING_BTC_BUYBACK_SHARE;

  const dailyVolume = options.createBalances();
  dailyVolume.add(USDC_MINT, boardInflow);

  const dailyFees = options.createBalances();
  dailyFees.add(USDC_MINT, strikeFees, SAT_STRIKE_FEES);
  dailyFees.add(USDC_MINT, epochFees, EPOCH_VAULT_FEES);
  dailyFees.add(USDC_MINT, oneBtcFees, ONE_BTC_VAULT_FEES);
  dailyFees.add(USDC_MINT, protocolFees, PROTOCOL_FEES);
  dailyFees.add(USDC_MINT, tokenBuybacks, TOKEN_BUYBACKS);
  dailyFees.add(USDC_MINT, stakingBtcBuybacks, STAKING_BTC_BUYBACKS);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.add(USDC_MINT, strikeFees, SAT_STRIKE_FEES);
  dailySupplySideRevenue.add(USDC_MINT, epochFees, EPOCH_VAULT_FEES);
  dailySupplySideRevenue.add(USDC_MINT, oneBtcFees, ONE_BTC_VAULT_FEES);

  const dailyProtocolRevenue = options.createBalances();
  dailyProtocolRevenue.add(USDC_MINT, protocolFees, PROTOCOL_FEES);

  const dailyHoldersRevenue = options.createBalances();
  dailyHoldersRevenue.add(USDC_MINT, tokenBuybacks, TOKEN_BUYBACKS);
  dailyHoldersRevenue.add(USDC_MINT, stakingBtcBuybacks, STAKING_BTC_BUYBACKS);

  const dailyRevenue = options.createBalances();
  dailyRevenue.add(USDC_MINT, protocolFees, PROTOCOL_FEES);
  dailyRevenue.add(USDC_MINT, tokenBuybacks, TOKEN_BUYBACKS);
  dailyRevenue.add(USDC_MINT, stakingBtcBuybacks, STAKING_BTC_BUYBACKS);

  return {
    dailyVolume,
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const eventFetch = async (
  options: FetchOptions,
  from: number,
  to: number
): Promise<FetchResult> => {
  const [row] = await queryAllium(`
    WITH deploys AS (
      SELECT
        COALESCE(SUM(${u64("data_hex", PUBLIC_DEPLOY_DEPLOYED_OFFSET)}), 0)::VARCHAR AS deployed,
        COUNT_IF(LENGTH(data_hex) / 2 <> ${PUBLIC_DEPLOY_CREATED_LENGTH}) AS deploy_unknown_layout
      FROM solana.raw.inner_instructions
      WHERE program_id = '${SATRUSH_PROGRAM}'
        AND parent_tx_success
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${from})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${to})
        AND LEFT(data_hex, 16) = '${EVENT_CPI_TAG}'
        AND SUBSTR(data_hex, 17, 16) = '${PUBLIC_DEPLOY_CREATED}'
    ),
    rounds AS (
      SELECT
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.epoch)}), 0)::VARCHAR AS epoch_fees,
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.oneBtc)}), 0)::VARCHAR AS one_btc_fees,
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.protocol)}), 0)::VARCHAR AS protocol_fees,
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.affiliates)}), 0)::VARCHAR AS affiliate_fees,
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.buybacks)}), 0)::VARCHAR AS buybacks_fees,
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.strike)}), 0)::VARCHAR AS strike_fees,
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.staking)}), 0)::VARCHAR AS staking_fees,
        COALESCE(SUM(${u64("data_hex", ROUND_REVEALED_FEE_OFFSETS.sats)}), 0)::VARCHAR AS sats_fees,
        COUNT_IF(LENGTH(data_hex) / 2 <> ${ROUND_REVEALED_LENGTH}) AS round_unknown_layout
      FROM solana.raw.inner_instructions
      WHERE program_id = '${SATRUSH_PROGRAM}'
        AND parent_tx_success
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${from})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${to})
        AND LEFT(data_hex, 16) = '${EVENT_CPI_TAG}'
        AND SUBSTR(data_hex, 17, 16) = '${ROUND_REVEALED}'
    ),
    checks AS (
      SELECT EXISTS (
        SELECT 1 FROM solana.assets.transfers
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${to})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${to + 900})
      ) AS indexed
    )
    SELECT
      d.deployed,
      d.deploy_unknown_layout,
      r.epoch_fees,
      r.one_btc_fees,
      r.protocol_fees,
      r.affiliate_fees,
      r.buybacks_fees,
      r.strike_fees,
      r.staking_fees,
      r.sats_fees,
      r.round_unknown_layout,
      c.indexed
    FROM deploys d, rounds r, checks c
  `);

  if (!row) throw new Error("satrush: empty Allium response");
  if (!row.indexed)
    throw new Error(
      `satrush: Allium has not indexed Solana past ${new Date(
        to * 1e3
      ).toISOString()} yet`
    );
  if (Number(row.deploy_unknown_layout) > 0)
    throw new Error(
      `satrush: ${row.deploy_unknown_layout} publicDeployCreated events with an unknown layout`
    );
  if (Number(row.round_unknown_layout) > 0)
    throw new Error(
      `satrush: ${row.round_unknown_layout} roundRevealed events with an unknown layout`
    );

  const deployed = BigInt(row.deployed);
  const strikeFees = BigInt(row.strike_fees);
  const epochFees = BigInt(row.epoch_fees);
  const oneBtcFees = BigInt(row.one_btc_fees);
  const protocolFees = BigInt(row.protocol_fees);
  const affiliateFees = BigInt(row.affiliate_fees);
  const buybacksFees = BigInt(row.buybacks_fees);
  const stakingFees = BigInt(row.staking_fees);
  const satsFees = BigInt(row.sats_fees);

  const dailyVolume = options.createBalances();
  dailyVolume.add(USDC_MINT, deployed.toString());

  const dailyFees = options.createBalances();
  dailyFees.add(USDC_MINT, strikeFees.toString(), SAT_STRIKE_FEES);
  dailyFees.add(USDC_MINT, epochFees.toString(), EPOCH_VAULT_FEES);
  dailyFees.add(USDC_MINT, oneBtcFees.toString(), ONE_BTC_VAULT_FEES);
  dailyFees.add(USDC_MINT, protocolFees.toString(), PROTOCOL_FEES);
  dailyFees.add(USDC_MINT, affiliateFees.toString(), AFFILIATE_FEES);
  dailyFees.add(USDC_MINT, buybacksFees.toString(), TOKEN_BUYBACKS);
  dailyFees.add(USDC_MINT, stakingFees.toString(), STAKING_BTC_BUYBACKS);
  dailyFees.add(USDC_MINT, satsFees.toString(), ROUND_SATS_FEES);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.add(USDC_MINT, strikeFees.toString(), SAT_STRIKE_FEES);
  dailySupplySideRevenue.add(USDC_MINT, epochFees.toString(), EPOCH_VAULT_FEES);
  dailySupplySideRevenue.add(USDC_MINT, oneBtcFees.toString(), ONE_BTC_VAULT_FEES);
  dailySupplySideRevenue.add(USDC_MINT, affiliateFees.toString(), AFFILIATE_FEES);
  dailySupplySideRevenue.add(USDC_MINT, satsFees.toString(), ROUND_SATS_FEES);

  const dailyProtocolRevenue = options.createBalances();
  dailyProtocolRevenue.add(USDC_MINT, protocolFees.toString(), PROTOCOL_FEES);

  const dailyHoldersRevenue = options.createBalances();
  dailyHoldersRevenue.add(USDC_MINT, buybacksFees.toString(), TOKEN_BUYBACKS);
  dailyHoldersRevenue.add(USDC_MINT, stakingFees.toString(), STAKING_BTC_BUYBACKS);

  const dailyRevenue = options.createBalances();
  dailyRevenue.add(USDC_MINT, protocolFees.toString(), PROTOCOL_FEES);
  dailyRevenue.add(USDC_MINT, buybacksFees.toString(), TOKEN_BUYBACKS);
  dailyRevenue.add(USDC_MINT, stakingFees.toString(), STAKING_BTC_BUYBACKS);

  return {
    dailyVolume,
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const RESULT_KEYS = [
  "dailyVolume",
  "dailyFees",
  "dailySupplySideRevenue",
  "dailyRevenue",
  "dailyProtocolRevenue",
  "dailyHoldersRevenue",
] as const;

type BalancesResult = ReturnType<FetchOptions["createBalances"]>;

const combineResults = (
  options: FetchOptions,
  results: FetchResult[]
): FetchResult => {
  const combined: Record<string, BalancesResult> = {};
  for (const key of RESULT_KEYS) {
    const balances = options.createBalances();
    for (const result of results) {
      const part = (result as Record<string, BalancesResult | undefined>)[key];
      if (part) balances.addBalances(part);
    }
    combined[key] = balances;
  }
  return combined;
};

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  if (options.endTimestamp <= CURRENT_FEE_MODEL_FROM)
    return legacyFetch(options, options.startTimestamp, options.endTimestamp);
  if (options.startTimestamp >= CURRENT_FEE_MODEL_FROM)
    return eventFetch(options, options.startTimestamp, options.endTimestamp);

  const legacy = await legacyFetch(
    options,
    options.startTimestamp,
    CURRENT_FEE_MODEL_FROM
  );
  const current = await eventFetch(
    options,
    CURRENT_FEE_MODEL_FROM,
    options.endTimestamp
  );
  return combineResults(options, [legacy, current]);
};

const breakdownMethodology = {
  Fees: {
    [SAT_STRIKE_FEES]: "Fees accumulated in the Sat Strike prize pool.",
    [EPOCH_VAULT_FEES]: "Fees accumulated in the Epoch prize pool.",
    [ONE_BTC_VAULT_FEES]: "Fees accumulated in the One BTC prize pool.",
    [PROTOCOL_FEES]: "Fees retained by the protocol.",
    [AFFILIATE_FEES]: "Affiliate share of the protocol fee, paid to referring affiliates.",
    [TOKEN_BUYBACKS]: "Fees reserved for token buybacks & burn.",
    [STAKING_BTC_BUYBACKS]:
      "Fees reserved for BTC buybacks distributed as staking rewards.",
    [ROUND_SATS_FEES]:
      "Losing tiles' round sats fee, used to buy BTC for the round's winners.",
  },
  SupplySideRevenue: {
    [SAT_STRIKE_FEES]:
      "Share of the value deployed by miners that goes to the Sat Strike prize pool, paid out to participating miners.",
    [EPOCH_VAULT_FEES]:
      "Share of the value deployed by miners that goes to the Epoch prize pool, paid out to participating miners.",
    [ONE_BTC_VAULT_FEES]:
      "Share of the value deployed by miners that goes to the One BTC prize pool, paid out to participating miners.",
    [AFFILIATE_FEES]:
      "Affiliate share of the protocol fee, paid to referring affiliates.",
    [ROUND_SATS_FEES]:
      "Share of the value deployed by miners that buys BTC for the round's winners, paid out to participating miners.",
  },
  Revenue: {
    [PROTOCOL_FEES]:
      "Share of the value deployed by miners that funds protocol operations and treasury.",
    [TOKEN_BUYBACKS]: "Fees reserved for token buybacks & burn.",
    [STAKING_BTC_BUYBACKS]:
      "Fees reserved for BTC buybacks distributed as staking rewards.",
  },
  ProtocolRevenue: {
    [PROTOCOL_FEES]:
      "Share of the value deployed by miners that funds protocol operations and treasury.",
  },
  HoldersRevenue: {
    [TOKEN_BUYBACKS]:
      "Share of fees reserved for token buybacks & burn.",
    [STAKING_BTC_BUYBACKS]:
      "Share of fees reserved for BTC buybacks paid out as staking rewards.",
  },
};

const methodology = {
  Volume: "Total value deployed by miners participating in the rounds.",
  Fees: "Fees paid by miners on deployed value. Since 2026-12-17, a 1% protocol fee is charged on every deploy plus losing-tile fees for the Sat Strike, Epoch, 1 BTC, RUSH buyback and burn, staking reward and round BTC reward pools; before that date, the V2 deploy fee distribution applies.",
  SupplySideRevenue:
    "Fees paid to miners: the Sat Strike, Epoch, 1 BTC and round BTC reward pools, plus the affiliate share of the protocol fee since 2026-12-17.",
  Revenue:
    "Fees kept by the protocol and its token holders: protocol fees, RUSH buybacks and burn, and staking rewards.",
  ProtocolRevenue: "Protocol fees retained by the protocol.",
  HoldersRevenue:
    "Fees reserved for RUSH token buybacks and burn and for staking rewards.",
};

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  pullHourly: true,
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.ALLIUM],
  start: "2026-08-02",
  methodology,
  breakdownMethodology,
  isExpensiveAdapter: true,
};

export default adapter;
