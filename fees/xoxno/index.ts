import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { fetchXoxnoTotals, xoxnoNumber } from "../../helpers/xoxno";

const MARKETPLACE_FEES = "NFT Marketplace Fees";
const MARKETPLACE_FEES_TO_PROTOCOL = "NFT Marketplace Fees To Protocol";

// The marketplace keeps 1% of every sale, unchanged since February 2022. The export
// applies it to the USD price of each sale at sale time.
const fetch = async (options: FetchOptions) => {
  const data = await fetchXoxnoTotals(
    "/integrations/marketplace/multiversx/totals",
    options,
  );
  const fees = xoxnoNumber(data.feesUsd);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.addUSDValue(fees, MARKETPLACE_FEES);
  dailyRevenue.addUSDValue(fees, MARKETPLACE_FEES_TO_PROTOCOL);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
};

const methodology = {
  Fees: "1% of every NFT sale on the XOXNO marketplace on MultiversX, valued in USD at sale time. Creator royalties are not included.",
  Revenue: "All marketplace fees go to XOXNO.",
  ProtocolRevenue: "All marketplace fees go to XOXNO.",
};

const breakdownMethodology = {
  Fees: { [MARKETPLACE_FEES]: "1% of the price of every NFT sale." },
  Revenue: {
    [MARKETPLACE_FEES_TO_PROTOCOL]: "Marketplace fees kept by XOXNO.",
  },
  ProtocolRevenue: {
    [MARKETPLACE_FEES_TO_PROTOCOL]: "Marketplace fees kept by XOXNO.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELROND],
  start: "2022-02-01",
  methodology,
  breakdownMethodology,
};

export default adapter;
