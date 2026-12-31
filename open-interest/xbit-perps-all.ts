import { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import { fetchDay, START } from '../dexs/xbit-perps-all';

const fetch = async (options: FetchOptions) => {
  const { openInterest } = await fetchDay(options.dateString);
  const openInterestAtEnd = options.createBalances();
  openInterestAtEnd.addUSDValue(openInterest.toNumber());
  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 1,
  chains: [CHAIN.OFF_CHAIN],
  fetch,
  start: START,
  methodology: {
    OpenInterest: 'USD open interest of XBIT Perps v3 at 00:00 UTC after the day. Long positions only, so each contract counts once, valued at the snapshot mark price (USD face value for inverse contracts). Perps v3 only for now.',
  },
};

export default adapter;
