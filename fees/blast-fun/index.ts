import type { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { readBlastFees } from "./sui";

const launchpadLabels = {
  creation: "Launch creation fees",
  curve_swaps: "Bonding curve swap fees",
  migration: "Launch migration fees",
  presale_raise: "Presale raise fees",
} as const;

const frontendLabels = {
  cetus: "Cetus route frontend fees",
  aftermath: "Aftermath route frontend fees",
} as const;

const feeLabels = new Map(Object.entries({ ...launchpadLabels, ...frontendLabels }));
const revenue = withRecipient(feeLabels, "Blast", (label) => `Blast's retained share of ${label}.`);
const supplySideRevenue = withRecipient(
  Object.entries(launchpadLabels),
  "creators and partners",
  (label) => `Creator and partner shares of ${label}.`,
);

/** Build both the labels and methodology for a fee recipient. */
function withRecipient(
  sourceLabels: Iterable<[string, string]>,
  recipient: string,
  describe: (label: string) => string,
) {
  const labels = new Map<string, string>();
  const methodology: Record<string, string> = {};
  for (const [source, feeLabel] of sourceLabels) {
    const label = `${feeLabel} to ${recipient}`;
    labels.set(source, label);
    methodology[label] = describe(feeLabel.toLowerCase());
  }
  return { labels, methodology };
}

async function fetch({ startTimestamp, endTimestamp, createBalances }: FetchOptions) {
  return sumReceiptBalances(await readBlastFees(startTimestamp, endTimestamp), createBalances);
}

export function sumReceiptBalances(receipts: Awaited<ReturnType<typeof readBlastFees>>, createBalances: FetchOptions["createBalances"]) {
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();
  let attributionComplete = true;

  for (const { source, token, retained, supply, unresolved } of receipts) {
    // These are already chain-qualified price keys; add() would prepend sui again.
    dailyFees.addBalances({ [token]: (retained + supply).toString() }, feeLabels.get(source)!);
    if (retained) dailyRevenue.addBalances({ [token]: retained.toString() }, revenue.labels.get(source)!);
    if (supply) dailySupplySideRevenue.addBalances({ [token]: supply.toString() }, supplySideRevenue.labels.get(source)!);
    attributionComplete &&= !unresolved;
  }

  const gross = { dailyFees, dailyUserFees: dailyFees.clone() };
  // Leaving only one side absent would let the runner infer an unknown split.
  if (!attributionComplete) return gross;
  return { ...gross, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
}

const feeDescriptions = {
  [launchpadLabels.creation]: "Fees paid to create Blast launches.",
  [launchpadLabels.curve_swaps]: "Fees paid on swaps against Blast bonding curves.",
  [launchpadLabels.migration]: "Fees charged when a launch graduates to an external pool.",
  [launchpadLabels.presale_raise]: "Fees charged on Blast presale proceeds.",
  [frontendLabels.cetus]: "Settled fees paid to Blast on Cetus routes, excluding pool fees.",
  [frontendLabels.aftermath]:
    "Settled fees paid to Blast on Aftermath routes, excluding DEX and DAO fees.",
};

const adapter: SimpleAdapter = {
  version: 1,
  // Gross fees can be final before deferred partner allocation is known.
  skipBreakdownValidation: true,
  chains: [CHAIN.SUI],
  start: "2026-11-07",
  fetch,
  methodology: {
    Fees:
      "Blast launchpad fees and settled frontend fees paid to Blast on Cetus and Aftermath. " +
      "Excludes external DEX fees and vault LP yield.",
    UserFees: "Launchpad fees and frontend route fees paid by Blast users.",
    Revenue: "Blast fees after deducting creator and partner shares. The fee split is omitted when claim-time partner payments cannot be attributed to an execution day.",
    ProtocolRevenue: "The portion of launchpad and frontend fees retained by Blast.",
    SupplySideRevenue: "Shares of Blast launchpad fees owed to creators and partners.",
  },
  breakdownMethodology: {
    Fees: feeDescriptions,
    UserFees: feeDescriptions,
    Revenue: revenue.methodology,
    ProtocolRevenue: revenue.methodology,
    SupplySideRevenue: supplySideRevenue.methodology,
  },
};

export default adapter;
