import ADDRESSES from '../../helpers/coreAssets.json'
import fetchURL from "../../utils/fetchURL"
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { getMndeBuybackShare, MNDE_BUYBACK_METHODOLOGY } from "../../helpers/marinade"

interface MarinadeAmounts {
  dailyFees: string;
  dailyUserFees: string;
  dailyRevenue: string;
  dailyProtocolRevenue: string;
  dailySupplySideRevenue: string;
}

const fetch = async ({ createBalances, dateString }: FetchOptions) => {
  // Amounts in SOL lamports
  const amounts: MarinadeAmounts = (await fetchURL('https://stats-api.marinade.finance/v1/integrations/defillama/fees')).native
  const coin = ADDRESSES.solana.SOL
  const dailyFees = createBalances();
  const dailyUserFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();

  dailyFees.add(coin, amounts.dailyFees);
  dailyUserFees.add(coin, amounts.dailyUserFees);
  dailyRevenue.add(coin, amounts.dailyRevenue);
  dailySupplySideRevenue.add(coin, amounts.dailySupplySideRevenue);
  // The stats API books all revenue as protocol revenue, so carve the buyback share out of it
  const buybacks = Number(amounts.dailyRevenue) * getMndeBuybackShare('sam', dateString);
  dailyHoldersRevenue.add(coin, buybacks);
  dailyProtocolRevenue.add(coin, Number(amounts.dailyRevenue) - buybacks);

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2023-07-12', // 2023-07-12T00:00:00Z,
  methodology: {
    // https://docs.llama.fi/list-your-project/other-dashboards/dimensions
    UserFees: 'No Marinade fees in native staking',
    Fees: 'Staking rewards',
    Revenue: 'Validator auction fees Marinade collects on native stake.',
    ProtocolRevenue: 'Validator auction fees retained by the DAO after MNDE buybacks.',
    SupplySideRevenue: 'Staking rewards kept by native stakers after validator auction fees (Fees minus Revenue).',
    HoldersRevenue: MNDE_BUYBACK_METHODOLOGY.sam,
  },
  runAtCurrTime: true,
}
export default adapter
