import ADDRESSES from '../../helpers/coreAssets.json'
import fetchURL from "../../utils/fetchURL"
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { SAM_HOLDERS_REVENUE_METHODOLOGY, SAM_MNDE_BUYBACK_SHARE } from "../../helpers/marinade"

interface MarinadeAmounts {
  dailyFees: string;
  dailyUserFees: string;
  dailyRevenue: string;
  dailyProtocolRevenue: string;
  dailySupplySideRevenue: string;
}

const fetch = async ({ createBalances }: FetchOptions) => {
  // Amounts in SOL lamports
  const amounts: MarinadeAmounts = (await fetchURL('https://stats-api.marinade.finance/v1/integrations/defillama/fees')).native
  const coin = ADDRESSES.solana.SOL
  const dailyFees = createBalances();
  const dailyUserFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  dailyFees.add(coin, amounts.dailyFees);
  dailyUserFees.add(coin, amounts.dailyUserFees);
  dailyRevenue.add(coin, amounts.dailyRevenue);
  dailySupplySideRevenue.add(coin, amounts.dailySupplySideRevenue);

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(1 - SAM_MNDE_BUYBACK_SHARE),
    dailySupplySideRevenue,
    dailyHoldersRevenue: dailyRevenue.clone(SAM_MNDE_BUYBACK_SHARE),
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2023-07-12', // 2023-07-12T00:00:00Z,
  methodology: {
    // https://docs.llama.fi/list-your-project/other-dashboards/dimensions
    UserFees: 'Validator auction fees paid by validators bidding for native stake.',
    Fees: 'Staking rewards',
    Revenue: 'Validator auction fees Marinade collects on native stake.',
    ProtocolRevenue: 'Validator auction fees retained by the DAO after MNDE buybacks.',
    SupplySideRevenue: 'Staking rewards kept by native stakers after validator auction fees (Fees minus Revenue).',
    HoldersRevenue: SAM_HOLDERS_REVENUE_METHODOLOGY,
  },
  runAtCurrTime: true,
}
export default adapter
