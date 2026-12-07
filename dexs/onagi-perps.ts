import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";
import { getOnagiSplit } from "../helpers/onagi";

// Onagi (https://onagi.si) perps are Lighter perps on Robinhood Chain (the venue tracked by dexs/lighter-rh),
// routed through Onagi's Lighter integrator account. Lighter's public partner stats return the volume of the
// trades Onagi routed in any time window and the integrator fee Onagi earned on them.
const PARTNER_STATS = "https://api.rh.lighter.xyz/api/v1/partnerStats";
// Onagi's Lighter integrator account (fee recipient approved by every Onagi trader, see https://onagi.si/docs)
const ONAGI_ACCOUNT_INDEX = 22388;

// Onagi pools these fees with its other income (fees/onagi.ts, onagi-predict in factory/polymarket.ts) and splits
// all of it the same way, with the split recorded on every cycle in https://onagi.si/data/cycles.json
// (getOnagiSplit in helpers/onagi.ts).

const LABELS = {
  PERPS_TRADING_FEES: "Perps Trading Fees",
  HOLDER_PAYOUTS: "Holder Payouts",
  BUYBACK_BURN: "Token Buyback And Burn",
  TREASURY: "Treasury",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const stats = await fetchURL(
    `${PARTNER_STATS}?account_index=${ONAGI_ACCOUNT_INDEX}&start_timestamp=${options.startTimestamp * 1000}&end_timestamp=${options.endTimestamp * 1000}`
  );
  dailyVolume.addUSDValue(Number(stats.total_volume));
  dailyFees.addUSDValue(Number(stats.total_fees_earned), LABELS.PERPS_TRADING_FEES);

  const split = await getOnagiSplit(options.startTimestamp, options.endTimestamp);
  const dailyProtocolRevenue = options.createBalances();
  if (split.payout) dailyHoldersRevenue.addBalances(dailyFees.clone(split.payout), LABELS.HOLDER_PAYOUTS);
  if (split.buybackBurn) dailyHoldersRevenue.addBalances(dailyFees.clone(split.buybackBurn), LABELS.BUYBACK_BURN);
  if (split.kept) dailyProtocolRevenue.addBalances(dailyFees.clone(split.kept), LABELS.TREASURY);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyHoldersRevenue,
    dailyProtocolRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ROBINHOOD],
  fetch,
  start: "2026-10-22",
  doublecounted: true,
  methodology: {
    Volume: "Notional volume of Lighter perps trades (Robinhood Chain) routed through Onagi's integrator account, from Lighter's partner stats.",
    Fees: "Onagi's integrator fee on Lighter perps trades routed through Onagi, from Lighter's partner stats.",
    UserFees: "Onagi's integrator fee, paid by traders on top of Lighter's own fees on perps trades routed through Onagi.",
    Revenue: "All of Onagi's integrator fee on Lighter perps trades, kept by Onagi.",
    HoldersRevenue: "The share of Onagi's perps integrator fee that goes to ONAGI holders: USDG paid to eligible holders and ONAGI bought and sent to the burn address. The shares are read for each period from the split Onagi records on every cycle in https://onagi.si/data/cycles.json.",
    ProtocolRevenue: "The rest of Onagi's perps integrator fee, kept by Onagi, per the same published split.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.PERPS_TRADING_FEES]: "Onagi's integrator fee on Lighter perps trades routed through Onagi (total_fees_earned in Lighter's partner stats).",
    },
    UserFees: {
      [LABELS.PERPS_TRADING_FEES]: "Onagi's integrator fee paid by traders on Lighter perps trades routed through Onagi.",
    },
    Revenue: {
      [LABELS.PERPS_TRADING_FEES]: "All perps integrator fees, kept by Onagi.",
    },
    HoldersRevenue: {
      [LABELS.HOLDER_PAYOUTS]: "split.payoutBps share of perps integrator fees, paid to eligible ONAGI holders in USDG.",
      [LABELS.BUYBACK_BURN]: "split.buybackBps share of perps integrator fees, used to buy ONAGI and burn it.",
    },
    ProtocolRevenue: {
      [LABELS.TREASURY]: "The rest of perps integrator fees (split.treasuryBps and any other share Onagi keeps).",
    },
  },
};

export default adapter;
