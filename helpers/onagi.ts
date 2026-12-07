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
// a cached ledger is reused for at most this long, so a long-running process picks up newly published cycles
const CACHE_TTL_MS = 10 * 60 * 1000;

type Split = { payoutBps?: number; buybackBps?: number; treasuryBps?: number; reserveBps?: number };
type Cycle = { n: number; ts: string; split: Split };
type Shares = { payout: number; buybackBurn: number; kept: number };

let cache: { fetchedAt: number; cycles: Promise<{ time: number; split: Split }[]> } | undefined;

const getCycles = () => {
  if (!cache || Date.now() - cache.fetchedAt > CACHE_TTL_MS) {
    const cycles = fetchURL(CYCLES_URL).then((res: { cycles: Cycle[] }) => {
      const parsed = (res?.cycles ?? [])
        .filter((cycle) => cycle?.split && Number.isFinite(Date.parse(cycle.ts)))
        .map((cycle) => ({ time: Date.parse(cycle.ts) / 1000, split: cycle.split }))
        .sort((a, b) => a.time - b.time);
      if (!parsed.length) throw new Error("Onagi cycles.json has no cycles");
      return parsed;
    });
    const entry = { fetchedAt: Date.now(), cycles };
    cache = entry;
    cycles.catch(() => { if (cache === entry) cache = undefined; });
  }
  return cache.cycles;
};

const toShares = (split: Split): Shares => {
  const payout = (split.payoutBps ?? 0) / BPS;
  const buybackBurn = (split.buybackBps ?? 0) / BPS;
  return { payout, buybackBurn, kept: Math.max(0, 1 - payout - buybackBurn) };
};

// Shares (0 to 1) of Onagi's kept income for fees earned in [startTimestamp, endTimestamp).
// Within one split period this is that period's split. A window that crosses a cycle with a different split is
// divided at the cycle time and each part is weighted by its length (fees are not timestamped once pooled).
export async function getOnagiSplit(startTimestamp: number, endTimestamp = startTimestamp + 1): Promise<Shares> {
  const cycles = await getCycles();
  // the split for fees earned at `t`: the first cycle after `t`; for fees not swept yet, the latest published split
  const splitAt = (t: number) => (cycles.find((cycle) => cycle.time > t) ?? cycles[cycles.length - 1]).split;
  const boundaries = [startTimestamp, ...cycles.map((c) => c.time).filter((t) => t > startTimestamp && t < endTimestamp), endTimestamp];
  const total = endTimestamp - startTimestamp;
  const shares: Shares = { payout: 0, buybackBurn: 0, kept: 0 };
  for (let i = 0; i < boundaries.length - 1; i++) {
    const weight = (boundaries[i + 1] - boundaries[i]) / total;
    const part = toShares(splitAt(boundaries[i]));
    shares.payout += part.payout * weight;
    shares.buybackBurn += part.buybackBurn * weight;
    shares.kept += part.kept * weight;
  }
  return shares;
}

// Holders share (payouts + buyback and burn) for a fetch window, used by onagi-predict in factory/polymarket.ts.
export async function getOnagiHoldersRatio(options: FetchOptions) {
  const split = await getOnagiSplit(options.startTimestamp, options.endTimestamp);
  return split.payout + split.buybackBurn;
}
