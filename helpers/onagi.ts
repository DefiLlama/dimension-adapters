import { FetchOptions } from "../adapters/types";
import fetchURL from "../utils/fetchURL";

// Onagi pools everything it keeps (platform, ONAGI token, perps and Polymarket builder fees) and splits it on every
// cycle; each cycle in this ledger records its split in bps and covers the fees collected since the previous cycle.
const CYCLES_URL = "https://onagi.si/data/cycles.json";

type Split = { payoutBps: number; buybackBps: number };
type Cycle = { time: number; split: Split };

let cycles: Promise<Cycle[]> | undefined;

const getCycles = () => cycles ??= fetchURL(CYCLES_URL)
  .then((res: { cycles: { ts: string; split: Split }[] }) => {
    if (!res.cycles?.length) throw new Error("Onagi cycles.json has no cycles");
    return res.cycles.map(({ ts, split }) => ({ time: Date.parse(ts) / 1000, split })).sort((a, b) => a.time - b.time);
  })
  .catch((e) => { cycles = undefined; throw e; });

// Fees earned in the window are split by the first cycle after its start; fees not swept yet follow the latest split.
export async function getOnagiSplit(options: FetchOptions) {
  const ledger = await getCycles();
  const { split } = ledger.find((cycle) => cycle.time > options.startTimestamp) ?? ledger[ledger.length - 1];
  const payout = split.payoutBps / 1e4;
  const buybackBurn = split.buybackBps / 1e4;
  return { payout, buybackBurn, kept: 1 - payout - buybackBurn };
}

export async function getOnagiHoldersRatio(options: FetchOptions) {
  const { payout, buybackBurn } = await getOnagiSplit(options);
  return payout + buybackBurn;
}
