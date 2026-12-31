import { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import { httpGet } from '../utils/fetchURL';

// Blackboard (https://blackboard.fi) daily totals of the fills placed under its Aster builder code
// (builder 0xecd0674915473b0f2d9061dc6a004f18e29a882e), aggregated by Blackboard's API from Aster's
// Futures V3 builder userTrades feed (https://asterdex.github.io/aster-api-website/futures-v3/account%26trades/#get-builder-trades-user_data).
// Volume is the taker share only (fills whose side equals the aggressor side); fees are charged on maker and taker fills.
const DAILY_API = 'https://api.blackboard.exchange/api/public/aster-builder/daily';

// Aster's USD settlement assets (quote assets in https://fapi.asterdex.com/fapi/v3/exchangeInfo). Any other asset throws.
const USD_ASSETS = new Set(['USDT', 'USD1', 'U', 'USDC']);

const BUILDER_FEES = 'Aster Builder Fees';
const BUILDER_FEES_TO_BLACKBOARD = 'Aster Builder Fees To Blackboard';

function usdAmount(amounts: Record<string, string>) {
  let total = 0;
  for (const [asset, amount] of Object.entries(amounts)) {
    if (!USD_ASSETS.has(asset)) throw new Error(`Blackboard Aster: unpriced asset ${asset}`);
    total += Number(amount);
  }
  return total;
}

async function fetch(options: FetchOptions) {
  const data = await httpGet(`${DAILY_API}?date=${options.dateString}`);
  if (!data?.complete) throw new Error(`Blackboard Aster: ${options.dateString} is not complete yet`);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const builderFees = usdAmount(data.builderFeesByAsset);
  dailyVolume.addUSDValue(usdAmount(data.takerVolumeByQuoteAsset));
  dailyFees.addUSDValue(builderFees, BUILDER_FEES);
  dailyRevenue.addUSDValue(builderFees, BUILDER_FEES_TO_BLACKBOARD);

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
}

const revenueBreakdown = {
  [BUILDER_FEES_TO_BLACKBOARD]: 'Builder fees on Aster Futures fills placed through Blackboard, received by Blackboard before any referral or partner rebates.',
};

const adapter: SimpleAdapter = {
  version: 1,
  chains: [CHAIN.ASTER],
  // first UTC day with fills under the builder code
  start: '2026-08-15',
  fetch,
  doublecounted: true,
  methodology: {
    Volume: 'Notional of taker fills on Aster Futures placed through Blackboard, counted from its builder code on the UTC trade date; fills where the Blackboard user was the maker are excluded, as are users in Aster privacy mode, who are absent from the builder feed.',
    Fees: 'Aster builder code fees paid by users on Aster Futures trades placed through Blackboard (maker and taker fills); excludes Aster\'s own trading fees and users in Aster privacy mode.',
    Revenue: 'Builder code fees received by Blackboard, before any referral or partner rebates.',
    ProtocolRevenue: 'Builder code fees received by Blackboard, before any referral or partner rebates.',
  },
  breakdownMethodology: {
    Fees: { [BUILDER_FEES]: 'Builder fee charged on each Aster Futures fill placed through Blackboard.' },
    Revenue: revenueBreakdown,
    ProtocolRevenue: revenueBreakdown,
  },
};

export default adapter;
