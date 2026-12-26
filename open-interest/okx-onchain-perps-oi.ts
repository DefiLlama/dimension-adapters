import { SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

// Public Exchange OS market API (OKX Onchain Perps, matched on X Layer TradeZone)
const API = "https://www.okx.com/api/v5/exchangeos/market/open-interest?marketType=PERP";

const fetch = async () => {
  const res = await fetchURL(API);
  if (res.code !== "0") throw new Error(`exchangeos open-interest: ${res.code} ${res.msg}`);

  let openInterestAtEnd = 0;
  for (const { assetId, oiCcy, oiUsd } of res.data) {
    if (Number(oiCcy) === 0) continue;
    if (oiUsd === "") throw new Error(`exchangeos open-interest: no oiUsd for ${assetId}`);
    // one-sided: several markets report an odd number of minimum lots, impossible if long + short were summed
    openInterestAtEnd += Number(oiUsd);
  }

  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  pullHourly: true,
  chains: [CHAIN.XLAYER],
  runAtCurrTime: true,
  methodology: {
    OpenInterest: "USD value of open perpetual positions on OKX Onchain Perps (X Layer Exchange OS), one side of each position, from the public Exchange OS open interest API.",
  },
};

export default adapter;
