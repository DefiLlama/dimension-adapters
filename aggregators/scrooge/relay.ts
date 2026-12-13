import { FetchOptions } from "../../adapters/types";
import { getRelayRequestsPayingAppFee, RELAY_CHAINS } from "../../helpers/relay";
import { RELAY_HISTORY } from "./relayHistory";

// Scrooge's swaps and transfers through Relay, shared by aggregators/scrooge (swaps on one chain), fees/scrooge (Scrooge's
// app fee on them) and bridge-aggregators/scrooge (across chains). Scrooge's site pays Scrooge's fee to Scrooge's fee
// wallet as a Relay app fee, so Scrooge's requests are the filled ones paying that wallet an app fee.
// From RELAY_START they are read from Relay's API; the ones before, from Scrooge's first on 2026-10-14, are listed in
// ./relayHistory.ts.
export const RELAY_START = "2026-10-29";
// Scrooge's fee wallet on EVM chains, shared by the Scrooge adapters: ScroogeRouter's
// feeRecipient() (selector 0x46904840 on 0x7668b4F9E949E392DC3A1B562bf03086Fd35bb82, Robinhood Chain), the recipient
// Scrooge names for its app fee on Relay and on Across.
export const FEE_WALLET = "0xd21ba2ac73e7e825f929d4b2f70228e806f439ae";

// Dollars by DefiLlama chain, the chain paid from.
export type RelayTotals = { crossChain: Record<string, number>; sameChain: Record<string, number>; sameChainFees: Record<string, number> };

const add = (totals: Record<string, number>, chain: string, usd: number) => { totals[chain] = (totals[chain] ?? 0) + usd; };

// One request in the totals, on the chain paid from: cross-chain, or same-chain with Scrooge's fee. Relay's USD prices
// break on long-tail tokens (see fees/relay), so where what was sent and what arrived disagree by more than 2x, the
// smaller is counted.
const addRequest = (totals: RelayTotals, fromChainId: number | undefined, toChainId: number | undefined, inUsd: number, outUsd: number, feeUsd: number) => {
  const chain = RELAY_CHAINS[fromChainId as number];
  if (!chain || !Number.isFinite(inUsd)) return;
  const usd = Number.isFinite(outUsd) && (inUsd > 2 * outUsd || outUsd > 2 * inUsd) ? Math.min(inUsd, outUsd) : inUsd;
  if (toChainId !== fromChainId) {
    add(totals.crossChain, chain, usd);
    return;
  }
  add(totals.sameChain, chain, usd);
  // a fee above what was swapped is a mispriced token, as above
  if (feeUsd <= usd) add(totals.sameChainFees, chain, feeUsd);
};

// Scrooge's filled Relay requests per window [startTimestamp, endTimestamp), shared by every chain, by the time each was
// made: the listed ones before RELAY_START, Relay's API from then.
export const fetchRelayTotals = async (options: FetchOptions): Promise<RelayTotals> => {
  const totals: RelayTotals = { crossChain: {}, sameChain: {}, sameChainFees: {} };
  for (const [, createdAt, fromChainId, toChainId, inUsd, outUsd, feeUsd] of RELAY_HISTORY) {
    if (createdAt >= options.startTimestamp && createdAt < options.endTimestamp) addRequest(totals, fromChainId, toChainId, inUsd, outUsd, feeUsd);
  }
  if (options.endTimestamp <= Date.parse(RELAY_START) / 1000) return totals;
  for (const r of await getRelayRequestsPayingAppFee(options, FEE_WALLET)) addRequest(totals, r.fromChainId, r.toChainId, r.inUsd, r.outUsd, r.feeUsd);
  return totals;
};
