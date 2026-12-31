import { FetchOptions, FetchResultV2 } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains'
import { httpPost } from "../../utils/fetchURL"
import { METRIC } from '../../helpers/metrics';
import { sleep } from '../../utils/utils';

const DEDUST_API = 'https://mainnet.api.dedust.io/v4/api/get_pools';

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  let offset = 0;

  while (true) {
    const apiResponse = await httpPost(DEDUST_API, {
      offset,
      limit: 100,
      sort_by: "volume_24h",
      sort_direction: "desc",
      filter_by_type: ["cpmm_v2", "stable", "cpmm_v1"]
    });
    let lastVolume = 0;
    for (const poolRow of apiResponse.pool_rows) {
      for (const pool of poolRow.pools) {
        const fees = Number(pool.fees_24h_usd);
        if (!Number.isFinite(fees) || fees < 0) throw new Error(`DeDust: invalid swap fees for ${pool.address}`);
        if (fees === 0) continue;

        const lpFee = Number(pool.lp_fee);
        const protocolFee = Number(pool.protocol_fee);
        const creatorFee = Number(pool.creator_fee ?? 0);
        const totalFee = lpFee + protocolFee + creatorFee;
        if (totalFee === 0 || ![lpFee, protocolFee, creatorFee].every(fee => Number.isFinite(fee) && fee >= 0)) {
          throw new Error(`DeDust: invalid fee split for ${pool.address}`);
        }

        dailyFees.addUSDValue(fees, METRIC.SWAP_FEES);
        dailyRevenue.addUSDValue(fees * protocolFee / totalFee, METRIC.PROTOCOL_FEES);
        dailySupplySideRevenue.addUSDValue(fees * lpFee / totalFee, METRIC.LP_FEES);
        dailySupplySideRevenue.addUSDValue(fees * creatorFee / totalFee, METRIC.CREATOR_FEES);
      }
      lastVolume = Number(poolRow.volume_24h_usd);
    }
    if (lastVolume < 1) break;
    const totalPools = apiResponse.total_count;
    offset += 100;
    if (offset >= totalPools) break;
    await sleep(3000);
  }

  return {
    dailyUserFees: dailyFees,
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
  }
}

const methodology = {
  Fees: "Swap fees paid by traders, at the rate configured for each pool.",
  UserFees: "Swap fees paid by traders.",
  Revenue: "The protocol's share of pool swap fees.",
  SupplySideRevenue: "Swap fees paid to liquidity providers and pool creators.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees charged by each pool."
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "Swap fees allocated to the protocol by each pool."
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Swap fees earned by liquidity providers.",
    [METRIC.CREATOR_FEES]: "Swap fees earned by CPMM v2 pool creators."
  }
}

export default {
  version: 2,
  pullHourly: false, // The pool API returns rolling 24-hour totals.
  chains: [CHAIN.TON],
  fetch,
  methodology,
  breakdownMethodology,
  runAtCurrTime: true,
}
