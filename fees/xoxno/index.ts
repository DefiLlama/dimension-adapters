import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getMultiversxTransfers } from "../../helpers/multiversx";

// https://explorer.multiversx.com/accounts/erd1qqqqqqqqqqqqqpgq8538ku69p97lq4eug75y8d6g6yfwhd7c45qs4zvejt describes the fee and royalty flow
const MARKETPLACE = "erd1qqqqqqqqqqqqqpgq6wegs2xkypfpync8mn2sa5cmpqjlvrhwz5nqgepyg8";
const ACCUMULATOR = "erd1qqqqqqqqqqqqqpgq8538ku69p97lq4eug75y8d6g6yfwhd7c45qs4zvejt";

const MARKETPLACE_FEES = "NFT Marketplace Fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const transfers = await getMultiversxTransfers(MARKETPLACE, ACCUMULATOR, options);
  for (const transfer of transfers) {
    if (transfer.function === "deposit") {
      dailyFees.addGasToken(transfer.value, MARKETPLACE_FEES);
      dailyRevenue.addGasToken(transfer.value, METRIC.TOKEN_BUY_BACK);
    }
    if (transfer.function === "depositRoyalties") {
      dailyFees.addGasToken(transfer.value, METRIC.CREATOR_FEES);
      dailySupplySideRevenue.addGasToken(transfer.value, METRIC.CREATOR_FEES);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: 0,
    dailyHoldersRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "The 1% marketplace fee and the creator royalties paid on every NFT sale on XOXNO. The few sales paid in tokens other than EGLD are not counted.",
  Revenue: "The 1% marketplace fee.",
  ProtocolRevenue: "XOXNO keeps none of the marketplace fee.",
  HoldersRevenue: "The 1% marketplace fee buys XOXNO, which is partly burned and partly paid to XOXNO stakers.",
  SupplySideRevenue: "Royalties paid to NFT creators, at the rate each collection sets.",
};

const breakdownMethodology = {
  Fees: {
    [MARKETPLACE_FEES]: "1% of the price of every NFT sale.",
    [METRIC.CREATOR_FEES]: "Royalties on NFT sales, at the rate each collection sets.",
  },
  Revenue: {
    [METRIC.TOKEN_BUY_BACK]: "The 1% marketplace fee, used to buy XOXNO.",
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: "XOXNO bought with the 1% marketplace fee, then burned or paid to XOXNO stakers.",
  },
  SupplySideRevenue: {
    [METRIC.CREATOR_FEES]: "Royalties paid to NFT creators.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELROND],
  start: "2024-07-10", // first full day of fees and royalties going through the Accumulator
  methodology,
  breakdownMethodology,
};

export default adapter;
