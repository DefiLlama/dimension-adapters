import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";

// CASH ($1 stablecoin SPL), accepted by tiny.place x402 payments alongside USDC: https://solscan.io/token/CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH
const CASH = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH";

// x402 fee collector: handle fees and the 5% escrow cut, e.g. https://solscan.io/tx/6dEoDvGhnZJhBt8jXuC7w9uz5D4Zdv8F3QGwJp9LrtnGSzZaT7kMq8sVthn9em69QAHZsmQdaUgQCGPQqX3R6F6
const FEE_COLLECTOR = "tiny3UuVCZKwfY6CzeaLF7p3uW1uHdziaDvSTiXoFXN";

// treasury fed by FEE_COLLECTOR sweeps
const TREASURY_WALLET = "2mcvxY5LXKDUoUxArMMduGET1gevWEvr8c1NBoGxZENM";

const EXCLUDED_SENDERS = [
  FEE_COLLECTOR,
  TREASURY_WALLET,
  "61KcG5aGLqpnJz2fn4tujFKAdzqsdGR9XqiUeVoT3vPg", // deployer: setup and test transfers
  "EH6Xx1sgdo7p1WFPFMoRnXfUWe158tpSgvmPxTSuF7UX", // treasury funds sent back via KuCoin on 2026-06-22
];

const SUPPORTED_MINTS = [ADDRESSES.solana.USDC, CASH];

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
    Fees: "Handle registration fees and the 5% escrow fee paid by tiny.place users in USDC or CASH, excluding the team's own setup, test and recycled payments.",
    Revenue: "All handle registration fees and 5% escrow fees paid by users, kept by tiny.place.",
    ProtocolRevenue: "All handle registration fees and 5% escrow fees paid by users, retained by the tiny.place treasury.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.PLATFORM_REVENUE]: "Handle registration fees and 5% escrow fees paid by users in USDC or CASH.",
    },
    Revenue: {
      [LABELS.PLATFORM_REVENUE]: "Handle registration fees and 5% escrow fees, kept by tiny.place.",
    },
    ProtocolRevenue: {
      [LABELS.PLATFORM_REVENUE]: "Handle registration fees and 5% escrow fees, retained by the tiny.place treasury.",
    },
  },
};

export default adapter;
