import { FetchOptions } from "../adapters/types";
import fetchURL from "../utils/fetchURL";

// Onagi (https://onagi.si) pools everything it keeps (platform fees, the creator share of ONAGI token fees, perps
// integrator fees, Polymarket builder fees) and splits it on every cycle. Each cycle in the public ledger
// https://onagi.si/data/cycles.json records the split it applied, in basis points:
// - split.payoutBps: paid to eligible ONAGI holders in USDG,
// - split.buybackBps: buys ONAGI and sends it to the burn address,
// - the rest (split.treasuryBps and any other share) stays with Onagi.
// A cycle sweeps the fees collected since the previous cycle, so fees earned at time t follow the split of the
// first cycle after t. The split is read from the ledger instead of hardcoded, so a change at Onagi needs no code
// change here and refills keep the split of each period.
const CYCLES_URL = "https://onagi.si/data/cycles.json";
const BPS = 10000;

type Split = { payoutBps?: number; buybackBps?: number; treasuryBps?: number; reserveBps?: number };
type Cycle = { n: number; ts: string; split: Split };

let cyclesPromise: Promise<{ time: number; split: Split }[]> | undefined;

const getCycles = () => {
  if (!cyclesPromise) {
    cyclesPromise = fetchURL(CYCLES_URL).then((res: { cycles: Cycle[] }) => {
      const cycles = (res?.cycles ?? [])
        .filter((cycle) => cycle?.split && Number.isFinite(Date.parse(cycle.ts)))
        .map((cycle) => ({ time: Date.parse(cycle.ts) / 1000, split: cycle.split }))
        .sort((a, b) => a.time - b.time);
      if (!cycles.length) throw new Error("Onagi cycles.json has no cycles");
      return cycles;
    });
    cyclesPromise.catch(() => { cyclesPromise = undefined; });
  }
  return cyclesPromise;
};

// Shares (0 to 1) of Onagi's kept income for fees earned from `timestamp` on.
export async function getOnagiSplit(timestamp: number) {
  const cycles = await getCycles();
  // the cycle that swept fees earned at `timestamp`; for fees not swept yet, the latest published split
  const { split } = cycles.find((cycle) => cycle.time > timestamp) ?? cycles[cycles.length - 1];
  const payout = (split.payoutBps ?? 0) / BPS;
  const buybackBurn = (split.buybackBps ?? 0) / BPS;
  return { payout, buybackBurn, kept: Math.max(0, 1 - payout - buybackBurn) };
}

// Holders share (payouts + buyback and burn) for a fetch window, used by onagi-predict in factory/polymarket.ts.
export async function getOnagiHoldersRatio(options: FetchOptions) {
  const split = await getOnagiSplit(options.startTimestamp);
  return split.payout + split.buybackBurn;
}
