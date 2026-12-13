import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { getRelayRequestsPayingAppFee, RELAY_CHAINS } from "../../helpers/relay";
import { getSolanaReceived } from "../../helpers/token";
import { METRIC } from "../../helpers/metrics";

/**
 * Candles, a mobile trading app (https://www.buycandles.xyz). User balances are USDC on Solana.
 *
 * Fees:
 *  - Native Solana swaps and withdrawals pay the platform fee inside the trade's own transaction, from the
 *    user's wallet: USDC (SOL on a SOL-funded buy) to the treasury, and, on swaps, the referral share plus a
 *    gas cut to the sponsor (the wallet that pays every swap's network fees and referral rewards).
 *  - Cross-chain trades go through Relay with Candles' app fee, which Relay credits to Candles' app balance
 *    off-chain, so they are read from Relay's API by fee recipient and booked on the chain the token was
 *    bought or sold on.
 *
 * Referrers earn up to 35% / 15% / 5% of the fees of the users they referred (three levels), paid later by
 * the sponsor as USDC transfers, one transaction per referrer. They are counted when paid.
 *
 *   dailyFees: treasury fees + the sponsor's share of swap fees + Relay app fees
 *   dailySupplySideRevenue: referral rewards paid out
 *   dailyRevenue: fees minus referral rewards paid out
 */

// Candles treasury: receives the platform fee leg of every swap and withdrawal, e.g. 0.987032 USDC in
// https://solscan.io/tx/65Z19s9BhX9LFkosrAWX3QReEqwLfNGNCAzCQ4CcFafbPGniuXqdb2u2pNsb4VCFfUWkijHaMYRPr9T87dp22h8w
const TREASURY = "Apj7PD2cTTiUEgfD4kwL85x2B3eW8ABsyQHW8qy7WF2Y";
// Candles sponsor: the fee payer of every Candles swap. It receives the referral share plus a gas cut of each
// swap fee in the same transaction as the treasury (0.132968 USDC in the tx above), and pays referral rewards
// as transactions it alone signs (ATA create + one USDC transfer + tip), e.g. 1.967 USDC in
// https://solscan.io/tx/ko3E13fm5mLCEUExDWuUAu2wTFs1S4PzzirKApiJk76MYWS3972inMxwMtj4bcpb51fuqUv6yShqJkPBySkyoVg
const SPONSOR = "2yqDqpGDRvY3EFNttdDKWYqYwqWmA8Bwf4Dgb4GvV5W3";
// the recipient Candles names for its Relay app fee
const RELAY_FEE_RECIPIENT = "0xc22a921089a7597e9aE496161a1EEbC7e15E9132";
const SOLANA_RELAY_ID = 792703809;
const USDC = ADDRESSES.solana.USDC;

const SWAP_FEES = METRIC.TRADING_FEES;
const CROSS_CHAIN_FEES = "Cross-Chain Trading Fees";
const REFERRAL_REWARDS = "Trading Fees To Referrers";

const chains = [CHAIN.SOLANA, CHAIN.BASE, CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.ROBINHOOD, CHAIN.ELYSIUM];

// Every cross-chain trade is USDC on Solana to or from a token on another chain; its fee is booked on that
// other chain. A chain this adapter doesn't list yet is booked on Solana, where the user's USDC is.
const prefetch = async (options: FetchOptions) => {
  const byChain: Record<string, number> = {};
  for (const r of await getRelayRequestsPayingAppFee(options, RELAY_FEE_RECIPIENT)) {
    const other = r.fromChainId === SOLANA_RELAY_ID ? r.toChainId : r.fromChainId;
    const mapped = RELAY_CHAINS[other as number];
    const chain = mapped && chains.includes(mapped) ? mapped : CHAIN.SOLANA;
    byChain[chain] = (byChain[chain] ?? 0) + r.feeUsd;
  }
  return byChain;
};

const inWindow = (options: FetchOptions, alias: string) =>
  `${alias}.block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND ${alias}.block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`;

// The sponsor's share of a swap fee arrives in the same transaction as the treasury's share, so only USDC
// the sponsor receives in a transaction that also pays the treasury is counted (top-ups and other funding
// of the sponsor are not fees).
const sponsorFeeShare = (options: FetchOptions) => `
  SELECT SUM(t.raw_amount) AS amount
  FROM solana.assets.transfers t
  WHERE t.to_address = '${SPONSOR}' AND t.mint = '${USDC}' AND ${inWindow(options, "t")}
    AND EXISTS (
      SELECT 1 FROM solana.assets.transfers f
      WHERE f.txn_id = t.txn_id AND f.to_address = '${TREASURY}' AND ${inWindow(options, "f")}
    )
`;

// A referral payout is a transaction in which the sponsor sends USDC and receives nothing (its own swaps,
// e.g. turning spare USDC into SOL for gas, receive the bought token back and are excluded).
const referralPayouts = (options: FetchOptions) => `
  SELECT SUM(t.raw_amount) AS amount
  FROM solana.assets.transfers t
  WHERE t.from_address = '${SPONSOR}' AND t.mint = '${USDC}' AND t.to_address <> '${TREASURY}' AND ${inWindow(options, "t")}
    AND NOT EXISTS (
      SELECT 1 FROM solana.assets.transfers r
      WHERE r.txn_id = t.txn_id AND r.to_address = '${SPONSOR}' AND ${inWindow(options, "r")}
    )
`;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  if (options.chain === CHAIN.SOLANA) {
    const treasury = await getSolanaReceived({ options, target: TREASURY, mints: [USDC, ADDRESSES.solana.SOL] });
    dailyFees.addBalances(treasury, SWAP_FEES);

    const [share] = await queryAllium(sponsorFeeShare(options));
    if (share?.amount) dailyFees.add(USDC, share.amount, SWAP_FEES);

    const [paid] = await queryAllium(referralPayouts(options));
    if (paid?.amount) dailySupplySideRevenue.add(USDC, paid.amount, REFERRAL_REWARDS);
  }

  const relayFees = options.preFetchedResults[options.chain];
  if (relayFees) dailyFees.addUSDValue(relayFees, CROSS_CHAIN_FEES);

  // rewards are paid on swap and cross-chain fees alike, in one payout per referrer, so they are netted
  // from the Solana swap fees row, where they are paid
  const dailyRevenue = dailyFees.clone();
  dailyRevenue.subtract(dailySupplySideRevenue, SWAP_FEES);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  prefetch,
  chains,
  start: "2026-10-20",
  dependencies: [Dependencies.ALLIUM],
  allowNegativeValue: true, // a referral payout can exceed the swap fees of a quiet hour
  methodology: {
    Fees: "Platform fees paid by Candles users on Solana swaps and withdrawals (USDC, or SOL on SOL-funded buys, sent to the treasury and, on swaps, partly to the sponsor wallet) and on cross-chain trades via Relay (Candles' Relay app fee), booked on the chain the token was bought or sold on.",
    UserFees: "All platform fees are paid by the trader.",
    SupplySideRevenue: "Referral rewards: referrers earn up to 35% / 15% / 5% of the fees of the users they referred (three levels), counted when the sponsor pays them out in USDC.",
    Revenue: "Platform fees minus referral rewards paid out.",
    ProtocolRevenue: "Platform fees minus referral rewards paid out, kept by Candles.",
  },
  breakdownMethodology: {
    Fees: {
      [SWAP_FEES]: "USDC and SOL platform fees on Solana swaps and withdrawals received by the Candles treasury, plus the USDC share of swap fees the sponsor receives in the same transactions.",
      [CROSS_CHAIN_FEES]: "Candles' app fee on cross-chain trades via Relay, booked on the chain the token was bought or sold on (Solana for a chain not listed here).",
    },
    UserFees: {
      [SWAP_FEES]: "Solana swap and withdrawal fees paid by the trader.",
      [CROSS_CHAIN_FEES]: "Relay app fees paid by the trader.",
    },
    SupplySideRevenue: {
      [REFERRAL_REWARDS]: "USDC sent by the sponsor to referrers in payout transactions (the sponsor receives nothing in them).",
    },
    Revenue: {
      [SWAP_FEES]: "Solana swap and withdrawal fees minus all referral rewards paid out in the same period (rewards on cross-chain fees are paid from Solana too); can be negative in a quiet period.",
      [CROSS_CHAIN_FEES]: "Relay app fees kept by Candles.",
    },
    ProtocolRevenue: {
      [SWAP_FEES]: "Solana swap and withdrawal fees minus referral rewards paid out, kept by Candles.",
      [CROSS_CHAIN_FEES]: "Relay app fees kept by Candles.",
    },
  },
};

export default adapter;
