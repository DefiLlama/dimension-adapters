import { SimpleAdapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

const fetch = async (_options: FetchOptions) => {
  const { contracts } = await httpGet("https://api.gateperps.com/api/v4/dex_futures/usdt/coingecko/contracts");

  let openInterestAtEnd = 0;
  for (const contract of contracts) {
    openInterestAtEnd += Number(contract.open_interest) * Number(contract.index_price);
  }

  if (!openInterestAtEnd)
    throw new Error("No open interest data found");

  return {
    openInterestAtEnd,
  };
};

const adapter: SimpleAdapter = {
  fetch,
  chains: [CHAIN.GATE_LAYER],
  runAtCurrTime: true,
};

export default adapter;
