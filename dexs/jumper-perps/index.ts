import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getJumperWalletFees, JUMPER_FEE_WALLETS } from "../../helpers/aggregators/jumper";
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

// From this day fees are what Jumper's perps fee wallet receives, when Jumper withdraws them from the venues. Earlier days
// keep the fees each venue reports per trade: they are already stored, so counting their withdrawal would repeat them.
const WALLET_FEES_START = "2027-01-01";
const WALLET_FEES_LABEL = "Perps Fees Received";

const chainConfig: Record<string, { start: string; venue?: "hyperliquid" | "lighter" | "extended"; collectsFees?: boolean; lighterAccounts?: LighterAccountConfig[] }> = {
  [CHAIN.HYPERLIQUID]: { start: "2026-09-09", venue: "hyperliquid" },
  // zkLighter moved to the new wallet's partner account on 2026-11-14; the old one still settles the odd trade
  [CHAIN.ZK_LIGHTER]: { start: "2026-09-06", venue: "lighter", lighterAccounts: ["735353", { index: "760982", start: "2026-11-14" }] },
  [CHAIN.ROBINHOOD]: { start: "2026-09-30", venue: "lighter", lighterAccounts: ["37499"], collectsFees: true }, // Lighter on Robinhood Chain (dexs/lighter-rh)
  // no venue here, only fees withdrawn to the wallet
  [CHAIN.ARBITRUM]: { start: WALLET_FEES_START, collectsFees: true },
  [CHAIN.ETHEREUM]: { start: WALLET_FEES_START, collectsFees: true },
  [CHAIN.ARC]: { start: "2026-11-23", venue: "extended" }, // Extended runs on Arc since 2026-10-22 (dexs/extended)
};

const fetchVenue = async (options: FetchOptions) => {
  const { venue, lighterAccounts } = chainConfig[options.chain];
  if (venue === "hyperliquid") {
    const data = await fetchBuilderCodeDataV2({ options, builderAddresses: HL_BUILDER_ADDRESSES, market: "perps" });
    const dailyFees = options.createBalances();
    dailyFees.add(data.dailyFees, HL_BUILDER_FEES_LABEL);
    return { dailyVolume: data.dailyVolume, dailyFees };
  }
  // perps only: partnerStats would also sum the accounts' spot and prediction-market trades
  if (venue === "lighter") return fetchLighterPartnerTrades(options, lighterAccounts!, "perp");
  // volume only: the dashboard's fees are Extended's own trading fees, not Jumper's builder fee
  if (venue === "extended") return { dailyVolume: (await fetchBuilderData({ options, builderNames: [EXTENDED_BUILDER_NAME] })).dailyVolume };
  return {};
};

const fetch = async (options: FetchOptions) => {
  const { dailyVolume, dailyFees: venueFees }: { dailyVolume?: Balances; dailyFees?: Balances } = await fetchVenue(options);
  let dailyFees = venueFees;
  if (options.dateString >= WALLET_FEES_START) {
    dailyFees = undefined;
    if (chainConfig[options.chain].collectsFees) {
      dailyFees = options.createBalances();
      dailyFees.add(await getJumperWalletFees(options, JUMPER_FEE_WALLETS.perps), WALLET_FEES_LABEL);
    }
  }
  return {
    ...(dailyVolume && { dailyVolume }),
    ...(dailyFees && { dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() }),
  };
};

const adapter: SimpleAdapter = {
  version: 1, // the Hyperliquid indexer serves daily builder summaries
  fetch,
  adapter: chainConfig,
  doublecounted: true, // the trades are already counted in the Hyperliquid, Lighter and Extended listings
  methodology: {
    Volume: "Notional volume of perpetual trades placed through Jumper on Hyperliquid, Lighter and Extended.",
    Fees: "Fees on perpetual trades placed through Jumper. Since 2027-01-01: what Jumper's perps fee wallet receives, counted when the fees are withdrawn from the venues, without Jumper's own transfers between chains. Before: builder code fees on Hyperliquid and partner fees on Lighter, counted per trade.",
    Revenue: "All fees, kept by Jumper.",
    ProtocolRevenue: "All fees, sent to Jumper.",
  },
  breakdownMethodology: {
    Fees: {
      [WALLET_FEES_LABEL]: "Perps fees received by Jumper's fee wallet from the venues.",
      [HL_BUILDER_FEES_LABEL]: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Jumper.",
      [LIGHTER_PARTNER_FEES_LABEL]: "Partner fees paid by users on Lighter perpetual trades placed through Jumper.",
    },
    Revenue: {
      [WALLET_FEES_LABEL]: "Perps fees received by Jumper's fee wallet, kept by Jumper.",
      [HL_BUILDER_FEES_LABEL]: "Hyperliquid builder code fees, kept by Jumper.",
      [LIGHTER_PARTNER_FEES_LABEL]: "Lighter partner fees, kept by Jumper.",
    },
    ProtocolRevenue: {
      [WALLET_FEES_LABEL]: "Perps fees received by Jumper's fee wallet.",
      [HL_BUILDER_FEES_LABEL]: "Hyperliquid builder code fees, sent to Jumper.",
      [LIGHTER_PARTNER_FEES_LABEL]: "Lighter partner fees, sent to Jumper.",
    },
  },
};

export default adapter;
