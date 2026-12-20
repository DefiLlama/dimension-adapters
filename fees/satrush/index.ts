import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { assertComplete, u64 } from "../../helpers/alliumSolanaEvents";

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

// blockTime of program upgrade slot 482659717, after which every fee leg is emitted in the roundRevealed event
const EVENT_FEES_FROM = 1797522124;

// Anchor emit_cpi tag, event discriminators and byte offsets of the u64 USD amounts (6 decimals),
// from https://github.com/Sat-Rush/satrush-sdk/blob/main/idl/satrush.json
const EVENT_CPI_TAG = "e445a52e51cb9a1d";
const PUBLIC_DEPLOY_CREATED = { discriminator: "a315fedb4bc6b96e", bytes: 75 };
const ROUND_REVEALED = { discriminator: "63d5760537d33947", bytes: 198 };
const DEPLOYED_USD_OFFSET = 52;
const FEE_LEG_OFFSETS = {
  epoch: 86,
  one_btc: 94,
  protocol: 102,
  affiliates: 110,
  buybacks: 118,
  strike: 174,
  staking: 182,
  sats: 190,
};

const SAT_STRIKE_FEES = "Mining fees to Sat Strike";
const EPOCH_VAULT_FEES = "Mining fees to Epoch Vault";
const ONE_BTC_VAULT_FEES = "Mining fees to 1 BTC Vault";
const PROTOCOL_FEES = "Mining fees to Protocol";
const TOKEN_BUYBACKS = "Mining fees to Token buybacks & burn";
const STAKING_BTC_BUYBACKS = "Mining fees to Staking BTC buybacks & rewards";
const AFFILIATE_FEES = "Mining fees to Affiliates";
const ROUND_SATS_FEES = "Mining fees to Round BTC rewards";

type Balances = ReturnType<FetchOptions["createBalances"]>;
type Results = {
  dailyVolume: Balances;
  dailyFees: Balances;
  dailySupplySideRevenue: Balances;
  dailyRevenue: Balances;
  dailyProtocolRevenue: Balances;
  dailyHoldersRevenue: Balances;
};

const addTransferFees = async (results: Results, from: number, to: number) => {
  const vaultPdaList = [BOARD_PDA, EPOCH_VAULT_PDA, ONE_BTC_VAULT_PDA, TREASURY_PDA]
    .map((a) => `'${a}'`)
    .join(", ");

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
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${from})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${to})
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

  results.dailyVolume.add(USDC_MINT, boardInflow);

  results.dailyFees.add(USDC_MINT, strikeFees, SAT_STRIKE_FEES);
  results.dailyFees.add(USDC_MINT, epochFees, EPOCH_VAULT_FEES);
  results.dailyFees.add(USDC_MINT, oneBtcFees, ONE_BTC_VAULT_FEES);
  results.dailyFees.add(USDC_MINT, protocolFees, PROTOCOL_FEES);
  results.dailyFees.add(USDC_MINT, tokenBuybacks, TOKEN_BUYBACKS);
  results.dailyFees.add(USDC_MINT, stakingBtcBuybacks, STAKING_BTC_BUYBACKS);

  results.dailySupplySideRevenue.add(USDC_MINT, strikeFees, SAT_STRIKE_FEES);
  results.dailySupplySideRevenue.add(USDC_MINT, epochFees, EPOCH_VAULT_FEES);
  results.dailySupplySideRevenue.add(USDC_MINT, oneBtcFees, ONE_BTC_VAULT_FEES);

  results.dailyProtocolRevenue.add(USDC_MINT, protocolFees, PROTOCOL_FEES);

  results.dailyHoldersRevenue.add(USDC_MINT, tokenBuybacks, TOKEN_BUYBACKS);
  results.dailyHoldersRevenue.add(USDC_MINT, stakingBtcBuybacks, STAKING_BTC_BUYBACKS);

  results.dailyRevenue.add(USDC_MINT, protocolFees, PROTOCOL_FEES);
  results.dailyRevenue.add(USDC_MINT, tokenBuybacks, TOKEN_BUYBACKS);
  results.dailyRevenue.add(USDC_MINT, stakingBtcBuybacks, STAKING_BTC_BUYBACKS);
};

const addEventFees = async (results: Results, options: FetchOptions, from: number) => {
  const sumOf = (event: { discriminator: string }, offset: number) =>
    `COALESCE(SUM(IFF(discriminator = '${event.discriminator}', ${u64("data_hex", offset)}, 0)), 0)`;

  const [row] = await queryAllium(`
    SELECT
      ${sumOf(PUBLIC_DEPLOY_CREATED, DEPLOYED_USD_OFFSET)} AS deployed,
      ${Object.entries(FEE_LEG_OFFSETS).map(([leg, offset]) => `${sumOf(ROUND_REVEALED, offset)} AS ${leg}`).join(",\n      ")},
      EXISTS (
        SELECT 1 FROM solana.assets.transfers
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})
      ) AS indexed
    FROM (
      SELECT SUBSTR(data_hex, 17, 16) AS discriminator, data_hex
      FROM solana.raw.inner_instructions
      WHERE program_id = '${SATRUSH_PROGRAM}'
        AND parent_tx_success
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${from})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
        AND data_hex_first16 = '${EVENT_CPI_TAG}'
    )
    WHERE (discriminator = '${PUBLIC_DEPLOY_CREATED.discriminator}' AND LENGTH(data_hex) = ${2 * PUBLIC_DEPLOY_CREATED.bytes})
      OR (discriminator = '${ROUND_REVEALED.discriminator}' AND LENGTH(data_hex) = ${2 * ROUND_REVEALED.bytes})
  `);
  assertComplete(row, "satrush", options);

  results.dailyVolume.add(USDC_MINT, row.deployed);

  results.dailyFees.add(USDC_MINT, row.strike, SAT_STRIKE_FEES);
  results.dailyFees.add(USDC_MINT, row.epoch, EPOCH_VAULT_FEES);
  results.dailyFees.add(USDC_MINT, row.one_btc, ONE_BTC_VAULT_FEES);
  results.dailyFees.add(USDC_MINT, row.protocol, PROTOCOL_FEES);
  results.dailyFees.add(USDC_MINT, row.affiliates, AFFILIATE_FEES);
  results.dailyFees.add(USDC_MINT, row.buybacks, TOKEN_BUYBACKS);
  results.dailyFees.add(USDC_MINT, row.staking, STAKING_BTC_BUYBACKS);
  results.dailyFees.add(USDC_MINT, row.sats, ROUND_SATS_FEES);

  results.dailySupplySideRevenue.add(USDC_MINT, row.strike, SAT_STRIKE_FEES);
  results.dailySupplySideRevenue.add(USDC_MINT, row.epoch, EPOCH_VAULT_FEES);
  results.dailySupplySideRevenue.add(USDC_MINT, row.one_btc, ONE_BTC_VAULT_FEES);
  results.dailySupplySideRevenue.add(USDC_MINT, row.affiliates, AFFILIATE_FEES);
  results.dailySupplySideRevenue.add(USDC_MINT, row.sats, ROUND_SATS_FEES);

  results.dailyProtocolRevenue.add(USDC_MINT, row.protocol, PROTOCOL_FEES);

  results.dailyHoldersRevenue.add(USDC_MINT, row.buybacks, TOKEN_BUYBACKS);
  results.dailyHoldersRevenue.add(USDC_MINT, row.staking, STAKING_BTC_BUYBACKS);

  results.dailyRevenue.add(USDC_MINT, row.protocol, PROTOCOL_FEES);
  results.dailyRevenue.add(USDC_MINT, row.buybacks, TOKEN_BUYBACKS);
  results.dailyRevenue.add(USDC_MINT, row.staking, STAKING_BTC_BUYBACKS);
};

const fetch = async (options: FetchOptions) => {
  const results: Results = {
    dailyVolume: options.createBalances(),
    dailyFees: options.createBalances(),
    dailySupplySideRevenue: options.createBalances(),
    dailyRevenue: options.createBalances(),
    dailyProtocolRevenue: options.createBalances(),
    dailyHoldersRevenue: options.createBalances(),
  };
  if (options.startTimestamp < EVENT_FEES_FROM)
    await addTransferFees(results, options.startTimestamp, Math.min(options.endTimestamp, EVENT_FEES_FROM));
  if (options.endTimestamp > EVENT_FEES_FROM)
    await addEventFees(results, options, Math.max(options.startTimestamp, EVENT_FEES_FROM));
  return results;
};

const breakdownMethodology = {
  Fees: {
    [SAT_STRIKE_FEES]: "0.5% of the USDC deployed on losing tiles, funding the Sat Strike jackpot.",
    [EPOCH_VAULT_FEES]: "Share of losing tiles' USDC funding the Epoch Vault prize pool, currently 0%.",
    [ONE_BTC_VAULT_FEES]: "1% of the USDC deployed on losing tiles, funding the 1 BTC Vault prize draw.",
    [PROTOCOL_FEES]: "1% protocol fee on every deploy, net of the affiliate share.",
    [AFFILIATE_FEES]: "Affiliate share of the 1% protocol fee on deploys made by referred miners.",
    [TOKEN_BUYBACKS]: "8% of the USDC deployed on losing tiles, reserved for RUSH buybacks and burns.",
    [STAKING_BTC_BUYBACKS]: "0.5% of the USDC deployed on losing tiles, reserved for BTC staking rewards.",
    [ROUND_SATS_FEES]: "1% of the USDC deployed on losing tiles, swapped to BTC for each round's winners.",
  },
  SupplySideRevenue: {
    [SAT_STRIKE_FEES]: "Losing tiles' Sat Strike fee, paid out as the BTC and RUSH jackpot to the winners of the round it triggers in.",
    [EPOCH_VAULT_FEES]: "Losing tiles' Epoch Vault fee, paid out to the miners drawn in each epoch.",
    [ONE_BTC_VAULT_FEES]: "Losing tiles' 1 BTC Vault fee, swapped to BTC and paid out to the miner drawn for the 1 BTC prize.",
    [AFFILIATE_FEES]: "Affiliate share of the protocol fee, paid to the referrers of the miners who deployed.",
    [ROUND_SATS_FEES]: "Losing tiles' round BTC fee, swapped to BTC and paid to the miners on each round's winning tile.",
  },
  Revenue: {
    [PROTOCOL_FEES]: "1% protocol fee on every deploy, net of the affiliate share, kept by the Sat Rush treasury.",
    [TOKEN_BUYBACKS]: "8% losing-tile fee, spent by the Sat Rush treasury buying back and burning RUSH.",
    [STAKING_BTC_BUYBACKS]: "0.5% losing-tile fee, swapped by the Sat Rush treasury to BTC staking rewards.",
  },
  ProtocolRevenue: {
    [PROTOCOL_FEES]: "1% protocol fee on every deploy, net of the affiliate share, collected in the Sat Rush treasury.",
  },
  HoldersRevenue: {
    [TOKEN_BUYBACKS]: "8% losing-tile fee used to buy back and burn RUSH.",
    [STAKING_BTC_BUYBACKS]: "0.5% losing-tile fee swapped to BTC and paid to Sat Rush stakers.",
  },
};

const methodology = {
  Volume: "Gross USDC deployed by miners on the board tiles each round.",
  Fees: "Paid by miners: a 1% protocol fee on every deploy, plus 11% of the USDC on losing tiles at the end of each round (8% RUSH buybacks and burns, 1% round BTC rewards, 1% 1 BTC Vault, 0.5% Sat Strike, 0.5% staking rewards, 0% Epoch Vault). The rest of the losing tiles' USDC is refunded and winning-tile stakes are returned, so neither counts; RUSH emissions are counted as incentives, not fees.",
  SupplySideRevenue: "Fees paid back to miners as BTC prizes (round BTC rewards, Sat Strike jackpot, 1 BTC Vault and Epoch Vault draws), plus the affiliate share of the protocol fee paid to referrers.",
  Revenue: "The protocol fee net of the affiliate share, plus the 8% RUSH buyback and burn fee and the 0.5% staking reward fee.",
  ProtocolRevenue: "The 1% protocol fee on deploys, net of the affiliate share, collected in the Sat Rush treasury.",
  HoldersRevenue: "The 8% losing-tile fee spent on RUSH buybacks and burns, plus the 0.5% losing-tile fee paid to Sat Rush stakers in BTC.",
};

const adapter: SimpleAdapter = {
  // v1: the Allium readiness check would fail most hourly runs
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.ALLIUM],
  start: "2026-08-02",
  methodology,
  breakdownMethodology,
  isExpensiveAdapter: true,
};

export default adapter;
