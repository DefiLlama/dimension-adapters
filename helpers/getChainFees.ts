import { getTimestampAtStartOfDayUTC, getTimestampAtStartOfPreviousDayUTC } from '../utils/date';
import { httpGet } from '../utils/fetchURL';
import { queryAllium } from '../helpers/allium';
import { queryChainTransactions, TX_FEE_WEI } from './indexer';
import { Balances } from '@defillama/sdk';
import { Dependencies, FetchOptions, ProtocolType, SimpleAdapter } from '../adapters/types';
import { CHAIN } from './chains';
import { METRIC } from './metrics';

interface ChainMapping {
  [key: string]: string;
}

export const chainMap: ChainMapping = {
  [CHAIN.ETHEREUM]: 'ethereum',
  [CHAIN.BASE]: 'base',
  [CHAIN.OPTIMISM]: 'optimism',
  [CHAIN.SCROLL]: 'scroll',
  [CHAIN.ARBITRUM]: 'arbitrum',
  [CHAIN.POLYGON]: 'polygon',
  [CHAIN.BLAST]: 'blast',
  [CHAIN.CELO]: 'celo',
  [CHAIN.CORE]: 'core',
  [CHAIN.MANTLE]: 'mantle',
  [CHAIN.SEI]: 'sei',
  [CHAIN.RIPPLE]: 'ripple',
  [CHAIN.RONIN]: 'ronin',
  [CHAIN.FRAXTAL]: 'fraxtal',
  [CHAIN.METIS]: 'metis',
  [CHAIN.UNICHAIN]: 'unichain',
  [CHAIN.MODE]: 'mode',
  [CHAIN.XDC]: 'xdc_network',
  [CHAIN.FANTOM]: 'fantom',
};

// Chains read from our own indexer instead of Allium
const INDEXER_CHAINS = new Set<string>([CHAIN.BSC, CHAIN.BERACHAIN, CHAIN.SONIC, CHAIN.LINEA, CHAIN.XLAYER]);

export const fetchTransactionFees = async (options: FetchOptions): Promise<Balances> => {
  if (INDEXER_CHAINS.has(options.chain)) {
    const { fees_wei } = await queryChainTransactions(options, `toString(sum(${TX_FEE_WEI})) AS fees_wei`);
    const dailyFees = options.createBalances();
    dailyFees.addGasToken(fees_wei, METRIC.TRANSACTION_GAS_FEES);
    return dailyFees;
  }

  const chainKey = chainMap[options.chain];
  if (!chainKey) {
    throw new Error('[Pull fees transactions] Chain not supported: ' + options.chain);
  }

  const query = `
    SELECT 
      SUM(gas_price * receipt_gas_used) AS tx_fees
    FROM ${chainKey}.raw.transactions
    WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
    AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
  `;

  const dailyFees = options.createBalances();
  const res = await queryAllium(query);
  // SUM over no rows is NULL: Allium has not indexed this window (lag or a stalled chain feed), never a real zero
  if (res[0]?.tx_fees == null) {
    throw new Error(`[Pull fees transactions] Allium ${chainKey}.raw.transactions has no rows in the window`);
  }
  dailyFees.addGasToken(res[0].tx_fees, METRIC.TRANSACTION_GAS_FEES);
  return dailyFees;
};

export function fetchChainTransactionFeesExport({ chain, start }: { chain: CHAIN, start?: any }): SimpleAdapter {
  return {
    adapter: {
      [chain]: {
        fetch: async (options: FetchOptions) => {
          const transactionFees = await fetchTransactionFees(options)
          return {
            dailyFees: transactionFees,
            dailyRevenue: transactionFees,
          }
        },
        start,
      },
    },
    ...(INDEXER_CHAINS.has(chain)
      ? { version: 2, pullHourly: true }
      : { version: 1, dependencies: [Dependencies.ALLIUM], isExpensiveAdapter: true }),
    protocolType: ProtocolType.CHAIN,
  }
}

export const chainAdapter = (adapterKey: string, assetID: string, startTime: number) => {
  const fetch = async (options: FetchOptions) => {
    const today = new Date(getTimestampAtStartOfDayUTC(options.toTimestamp) * 1000).toISOString()
    const yesterday = new Date(getTimestampAtStartOfPreviousDayUTC(options.toTimestamp) * 1000).toISOString()
    const dailyFees = await getOneDayFees(assetID, yesterday, today);
    return { dailyFees };
  };

  return {
    [adapterKey]: {
      fetch,
      start: startTime
    }
  }
};

export const getOneDayFees = async (assetID: string, startDate: string, endDate: string) => {
  const result = await httpGet(`https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=${assetID}&metrics=FeeTotNtv&start_time=${startDate}&end_time=${endDate}&frequency=1d`);
  if (!result.data[0]) {
    throw new Error(`Failed to fetch CoinMetrics data for ${assetID} on ${endDate}`);
  }

  return parseFloat(result.data[1]['FeeTotNtv']);
}
