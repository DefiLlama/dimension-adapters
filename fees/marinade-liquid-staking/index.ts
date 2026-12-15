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
  const amounts: MarinadeAmounts = (await fetchURL('https://stats-api.marinade.finance/v1/integrations/defillama/fees')).liquid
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
  start: '2023-07-12', // 2023-07-12T00:00:00Z
  runAtCurrTime: true,
  methodology: {
    // https://docs.llama.fi/list-your-project/other-dashboards/dimensions
    UserFees: 'Validator auction fees paid by validators bidding for mSOL stake.',
    Fees: 'Staking rewards',
    Revenue: 'Validator auction fees Marinade collects on mSOL stake.',
    ProtocolRevenue: 'Validator auction fees retained by the DAO after MNDE buybacks.',
    SupplySideRevenue: 'Staking rewards paid out to mSOL holders.',
    HoldersRevenue: SAM_HOLDERS_REVENUE_METHODOLOGY,
  },
}
export default adapter
