import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const EXPLORER_API = "https://beta.perp.travix.finance/api/v1/explorer";
const SUCCESS_CODE = 1;

const queryExplorer = async (path: string) => {
  const response = await fetchURL(`${EXPLORER_API}/${path}`);
  if (response.error !== SUCCESS_CODE) throw new Error(`Travix explorer error ${response.error} on ${path}`);
  return response;
};

const fetch = async (options: FetchOptions) => {
  const { blocks } = await queryExplorer("blocks?limit=1");
  if (Number(blocks[0].time) < options.endTimestamp) throw new Error("Travix explorer has not indexed the full window yet");

  const dailyVolume = options.createBalances();
  let cursor = "";
  let reachedWindowStart = false;

  do {
    const { trades, next_cursor } = await queryExplorer(`trades?limit=100&cursor=${cursor}`);
    for (const trade of trades) {
      const tradeTime = Number(trade.block_time);
      if (tradeTime < options.startTimestamp) reachedWindowStart = true;
      else if (tradeTime < options.endTimestamp) dailyVolume.addUSDValue(Number(trade.notional));
    }
    cursor = next_cursor;
  } while (cursor && !reachedWindowStart);

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.TRAVIX],
  start: "2026-12-12",
  methodology: {
    Volume: "USD notional (price times quantity) of all confirmed perpetual fills on Travix, each fill counted once.",
  },
};

export default adapter;
