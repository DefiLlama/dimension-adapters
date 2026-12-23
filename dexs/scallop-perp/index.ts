import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryEventsInWindow } from "../../helpers/sui";

const ORDER_FILLED_EVENT = "0xdd2794f696b4ee8616b8787c1ed2ef1d42c0efde912dc30cbae8a90fa25fc50a::position::OrderFilledEvent";

// Every trading::SymbolMarket sets size_decimal = 9, whatever the coin's own decimals
const SIZE_DECIMALS = 9;
const PRICE_DECIMALS = 9;

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const fills = await queryEventsInWindow(ORDER_FILLED_EVENT, options);

  for (const { filled_size, filled_price } of fills)
    dailyVolume.addUSDValue((Number(filled_size) / 10 ** SIZE_DECIMALS) * (Number(filled_price) / 10 ** PRICE_DECIMALS));

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUI],
  start: "2026-12-17",
  methodology: {
    Volume: "USD value of every trade filled on Scallop Perp. Traders trade against the liquidity pool, so each trade is counted once. Excludes liquidations.",
  },
};

export default adapter;
