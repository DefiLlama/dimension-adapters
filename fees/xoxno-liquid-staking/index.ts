import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getMultiversxEvents } from "../../helpers/multiversx";

// https://explorer.multiversx.com/accounts/erd1qqqqqqqqqqqqqpgq6uzdzy54wnesfnlaycxwymrn9texlnmyah0ssrfvk6
const LIQUID_STAKING = "erd1qqqqqqqqqqqqqpgq6uzdzy54wnesfnlaycxwymrn9texlnmyah0ssrfvk6";

const hexToText = (hex: string) => Buffer.from(hex, "hex").toString();

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const events = await getMultiversxEvents(LIQUID_STAKING, "claim_rewards_callback", options);
  for (const { topics } of events) {
    const eventName = hexToText(topics[0]);
    const amount = BigInt(`0x${topics[1] || "0"}`);
    if (eventName === "claim_rewards") {
      dailyFees.addGasToken(amount, METRIC.ASSETS_YIELDS);
      dailySupplySideRevenue.addGasToken(amount, METRIC.ASSETS_YIELDS);
    }
    if (eventName === "protocol_revenue") {
      dailyRevenue.addGasToken(amount, METRIC.ASSETS_YIELDS);
      dailySupplySideRevenue.addGasToken(-amount, METRIC.ASSETS_YIELDS);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Staking rewards earned by the EGLD staked through XOXNO Liquid Staking.",
  Revenue: "The 7% commission XOXNO takes on staking rewards.",
  ProtocolRevenue: "The 7% commission XOXNO takes on staking rewards.",
  SupplySideRevenue: "Staking rewards left for xEGLD holders after the commission, paid through a rising xEGLD exchange rate.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "EGLD staking rewards before the XOXNO commission.",
  },
  Revenue: {
    [METRIC.ASSETS_YIELDS]: "The 7% commission on staking rewards.",
  },
  ProtocolRevenue: {
    [METRIC.ASSETS_YIELDS]: "The 7% commission on staking rewards.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "Staking rewards left for xEGLD holders after the commission.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELROND],
  start: "2025-01-04",
  methodology,
  breakdownMethodology,
};

export default adapter;
