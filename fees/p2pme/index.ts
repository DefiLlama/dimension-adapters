import { CHAIN } from "../../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { getP2pmeOrders, P2PME_BUY } from "../../helpers/p2pme";

// Method from https://dune.com/p2pme/latest: per currency, the volume matched between buys and sells (or payments)
// times the spread between the day's average buy and sell price
const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const totals: Record<string, { buy: number, buyFiat: number, sell: number, sellFiat: number }> = {};

  for (const { orderType, currency, amount, fiatAmount } of await getP2pmeOrders(options)) {
    const total = totals[currency] ??= { buy: 0, buyFiat: 0, sell: 0, sellFiat: 0 };
    if (orderType === P2PME_BUY) {
      total.buy += amount;
      total.buyFiat += fiatAmount;
    } else {
      total.sell += amount;
      total.sellFiat += fiatAmount;
    }
  }

  for (const { buy, buyFiat, sell, sellFiat } of Object.values(totals)) {
    if (!buy || !sellFiat) continue;
    const sellPrice = sellFiat / sell;
    dailyFees.addUSDValue(Math.min(buy, sell) * (buyFiat / buy - sellPrice) / sellPrice);
  }

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // the spread needs a full day of matched buys and sells
  fetch,
  adapter: {
    [CHAIN.BASE]: { start: "2025-02-23" },
    [CHAIN.POLYGON]: { start: "2023-07-01" },
  },
  methodology: {
    Fees: "Revenue from the spread between buy and sell prices on the P2P ramping platform.",
    Revenue: "Protocol captures the spread between buyer and seller prices applied to matched volume.",
    ProtocolRevenue: "Protocol captures the spread between buyer and seller prices applied to matched volume.",
  },
};

export default adapter;
