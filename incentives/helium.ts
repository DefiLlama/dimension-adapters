import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Helium genesis: 2019-08-01 00:00:00 UTC (HIP-20)
const GENESIS_TIMESTAMP = 1564617600;
const YEAR_SECONDS = 31556926;

const LABEL_POC = "Proof of Coverage";
const LABEL_DATA_TRANSFER = "Data Transfer";

type Segment = { start: number; end: number; poc: number; dataTransfer: number };

const buildSegments = (): Segment[] => {
  const segments: Segment[] = [];

  for (let year = 1; year <= 50; year++) {
    const totalMinted =
      year <= 2
        ? 103_000_000 / 2
        : 30_000_000 / Math.pow(2, Math.floor((year - 3) / 2));

    // Percentages remain constant from Year 21 onward per HIP-20
    const yearlyChange = Math.min(year, 21) - 1;
    const pocPct = Math.max(0, 0.29 - 0.015 * yearlyChange);
    const dataPct = Math.min(0.79, 0.30 + 0.025 * yearlyChange);

    segments.push({
      start: GENESIS_TIMESTAMP + YEAR_SECONDS * (year - 1),
      end: GENESIS_TIMESTAMP + YEAR_SECONDS * year,
      poc: totalMinted * pocPct,
      dataTransfer: totalMinted * dataPct,
    });
  }

  return segments;
};

const SEGMENTS = buildSegments();

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  let pocAmount = 0;
  let dataAmount = 0;

  for (const seg of SEGMENTS) {
    const overlapStart = Math.max(seg.start, options.startTimestamp);
    const overlapEnd = Math.min(seg.end, options.endTimestamp);
    if (overlapEnd > overlapStart) {
      const fraction = (overlapEnd - overlapStart) / (seg.end - seg.start);
      pocAmount += seg.poc * fraction;
      dataAmount += seg.dataTransfer * fraction;
    }
  }

  if (pocAmount > 0) {
    dailyTokenIncentives.addCGToken("helium", pocAmount, LABEL_POC);
  }
  if (dataAmount > 0) {
    dailyTokenIncentives.addCGToken("helium", dataAmount, LABEL_DATA_TRANSFER);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2019-08-01",
  methodology: {
    TokenIncentives:
      "Tracks HNT Proof of Coverage and Data Transfer emissions according to the HIP-20 halving schedule.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_POC]:
        "HNT emitted to hotspots for Proof of Coverage per the HIP-20 annual schedule.",
      [LABEL_DATA_TRANSFER]:
        "HNT emitted to hotspots for network Data Transfer per the HIP-20 annual schedule.",
    },
  },
};

export default adapter;
