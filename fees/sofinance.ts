import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getSolanaReceived } from "../helpers/token";

// SoFinance (https://sofinancelab.xyz, https://x.com/SoFinancelab) is a self-custodial interface for
// liquidity positions on tokenized stocks. Users keep their positions in the underlying DEX contracts
// (Raydium CLMM, Meteora DLMM, Orca Whirlpool and Byreal CLMM on Solana); SoFinance does not custody user funds.
//
// Platform fee: 10 bps (0.10%) of the swapped leg when a Solana LP deposit, compound or withdrawal swaps
// through SoFinance, and 0 on pool tokens deposited directly. The homepage spot Buy charges the same
// platform fee. Source: https://github.com/truenorth-lj/sofinance-public#protocol-swap-fee
// (SOFINANCE_FEE_WALLET / SOFINANCE_FEE_BPS, default 10 bps).
//
// Every platform fee is transferred to this Solana fee wallet, in the token the fee was taken in
// (USDC, USDT, SOL/wSOL and tokenized stocks). First fee received 2026-10-11 04:28 UTC:
// 75sybU1NpBtkqwpcZjD9jF1bCc4SuFAQYENQcH5eLSk4aPmW3vgGeA2DhmdeCs1NVqAvNAhwCokTRyEsdD9HDuQ
const SOLANA_FEE_WALLET = "CS5CWYhPUrovyRwk4wfyWHdtQHChKUFd65RAZAVkN1AK";

const PLATFORM_FEES = METRIC.TRADING_FEES;
const PLATFORM_FEES_TO_PROTOCOL = "Trading Fees To Protocol";

const fetch = async (options: FetchOptions) => {
  // Fees are often top-level SPL transfers signed by the user, so direct transfers are kept.
  // The fee wallet only signs its own outgoing sweeps, which are not receipts.
  const received = await getSolanaReceived({
    options,
    target: SOLANA_FEE_WALLET,
    blacklist_signers: [SOLANA_FEE_WALLET],
  });

  const dailyFees = options.createBalances();
  dailyFees.addBalances(received, PLATFORM_FEES);

  const dailyRevenue = options.createBalances();
  dailyRevenue.addBalances(received, PLATFORM_FEES_TO_PROTOCOL);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const methodology = {
  Fees: "Platform fees users pay SoFinance: 10 bps (0.10%) of the swapped leg of Solana LP deposits, compounds and withdrawals, plus the homepage spot Buy fee. Counted as the tokens received by the SoFinance fee wallet.",
  UserFees: "Platform fees paid by SoFinance users, received by the SoFinance fee wallet.",
  Revenue: "All platform fees received by the SoFinance fee wallet are kept by SoFinance.",
  ProtocolRevenue: "All platform fees received by the SoFinance fee wallet are kept by SoFinance.",
};

const breakdownMethodology = {
  Fees: {
    [PLATFORM_FEES]: "SoFinance platform fees (10 bps of the swapped leg) received by the fee wallet CS5CWYhPUrovyRwk4wfyWHdtQHChKUFd65RAZAVkN1AK.",
  },
  UserFees: {
    [PLATFORM_FEES]: "SoFinance platform fees paid by users and received by the fee wallet.",
  },
  Revenue: {
    [PLATFORM_FEES_TO_PROTOCOL]: "SoFinance platform fees kept by SoFinance. There is no token and no holder split.",
  },
  ProtocolRevenue: {
    [PLATFORM_FEES_TO_PROTOCOL]: "SoFinance platform fees kept by SoFinance. There is no token and no holder split.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-10-11", // first platform fee received by the fee wallet, 2026-10-11 04:28 UTC
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology,
};

export default adapter;
