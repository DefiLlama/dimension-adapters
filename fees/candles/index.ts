import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getRelayRequestsPayingAppFee } from "../../helpers/relay";
import { getSolanaReceived } from "../../helpers/token";
import { METRIC } from "../../helpers/metrics";

// Candles, a mobile trading app (https://www.buycandles.xyz). User balances are USDC on Solana.
// Native Solana swaps and withdrawals pay the platform fee in the same transaction as a USDC transfer
// (SOL on a SOL-funded buy) to the treasury. Cross-chain trades go through Relay with Candles' app fee,
// which Relay credits to Candles' app balance off-chain, so those are read from Relay's API by fee recipient.
const TREASURY = "Apj7PD2cTTiUEgfD4kwL85x2B3eW8ABsyQHW8qy7WF2Y";
// the recipient Candles names for its Relay app fee
const RELAY_FEE_RECIPIENT = "0xc22a921089a7597e9aE496161a1EEbC7e15E9132";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  const received = await getSolanaReceived({
    options,
    target: TREASURY,
    mints: [ADDRESSES.solana.USDC, ADDRESSES.solana.SOL],
  });
  dailyFees.addBalances(received, METRIC.TRADING_FEES);

  // cross-chain trades start from the user's USDC on Solana, so their fees are booked on Solana
  for (const r of await getRelayRequestsPayingAppFee(options, RELAY_FEE_RECIPIENT))
    dailyFees.addUSDValue(r.feeUsd, "Cross-Chain Trading Fees");

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-10-20",
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: "Platform fees paid by Candles users on Solana swaps and withdrawals (USDC, or SOL on SOL-funded buys, sent to the treasury) and on cross-chain trades via Relay (Candles' Relay app fee).",
    Revenue: "All platform fees are kept by Candles.",
    ProtocolRevenue: "All platform fees are kept by Candles.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "USDC and SOL platform fees on Solana swaps and withdrawals, received by the Candles treasury.",
      "Cross-Chain Trading Fees": "Candles' app fee on cross-chain trades via Relay.",
    },
    Revenue: {
      [METRIC.TRADING_FEES]: "Solana swap and withdrawal fees kept by Candles.",
      "Cross-Chain Trading Fees": "Relay app fees kept by Candles.",
    },
    ProtocolRevenue: {
      [METRIC.TRADING_FEES]: "Solana swap and withdrawal fees kept by Candles.",
      "Cross-Chain Trading Fees": "Relay app fees kept by Candles.",
    },
  },
};

export default adapter;
