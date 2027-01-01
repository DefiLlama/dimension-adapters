import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getDateString } from "../helpers/utils";
import { DAY } from "../utils/date";
import { fetchURLAutoHandleRateLimit } from "../utils/fetchURL";

const BURNED = "Burned Transaction Fees";
const VALIDATORS = "Transaction Fees To Validators";

const fetch = async (options: FetchOptions) => {
  const { dateString, startOfDay, startTimestamp, endTimestamp } = options;
  if (startTimestamp !== startOfDay || endTimestamp !== startOfDay + DAY) {
    throw new Error("TON Stats only supports one full UTC day, from midnight to midnight");
  }

  const to = getDateString(endTimestamp);
  const { network, chain } = await fetchURLAutoHandleRateLimit(`https://stats.ton.org/api/v1/chain?from=${dateString}&to=${to}`);
  const day = chain?.[0];
  if (network !== "mainnet" || chain?.length !== 1 || day?.day !== dateString || day.is_partial !== 0) {
    throw new Error(`Missing or incomplete TON data for ${dateString}`);
  }
  if (typeof day.fees_nanoton !== "string" || !/^\d+$/.test(day.fees_nanoton)) {
    throw new Error(`Invalid TON fees for ${dateString}`);
  }

  // The chain total includes the forwarding fees collected when internal messages arrive.
  const dailyFees = options.createBalances();
  dailyFees.addGasToken(day.fees_nanoton, METRIC.TRANSACTION_GAS_FEES);

  // Config 5 burns half the fees. burned_nanoton also includes direct transfers to the burn address.
  // https://docs.ton.org/foundations/config#param-5-burning-configuration
  const dailyRevenue = dailyFees.clone(0.5, BURNED);
  return {
    dailyFees,
    dailyRevenue,
    dailyHoldersRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue: dailyFees.clone(0.5, VALIDATORS),
  };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.TON],
  start: "2024-09-24", // First day of the published TON fee series.
  protocolType: ProtocolType.CHAIN,
  methodology: {
    Fees: "Fees paid for TON transactions, including message forwarding.",
    Revenue: "TON burns 50% of transaction and message fees.",
    HoldersRevenue: "Burning half of transaction and message fees reduces the token supply.",
    SupplySideRevenue: "Validators receive 50% of transaction and message fees, excluding block rewards.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.TRANSACTION_GAS_FEES]: "Transaction and message import fees collected across TON." },
    Revenue: { [BURNED]: "Half of the fees collected by the network are burned." },
    HoldersRevenue: { [BURNED]: "Transaction fees burned to reduce supply." },
    SupplySideRevenue: { [VALIDATORS]: "Fees paid to validators, excluding block rewards." },
  },
};

export default adapter;
