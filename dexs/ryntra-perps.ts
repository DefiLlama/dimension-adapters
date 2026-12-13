import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { assertDuneSolanaIndexed } from "../helpers/duneSolanaDex";

// Builder addresses: Ryntra's attribution registry https://ryntra.io/api/stats/registry
const FLIGHT = "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W";
const PHOENIX = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
// Flight ProxyInstruction discriminant (Phoenix Rise SDK, ts/src/flight/core/discriminants.ts)
const PROXY = "0x189a38686a082307";
const BUILDER = "AAsopcXAB2WzeaTtCfuPS7nanGod8EefReaeVQCSopyN";
const BUILDER_TRADER_ACCOUNT = "4e2gmdF9VF4dLJB6DiLKmEfnYSJJMiDY8vUriroj6nqB";
// Taker notional and builder fee in USDC base units, e.g. tx 2TdKzFQqZr8dvogJgJJ1zJxcfUusRayJN5ZhvfDzdmdZFzFGH9uV8A4DHiJsepMd6o37FGQwZ8toECFwPMYKPmqB
const FLIGHT_FEE_LOG = "^Program log: Found trade amount ([0-9]+), collected fee: ([0-9]+)$";

const query = ({ startTimestamp, endTimestamp }: FetchOptions) => `
    SELECT
      CAST(COALESCE(SUM(CAST(regexp_extract(l.msg, '${FLIGHT_FEE_LOG}', 1) AS DECIMAL(38, 0))), 0) AS VARCHAR) AS volume,
      CAST(COALESCE(SUM(CAST(regexp_extract(l.msg, '${FLIGHT_FEE_LOG}', 2) AS DECIMAL(38, 0))), 0) AS VARCHAR) AS fee
    FROM solana.instruction_calls i
    CROSS JOIN UNNEST(i.log_messages) AS l(msg)
    WHERE i.block_date >= CAST(from_unixtime(${startTimestamp}) AS DATE) AND i.block_date <= CAST(from_unixtime(${endTimestamp}) AS DATE)
      AND TIME_RANGE
      AND i.executing_account_prefix = '${FLIGHT.slice(0, 2)}'
      AND i.executing_account = '${FLIGHT}'
      AND i.tx_success = true
      AND bytearray_substring(i.data, 1, 8) = ${PROXY}
      AND element_at(i.account_arguments, 2) = '${PHOENIX}'
      AND element_at(i.account_arguments, 3) = '${BUILDER}'
      AND element_at(i.account_arguments, 4) = '${BUILDER_TRADER_ACCOUNT}'
      AND regexp_like(l.msg, '${FLIGHT_FEE_LOG}')
  `;

const LABELS = {
  BUILDER_FEES: "Phoenix Builder Fees",
  BUILDER_FEES_TO_RYNTRA: "Phoenix Builder Fees To Ryntra",
};

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);
  const [{ volume, fee }] = await queryDuneSql(options, query(options));

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyVolume.add(ADDRESSES.solana.USDC, volume);
  dailyFees.add(ADDRESSES.solana.USDC, fee, LABELS.BUILDER_FEES);
  dailyRevenue.add(ADDRESSES.solana.USDC, fee, LABELS.BUILDER_FEES_TO_RYNTRA);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const methodology = {
  Volume: "Taker volume of Phoenix perpetuals orders placed through Ryntra. Double counted: Phoenix already lists this volume.",
  Fees: "Builder fees traders pay Ryntra on Phoenix perpetuals orders placed through it. Phoenix's own trading fees are not counted.",
  UserFees: "Builder fees traders pay Ryntra on Phoenix perpetuals orders placed through it.",
  Revenue: "Builder fees paid by traders on Phoenix perpetuals orders placed through Ryntra, all kept by Ryntra.",
  ProtocolRevenue: "Builder fees paid by traders on Phoenix perpetuals orders placed through Ryntra, all kept by Ryntra (no token).",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.BUILDER_FEES]: "Ryntra's builder fee on Phoenix perpetuals orders.",
  },
  UserFees: {
    [LABELS.BUILDER_FEES]: "Ryntra's builder fee on Phoenix perpetuals orders.",
  },
  Revenue: {
    [LABELS.BUILDER_FEES_TO_RYNTRA]: "The whole builder fee, kept by Ryntra.",
  },
  ProtocolRevenue: {
    [LABELS.BUILDER_FEES_TO_RYNTRA]: "The whole builder fee, kept by Ryntra.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-10-22",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  doublecounted: true, // Phoenix already counts this volume (dexs/phoenix-trade)
  methodology,
  breakdownMethodology,
};

export default adapter;
