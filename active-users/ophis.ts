import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { OPHIS_COVERAGE, fetchOphisChainDay, fetchOphisProtocolDay, OPHIS_START, getOphisChainConfig } from "../helpers/ophis";

const fetch = async (options: FetchOptions) => {
  if (options.chain === CHAIN.CHAIN_GLOBAL) {
    const totals = options.preFetchedResults ?? await fetchOphisProtocolDay(options);
    return {
      dailyActiveUsers: totals.users,
      dailyTransactionsCount: totals.transactions,
    };
  }

  const row = await fetchOphisChainDay(options);
  if (row === null) return {};
  return {
    dailyActiveUsers: row?.users ?? 0,
    dailyTransactionsCount: row?.transactions ?? 0,
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  // The runner prefetches the first selected chain before allowing partial failures.
  // Keep global first so a missing deduplicated total stops publication. Single-chain refills skip it.
  prefetch: async options => options.chain === CHAIN.CHAIN_GLOBAL ? fetchOphisProtocolDay(options) : {},
  adapter: {
    [CHAIN.CHAIN_GLOBAL]: { start: OPHIS_START },
    ...getOphisChainConfig(),
  },
  methodology: {
    ActiveUsers: "Unique Ophis-attributed user wallets with at least one successfully settled fill during the UTC day, deduplicated across configured reporting chains using EVM settlement attribution and the owners of finalized native Solana orders. " + OPHIS_COVERAGE,
    Transactions: "Distinct EVM settlement transaction hashes and finalized Solana settlement signatures containing successfully settled Ophis-attributed fills during the UTC day. " + OPHIS_COVERAGE,
  },
  breakdownMethodology: {
    ActiveUsers: {
      "Ophis traders": "Unique attributed user wallets across successfully settled Ophis fills.",
    },
    Transactions: {
      "Ophis settlements": "Distinct settlement transaction hashes; multiple fills in one transaction are counted once.",
    },
  },
};

export default adapter;
