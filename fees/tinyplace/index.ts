import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";

// CASH ($1 stablecoin SPL) mint supported by tiny.place x402 payments alongside USDC.
// Source: https://solscan.io/token/CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH
const CASH = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH";

// tiny.place does not publish its operational wallet addresses in its repository or docs;
// each wallet below is linked on-chain through deployer 61KcG5aG... (referenced in
// github.com/tinyhumansai/tiny.place tests and specs), which initialized 2mcvxY5L, tiny3UuV,
// and escrow wallet tinyd6Ht on 2026-06-19.
//
// Fee-collection wallet where users pay x402 handle fees and escrow wallet tinyd6Ht forwards
// its 5% platform fee on deposit (and the sole fee sender into sweep wallet 2mcvxY5L).
// Source: https://solscan.io/account/tiny3UuVCZKwfY6CzeaLF7p3uW1uHdziaDvSTiXoFXN
const FEE_COLLECTOR = "tiny3UuVCZKwfY6CzeaLF7p3uW1uHdziaDvSTiXoFXN";

// Downstream sweep wallet originally tracked by this adapter (receives sweeps from tiny3UuV).
const TREASURY_WALLET = "2mcvxY5LXKDUoUxArMMduGET1gevWEvr8c1NBoGxZENM";

// Non-fee senders excluded from fee-collector inflows:
// - 61KcG5aG...: deployer wallet that initialized tiny3UuV on 2026-06-19 and sent 7.01 USDC of setup/test transfers
// - EH6Xx1sg...: single-purpose wallet funded with 3,000 USDC from KuCoin hot wallet BmFdpraQ (tx 4sWqPe9V...)
//                8m50s after 2mcvxY5L deposited 3,582.0001 USDC to KuCoin (tx gG5KnQt2... -> 5LLUuZdW...) on 2026-06-22,
//                and immediately emptied back into tiny3UuV (2,000 + 1,000 USDC in HQWFk6d1..., GubK615i...)
const EXCLUDED_SENDERS = [
  FEE_COLLECTOR,
  TREASURY_WALLET,
  "61KcG5aGLqpnJz2fn4tujFKAdzqsdGR9XqiUeVoT3vPg",
  "EH6Xx1sgdo7p1WFPFMoRnXfUWe158tpSgvmPxTSuF7UX",
];

// tiny.place x402 settlement supports SPL USDC and CASH only (native SOL/wSOL inflows to tiny3UuV
// are same-second gas loans and USDC->SOL swap proceeds of already-collected fees).
const SUPPORTED_MINTS = [
  ADDRESSES.solana.USDC,
  CASH,
];

const LABELS = {
  PLATFORM_REVENUE: "Platform revenue wallet inflows",
};

const supportedMintsSql = SUPPORTED_MINTS.map((mint) => `'${mint}'`).join(", ");
const excludedSendersSql = EXCLUDED_SENDERS.map((wallet) => `'${wallet}'`).join(", ");

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);
  const dailyFees = options.createBalances();

  const query = `
    SELECT
      token_mint_address AS token,
      SUM(amount) AS amount
    FROM tokens_solana.transfers
    WHERE action = 'transfer'
      AND to_owner = '${FEE_COLLECTOR}'
      AND token_mint_address IN (${supportedMintsSql})
      AND (from_owner IS NULL OR from_owner NOT IN (${excludedSendersSql}))
      AND TIME_RANGE
    GROUP BY 1
  `;

  const rows = await queryDuneSql(options, query);

  rows.forEach((row: { token: string; amount: number | string }) => {
    dailyFees.add(row.token, row.amount, LABELS.PLATFORM_REVENUE);
  });

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
    // All inflows are retained by the protocol; no supply-side split.
    dailySupplySideRevenue: options.createBalances(),
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-06-19",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Fees: "USDC and CASH inflows to the tiny.place x402 fee-collection wallet on Solana (handle registration fees and 5% escrow fees), excluding deployer setup/test transfers and recycled protocol funds.",
    Revenue: "USDC and CASH inflows to the tiny.place x402 fee-collection wallet on Solana (handle registration fees and 5% escrow fees), excluding deployer setup/test transfers and recycled protocol funds.",
    ProtocolRevenue: "All USDC and CASH fees collected by the tiny.place x402 fee-collection wallet on Solana, excluding deployer setup/test transfers and recycled protocol funds, are retained as protocol revenue.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.PLATFORM_REVENUE]: "USDC and CASH inflows to the tiny.place x402 fee-collection wallet on Solana (handle registration fees and 5% escrow fees), excluding deployer setup/test transfers and recycled protocol funds.",
    },
    Revenue: {
      [LABELS.PLATFORM_REVENUE]: "USDC and CASH inflows to the tiny.place x402 fee-collection wallet on Solana (handle registration fees and 5% escrow fees), excluding deployer setup/test transfers and recycled protocol funds.",
    },
    ProtocolRevenue: {
      [LABELS.PLATFORM_REVENUE]: "USDC and CASH inflows to the tiny.place x402 fee-collection wallet on Solana (handle registration fees and 5% escrow fees), excluding deployer setup/test transfers and recycled protocol funds.",
    },
  },
};

export default adapter;
