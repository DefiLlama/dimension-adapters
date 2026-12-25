import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

const api_fee = "https://api.ref.finance/get-total-fee"
const api_revenue = "https://api.ref.finance/get-total-revenue"

// Rhea's API has no timestamp and repeats this exact value while its cross-chain stats are frozen
const FROZEN_FEES = 4.318577172098854;

const fetch = async (options: FetchOptions) => {
  const fee_result = await httpGet(api_fee);
  const revenue_result = await httpGet(api_revenue);

  const dailyFees = fee_result?.fee_data?.cross_chain_fee;
  const dailyRevenue = revenue_result?.revenue_data?.cross_chain_revenue;
  if (dailyFees == null || dailyRevenue == null)
    throw new Error(`rhea-cross-chain: unexpected API response ${JSON.stringify({ fee_result, revenue_result })}`);
  if (Number(dailyFees) === FROZEN_FEES) throw new Error('rhea-cross-chain: the API is still returning its frozen 24h fees');

  return { dailyFees, dailyRevenue }
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  chains: [CHAIN.NEAR],
  start: '2026-01-12',
  runAtCurrTime: true,
};

export default adapter;
