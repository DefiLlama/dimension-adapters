import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import assets from "../../helpers/coreAssets.json";
import { METRIC } from "../../helpers/metrics";
import { base58Decode, isValidPublicKey } from "../../helpers/solana";
import fetchURL from "../../utils/fetchURL";

// Finalized Solana swaps, including CPI calls, replayed against the pool's on-chain books.
// https://github.com/Lean-Client/lean-amm/blob/main/server/v2replay.mjs
// https://github.com/Lean-Client/lean-amm/blob/v2/LeanAmmV2/Program.lean
// https://github.com/Lean-Client/lean-amm/blob/v2/LeanAmmV2/Fees.lean
const PROGRAM = "E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs";
const API = "https://lean-amm-api-production.up.railway.app/v2/metrics";
const PAGE_SIZE = 500; // Fixed by the metrics endpoint.
const { SOL, USDC, USDT } = assets.solana;
const majors = new Set([SOL, USDC, USDT]);

function raw(value: unknown): bigint {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/.test(value) || BigInt(value) >= 1n << 64n)
    throw new Error("Lean AMM v2: expected raw u64 token amount");
  return BigInt(value);
}

async function fetch(options: FetchOptions) {
  const { startTimestamp: start, endTimestamp: end } = options;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Keep transaction groups contiguous even across pages. A route can execute
  // several different swap instructions under the same signature.
  const seen = new Set<string>();
  let lastSlot = 0, lastSignature = "", lastInstruction = -1;
  let total: number | undefined;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await fetchURL(`${API}?start=${start}&end=${end}&offset=${offset}`);
    if (page?.version !== 2 || page.program !== PROGRAM || page.error != null ||
        page.start !== start || page.end !== end || page.offset !== offset ||
        !Number.isSafeInteger(page.indexedThrough) || page.indexedThrough < end ||
        !Number.isSafeInteger(page.total) || page.total < 0 ||
        (total !== undefined && page.total !== total))
      throw new Error(`Lean AMM v2: inconsistent or incomplete coverage at offset ${offset}`);

    const count: number = page.total;
    total = count;
    const size = Math.min(PAGE_SIZE, count - offset);
    const next = offset + size < count ? offset + size : null;
    if (!Array.isArray(page.trades) || page.trades.length !== size || page.nextOffset !== next)
      throw new Error(`Lean AMM v2: incomplete page at offset ${offset}`);

    for (const trade of page.trades) {
      const { time, slot, signature, instruction, pool, mintIn, mintOut, feeMint } = trade;
      if (!Number.isSafeInteger(time) || time < start || time >= end ||
          !Number.isSafeInteger(slot) || slot < 1 || slot < lastSlot ||
          !Number.isSafeInteger(instruction) || instruction < 0 ||
          !isValidPublicKey(pool) || !isValidPublicKey(mintIn) || !isValidPublicKey(mintOut) ||
          mintIn === mintOut || (feeMint !== mintIn && feeMint !== mintOut))
        throw new Error("Lean AMM v2: invalid swap record");

      if (signature !== lastSignature) {
        if (typeof signature !== "string" || signature.length > 88 || base58Decode(signature).length !== 64 || seen.has(signature))
          throw new Error("Lean AMM v2: invalid or repeated transaction");
        seen.add(signature);
      } else if (slot !== lastSlot || instruction <= lastInstruction) {
        throw new Error("Lean AMM v2: duplicate or unordered swap instruction");
      }
      lastSlot = slot;
      lastSignature = signature;
      lastInstruction = instruction;

      const input = raw(trade.amountIn), output = raw(trade.grossOut);
      const fee = raw(trade.fee), protocol = raw(trade.protocol);
      if (!input || !output || !fee || protocol > fee || fee >= (feeMint === mintIn ? input : output))
        throw new Error("Lean AMM v2: invalid swap amounts or fee split");

      // Count one side. Use the liquid output for sales of unpriced tokens.
      const useOutput = !majors.has(mintIn) && majors.has(mintOut);
      dailyVolume.add(useOutput ? mintOut : mintIn, (useOutput ? output : input).toString());
      dailyFees.add(feeMint, fee.toString(), METRIC.SWAP_FEES);
      if (protocol > 0n) dailyRevenue.add(feeMint, protocol.toString(), METRIC.PROTOCOL_FEES);
      if (fee > protocol) dailySupplySideRevenue.add(feeMint, (fee - protocol).toString(), METRIC.LP_FEES);
    }
    if (next === null) break;
  }
  return {
    dailyVolume, dailyFees, dailyUserFees: dailyFees.clone(), dailySupplySideRevenue,
    dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailyHoldersRevenue: 0,
  };
}

const fees = { [METRIC.SWAP_FEES]: "Swap fees charged to traders in the fee mint at execution." };
const revenue = { [METRIC.PROTOCOL_FEES]: "Share of swap fees accrued to the protocol at execution." };

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-12",
  methodology: {
    Volume: "One side of each Lean AMM v2 swap leg, including routed swaps. Uses gross input unless only the gross output is wrapped SOL, USDC or USDT. Excludes other venues, v1 and Fair Launch settlements.",
    Fees: "Pool swap fees at execution, including time and volatility adjustments. Token transfer taxes are excluded.",
    UserFees: "All swap fees are paid by traders.",
    SupplySideRevenue: "LP share of swap fees, including fees compounded into reserves.",
    Revenue: "Protocol share of swap fees, counted when accrued. Later withdrawals are excluded.",
    ProtocolRevenue: "All protocol revenue accrues to the designated fee recipient.",
    HoldersRevenue: "No direct distribution to token holders is attributed to swaps.",
  },
  breakdownMethodology: {
    Fees: fees,
    UserFees: fees,
    SupplySideRevenue: { [METRIC.LP_FEES]: "Swap fees earned by LPs, including compounded fees." },
    Revenue: revenue,
    ProtocolRevenue: revenue,
  },
};

export default adapter;
