import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchBuilderData } from "../../helpers/extended-exchange";
import { BuilderAddressConfig } from "../../helpers/hyperliquid";
import { fetchBuilderCodeDataV2 } from "../../helpers/hyperliquid-v2";
import { fetchLighterPartnerTrades, LIGHTER_PARTNER_FEES_LABEL, LighterAccountConfig } from "../../helpers/lighter";

// Jumper Perps (https://jumper.exchange, https://x.com/jumperexchange): perpetual trades placed through Jumper on
// Hyperliquid (builder code), Lighter (partner account) and Extended (builder). Each venue pays Jumper a fee on top of
// its own trading fees. Since 2026-11-14 one wallet, 0x767c98a730e584bcaa9e2f1bd6d125880cd1b8f4, is the Hyperliquid
// builder and owns both Lighter partner accounts (/api/v1/accountsByL1Address: 760982 on zkLighter, 37499 on Robinhood).

// Hyperliquid builder codes. The original one (previously jumper-perps-hl and jumper-perps-hl-spot in
// factory/hyperliquid.ts, PR #9827) is still used alongside the new wallet, so both are summed; each address only
// reports its own fills.
const HL_BUILDER_ADDRESSES: BuilderAddressConfig[] = [
  "0x50d95d5823c5dc70d49599e9f120dfbbba93be56",
  { address: "0x767c98a730e584bcaa9e2f1bd6d125880cd1b8f4", start: "2026-11-14" },
];
const HL_BUILDER_FEES_LABEL = "Hyperliquid Builder Code Fees";

const EXTENDED_BUILDER_NAME = "JUMPER";

const chainConfig: Record<string, { start: string; venue: "hyperliquid" | "lighter" | "extended"; lighterAccounts?: LighterAccountConfig[] }> = {
  [CHAIN.HYPERLIQUID]: { start: "2026-09-09", venue: "hyperliquid" },
  // zkLighter moved to the new wallet's partner account on 2026-11-14; the old one still settles the odd trade
  [CHAIN.ZK_LIGHTER]: { start: "2026-09-06", venue: "lighter", lighterAccounts: ["735353", { index: "760982", start: "2026-11-14" }] },
  [CHAIN.ROBINHOOD]: { start: "2026-09-30", venue: "lighter", lighterAccounts: ["37499"] }, // Lighter on Robinhood Chain (dexs/lighter-rh)
  [CHAIN.ARC]: { start: "2026-11-23", venue: "extended" }, // Extended runs on Arc since 2026-10-22 (dexs/extended)
};

const fetch = async (options: FetchOptions) => {
  const { venue, lighterAccounts } = chainConfig[options.chain];

  if (venue === "extended") {
    // volume only: the dashboard's fees are Extended's own trading fees, not Jumper's builder fee
    const { dailyVolume } = await fetchBuilderData({ options, builderNames: [EXTENDED_BUILDER_NAME] });
    return { dailyVolume };
  }

  let dailyVolume, dailyFees;
  if (venue === "lighter") {
    // perps only: partnerStats would also sum the accounts' spot and prediction-market trades
    ({ dailyVolume, dailyFees } = await fetchLighterPartnerTrades(options, lighterAccounts!, "perp"));
  } else {
    const data = await fetchBuilderCodeDataV2({ options, builderAddresses: HL_BUILDER_ADDRESSES, market: "perps" });
    dailyVolume = data.dailyVolume;
    dailyFees = options.createBalances();
    dailyFees.add(data.dailyFees, HL_BUILDER_FEES_LABEL);
  }
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
};

const adapter: SimpleAdapter = {
  version: 1, // the Hyperliquid indexer serves daily builder summaries
  fetch,
  adapter: chainConfig,
  doublecounted: true, // the trades are already counted in the Hyperliquid, Lighter and Extended listings
  methodology: {
    Volume: "Notional volume of perpetual trades placed through Jumper on Hyperliquid, Lighter and Extended.",
    Fees: "Builder code fees on Hyperliquid and partner fees on Lighter, paid by users on perpetual trades placed through Jumper. Extended is counted for volume only, as its builder dashboard reports Extended's own fees rather than Jumper's.",
    Revenue: "All builder code and partner fees on perpetual trades placed through Jumper, kept by Jumper.",
    ProtocolRevenue: "All builder code and partner fees on perpetual trades placed through Jumper, sent to Jumper.",
  },
  breakdownMethodology: {
    Fees: {
      [HL_BUILDER_FEES_LABEL]: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Jumper.",
      [LIGHTER_PARTNER_FEES_LABEL]: "Partner fees paid by users on Lighter perpetual trades placed through Jumper.",
    },
    Revenue: {
      [HL_BUILDER_FEES_LABEL]: "Hyperliquid builder code fees, kept by Jumper.",
      [LIGHTER_PARTNER_FEES_LABEL]: "Lighter partner fees, kept by Jumper.",
    },
    ProtocolRevenue: {
      [HL_BUILDER_FEES_LABEL]: "Hyperliquid builder code fees, sent to Jumper.",
      [LIGHTER_PARTNER_FEES_LABEL]: "Lighter partner fees, sent to Jumper.",
    },
  },
};

export default adapter;
