import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";
import { FetchOptions } from "../../adapters/types";

interface IDayStats {
  label: string;
  volumeHBAR: string;
  volumeUSD: string;
  poolFeeHBAR: string;
  poolFeeUSD: string;
}

const fetch = async (options: FetchOptions) => {
  // values are returned in cents of USD
  const res: IDayStats[] = await fetchURL('https://api.eta.finance/v1/statistics/volume');
  const dayStats = res.find((item) => item.label === options.dateString);

  // days without swaps have no row, so only a long gap means the API stopped updating
  const lastDayWithSwaps = Date.parse(res[res.length - 1].label) / 1000;
  if (options.startOfDay - lastDayWithSwaps > 7 * 86400) throw new Error(`EtaSwap: API has no data after ${res[res.length - 1].label}`);

  return {
    dailyVolume: Number(dayStats?.volumeUSD ?? 0) / 100,
    dailyFees: Number(dayStats?.poolFeeUSD ?? 0) / 100
  };

};

const adapter: any = {
  start: '2024-03-02',
  fetch,
  chains: [CHAIN.HEDERA],
  methodology: {
    Volume: 'Total token swap volume',
    Fees: 'Total swap fees paid by users',
  }
};

export default adapter;
