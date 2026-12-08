import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getCurveTrades } from "../fees/starkpad";

// Bonding-curve volume only. After graduation a token trades in an Ekubo pool, and that volume is Ekubo's.
const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  for (const t of await getCurveTrades(options)) {
    // gross of fees, one side: a buy counts what the trader paid, a sell counts the curve's gross output
    dailyVolume.add(t.quote, t.isBuy ? t.quoteAmount : t.curveQuote);
  }
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-10-16",
  fetch,
  methodology: {
    Volume: "STRK value of every buy and sell on STARKPad bonding curves, fees included, read from the pad's Trade events. Excludes trading in the Ekubo pool a token graduates into.",
  },
};

export default adapter;
