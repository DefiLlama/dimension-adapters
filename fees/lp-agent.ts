// LP Agent — fees & revenue adapter.
//
// LP Agent (https://lpagent.io) is an automated liquidity-management agent. Users
// keep custody of their own wallets; the agent opens, rebalances, compounds and
// closes concentrated-liquidity positions on their behalf — Meteora (DLMM and
// DAMM v2) on Solana, Uniswap V3 / V4 on Robinhood Chain and Elysium, and
// PancakeSwap V3 / Infinity on BNB Chain.
//
// LP Agent charges a single fee: an 8% commission on the LP fees a managed
// position claims. It is taken at claim time and on the fee portion of a
// decrease or close, never on position principal, and it settles as a transfer
// into one fee wallet per chain:
//
//   Solana:          6ibaAcfpedjQucEpia9YtvkD6C3pEEf6zEdTutQzPb7M
//                    https://solscan.io/account/6ibaAcfpedjQucEpia9YtvkD6C3pEEf6zEdTutQzPb7M
//   EVM chains:      0x56bf1CcC07988eB1fFB071C420c3a987252e501F (the same EOA on
//                    Robinhood Chain, BNB Chain and Elysium)
//                    https://robinhoodchain.blockscout.com/address/0x56bf1CcC07988eB1fFB071C420c3a987252e501F
//                    https://bscscan.com/address/0x56bf1CcC07988eB1fFB071C420c3a987252e501F
//
// Both are plain externally-owned accounts that exist only to receive this
// commission — they hold no user funds, run no treasury operations, and have
// never sent a transfer out.
//
// Those wallet receipts are the 8% performance fee (dailyRevenue =
// dailyProtocolRevenue). Gross claimed LP fees are back-calculated as
// commission / 0.08; the remaining 92% stays in the user's wallet
// (dailySupplySideRevenue). Underlying DEX swap fees are already tracked by
// Meteora / Uniswap, so this adapter is marked doublecounted.
//
// What is counted per EVM chain:
// - Robinhood Chain: native ETH only, through the Allium trace fallback (top-level
//   transfer or internal call alike). The handful of ERC20 transfers that wallet
//   has received there are operational top-ups and unsolicited airdrops rather
//   than fees, and counting them would overstate revenue.
// - BNB Chain: native BNB (Allium native transfers) plus USDT and USDC, the two
//   stables a position can be funded with, whose commission is paid in that stable.
// - Elysium: native HYPE plus USDC (stable-funded positions). Allium does not cover
//   Elysium, so HYPE is the fee wallet's balance growth over the window: the wallet
//   has never sent a transaction (nonce 0), so its balance only ever moves by what
//   it receives. USDC is read from Transfer logs.
// Only these named tokens are counted, so airdropped tokens never inflate revenue.
// -----------------------------------------------------------------------------------------------------
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { addTokensReceived, getETHReceived, getSolanaReceived } from "../helpers/token";
import * as sdk from "@defillama/sdk";

const SOLANA_FEE_WALLET = "6ibaAcfpedjQucEpia9YtvkD6C3pEEf6zEdTutQzPb7M";
// One fee wallet for every EVM chain.
const EVM_FEE_WALLET = "0x56bf1CcC07988eB1fFB071C420c3a987252e501F";

// Stables commission is paid in on stable-funded positions, per chain.
const STABLE_COMMISSION_TOKENS: Record<string, string[]> = {
  [CHAIN.BSC]: [
    "0x55d398326f99059ff775485246999027b3197955", // USDT
    "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", // USDC
  ],
  [CHAIN.ELYSIUM]: [
    "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65", // USDC
  ],
};

// Native received by a wallet that never sends: its balance growth over the window.
const addNativeBalanceGrowth = async (options: FetchOptions, balances: sdk.Balances, wallet: string) => {
  const [fromBlock, toBlock] = await Promise.all([options.getFromBlock(), options.getToBlock()]);
  const [from, to] = await Promise.all([
    sdk.api2.eth.getBalances({ targets: [wallet], chain: options.chain, block: fromBlock }),
    sdk.api2.eth.getBalances({ targets: [wallet], chain: options.chain, block: toBlock }),
  ]);
  const growth = BigInt(to.output[0].balance) - BigInt(from.output[0].balance);
  if (growth < 0n) throw new Error(`${options.chain}: fee wallet balance fell over the window, it is no longer receive-only`);
  balances.addGasToken(growth.toString());
};

// 8% of claimed LP fees, per https://docs.lpagent.io/fee
const PERFORMANCE_FEE_RATE = 0.08;

const fetch = async (options: FetchOptions) => {
  const commission = options.createBalances();

  if (options.chain === CHAIN.SOLANA) {
    await getSolanaReceived({ options, target: SOLANA_FEE_WALLET, balances: commission });
  } else if (options.chain === CHAIN.ELYSIUM) {
    await addNativeBalanceGrowth(options, commission, EVM_FEE_WALLET);
  } else {
    await getETHReceived({ options, target: EVM_FEE_WALLET, balances: commission });
  }

  const stables = STABLE_COMMISSION_TOKENS[options.chain];
  if (stables) {
    await addTokensReceived({ options, target: EVM_FEE_WALLET, tokens: stables, balances: commission, skipIndexer: options.chain === CHAIN.ELYSIUM });
  }

  const dailyRevenue = options.createBalances();
  dailyRevenue.addBalances(commission, METRIC.PERFORMANCE_FEES);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addBalances(commission.clone((1 - PERFORMANCE_FEE_RATE) / PERFORMANCE_FEE_RATE), METRIC.LP_FEES);

  const dailyFees = options.createBalances();
  dailyFees.addBalances(dailySupplySideRevenue);
  dailyFees.addBalances(dailyRevenue);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Total LP trading fees claimed by managed positions (Meteora DLMM and DAMM v2 on Solana, Uniswap V3 / V4 on Robinhood Chain and Elysium, PancakeSwap V3 / Infinity on BNB Chain). LP Agent's on-chain footprint is only the 8% commission, so gross claimed fees are back-calculated as commission / 0.08.",
  Revenue: "The 8% commission LP Agent takes on claimed LP fees — at claim time and on the fee portion of a decrease or close, never on position principal. Measured as native and stablecoin (USDT / USDC on BNB Chain, USDC on Elysium) transfers into the fee wallet. LP Agent retains all of it.",
  ProtocolRevenue: "The 8% commission retained by LP Agent. There is no token, no holder split, and no on-chain distribution of this inflow.",
  SupplySideRevenue: "The remaining 92% of claimed LP fees, which stay in the user's own wallet.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.LP_FEES]: "92% of claimed LP trading fees kept by the position owner after LP Agent's commission.",
    [METRIC.PERFORMANCE_FEES]: "LP Agent's 8% commission on claimed LP fees, received by the per-chain fee wallet.",
  },
  Revenue: {
    [METRIC.PERFORMANCE_FEES]: "The 8% commission retained by LP Agent. There is no token, no holder split, and no on-chain distribution of this inflow.",
  },
  ProtocolRevenue: {
    [METRIC.PERFORMANCE_FEES]: "The 8% commission retained by LP Agent. The fee wallets are receive-only EOAs; none of this inflow is distributed on chain.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "92% of claimed LP trading fees remaining in the user's wallet after the 8% commission.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  dependencies: [Dependencies.ALLIUM],
  fetch,
  adapter: {
    [CHAIN.SOLANA]: { start: "2025-06-01" },
    [CHAIN.ROBINHOOD]: { start: "2026-08-18" },
    [CHAIN.BSC]: { start: "2026-11-10" },
    [CHAIN.ELYSIUM]: { start: "2026-11-09" },
  },
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
  doublecounted: true, // underlying Meteora / Uniswap / PancakeSwap swap fees
};

export default adapter;
