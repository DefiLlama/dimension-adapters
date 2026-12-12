import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";

// On Phoenix, GLT trades only in one market (ECiA4FtQRaTR5vSF5hZKyni7bSvGr3HsmRWvvMPMhsRW, 0 bps taker fee),
// where from 2026-11-22 a fixed set of wallets fills each other at the minimum price: not user volume
const WASH_MINT = 'CZFFYEdNzVUfcXMT4QUFpHfppMxwQpbpxcaNt69J3i5c';

const fetch = async (options: FetchOptions) => {
  const data = await queryAllium(`
    SELECT
      COALESCE(SUM(usd_amount), 0) AS daily_volume
    FROM solana.dex.trades
    WHERE project = 'phoenix'
      AND token_bought_mint IS DISTINCT FROM '${WASH_MINT}'
      AND token_sold_mint IS DISTINCT FROM '${WASH_MINT}'
      AND block_timestamp >= TO_TIMESTAMP_NTZ('${options.startTimestamp}')
      AND block_timestamp < TO_TIMESTAMP_NTZ('${options.endTimestamp}')
  `);

  return {
    dailyVolume: data[0].daily_volume,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2023-02-27',
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology: {
    Volume: "Trading volume from Phoenix orderbook fills on Solana, sourced from Allium's solana.dex.trades. Fills of GLT, traded since 2026-11-22 only between a fixed set of wallets at the minimum price, are excluded as wash trading.",
  },
};

export default adapter;
