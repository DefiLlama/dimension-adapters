import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { fetchXoxnoTotals, xoxnoNumber } from "../../helpers/xoxno";

// Totals indexed by XOXNO from its swap-aggregator contracts:
// MultiversX erd1qqqqqqqqqqqqqpgq5rf2sppxk2xu4m0pkmugw2es4gak3rgjah0sxvajva
// Stellar CCVENFSVCBYDHVOACFZXMNNYVOZ3LKXPZYU5LUI4N7KTXOKRVYD7F3TR
const chainConfig: Record<string, { exportPath: string; start: string }> = {
  [CHAIN.ELROND]: {
    exportPath: "/integrations/swap/multiversx/totals",
    start: "2025-12-23",
  },
  [CHAIN.STELLAR]: {
    exportPath: "/integrations/swap/stellar/totals",
    start: "2026-08-28",
  },
};

const SWAP_FEES_TO_PROTOCOL = "Swap Fees To Protocol";
const SWAP_FEES_TO_REFERRERS = "Swap Fees To Referrers";

const fetch_ = async (options: FetchOptions) => {
  const data = await fetchXoxnoTotals(
    chainConfig[options.chain].exportPath,
    options,
  );
  const protocolFees = xoxnoNumber(data.protocolFeeUsd);
  const referralFees = xoxnoNumber(data.referralFeeUsd);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  dailyVolume.addUSDValue(xoxnoNumber(data.volumeUsd));
  dailyFees.addUSDValue(protocolFees + referralFees, METRIC.SWAP_FEES);
  dailyRevenue.addUSDValue(protocolFees, SWAP_FEES_TO_PROTOCOL);
  dailySupplySideRevenue.addUSDValue(referralFees, SWAP_FEES_TO_REFERRERS);

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume:
    "Input amount of every swap routed through the XOXNO swap-aggregator contracts on MultiversX and Stellar, valued in USD at swap time. Includes swaps from wallets, integrator contracts and XOXNO lending strategies, each counted once on its input leg.",
  Fees: "The aggregator's own fee on each swap: the protocol (static) fee plus the referral partner fee, charged on swaps made through a referral partner. Fees of the underlying DEX pools are not included.",
  Revenue: "The protocol (static) fee kept by XOXNO.",
  ProtocolRevenue: "The protocol (static) fee kept by XOXNO.",
  SupplySideRevenue: "The referral fee paid to the referral partner of each swap.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]:
      "Protocol fee plus referral fee charged by the XOXNO aggregator on each swap.",
  },
  Revenue: {
    [SWAP_FEES_TO_PROTOCOL]: "The protocol (static) fee kept by XOXNO.",
  },
  ProtocolRevenue: {
    [SWAP_FEES_TO_PROTOCOL]: "The protocol (static) fee kept by XOXNO.",
  },
  SupplySideRevenue: {
    [SWAP_FEES_TO_REFERRERS]: "The referral fee paid to the referral partner of each swap.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch: fetch_,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
