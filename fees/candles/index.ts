import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getRelayRequestsPayingAppFee, RELAY_CHAINS } from "../../helpers/relay";
import { getSolanaReceived } from "../../helpers/token";
import { METRIC } from "../../helpers/metrics";

// Candles, a mobile trading app (https://www.buycandles.xyz). User balances are USDC on Solana.
// Native Solana swaps and withdrawals pay the platform fee in the same transaction as a USDC transfer
// (SOL on a SOL-funded buy) to the treasury. Cross-chain trades go through Relay with Candles' app fee,
// which Relay credits to Candles' app balance off-chain, so those are read from Relay's API by fee recipient.
const TREASURY = "Apj7PD2cTTiUEgfD4kwL85x2B3eW8ABsyQHW8qy7WF2Y";
// the recipient Candles names for its Relay app fee
const RELAY_FEE_RECIPIENT = "0xc22a921089a7597e9aE496161a1EEbC7e15E9132";
const SOLANA_RELAY_ID = 792703809;

const CROSS_CHAIN_FEES = "Cross-Chain Trading Fees";

const chains = [CHAIN.SOLANA, CHAIN.BASE, CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.ROBINHOOD, CHAIN.ELYSIUM];

// every cross-chain trade is USDC on Solana to or from a token on another chain; its fee is booked on that other chain
const prefetch = async (options: FetchOptions) => {
  const byChain: Record<string, number> = {};
  for (const r of await getRelayRequestsPayingAppFee(options, RELAY_FEE_RECIPIENT)) {
    const other = r.fromChainId === SOLANA_RELAY_ID ? r.toChainId : r.fromChainId;
    const chain = RELAY_CHAINS[other as number] ?? CHAIN.SOLANA;
    if (!chains.includes(chain)) throw new Error(`candles: Relay fee on unlisted chain ${other}`);
    byChain[chain] = (byChain[chain] ?? 0) + r.feeUsd;
  }
  return byChain;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  if (options.chain === CHAIN.SOLANA) {
    const received = await getSolanaReceived({
      options,
      target: TREASURY,
      mints: [ADDRESSES.solana.USDC, ADDRESSES.solana.SOL],
    });
    dailyFees.addBalances(received, METRIC.TRADING_FEES);
  }

  const relayFees = options.preFetchedResults[options.chain];
  if (relayFees) dailyFees.addUSDValue(relayFees, CROSS_CHAIN_FEES);

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  prefetch,
  chains,
  start: "2026-10-20",
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: "Platform fees paid by Candles users on Solana swaps and withdrawals (USDC, or SOL on SOL-funded buys, sent to the treasury) and on cross-chain trades via Relay (Candles' Relay app fee), booked on the chain the token was bought or sold on.",
    Revenue: "All platform fees are kept by Candles.",
    ProtocolRevenue: "All platform fees are kept by Candles.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "USDC and SOL platform fees on Solana swaps and withdrawals, received by the Candles treasury.",
      [CROSS_CHAIN_FEES]: "Candles' app fee on cross-chain trades via Relay.",
    },
    Revenue: {
      [METRIC.TRADING_FEES]: "Solana swap and withdrawal fees kept by Candles.",
      [CROSS_CHAIN_FEES]: "Relay app fees kept by Candles.",
    },
    ProtocolRevenue: {
      [METRIC.TRADING_FEES]: "Solana swap and withdrawal fees kept by Candles.",
      [CROSS_CHAIN_FEES]: "Relay app fees kept by Candles.",
    },
  },
};

export default adapter;
