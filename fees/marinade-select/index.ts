import ADDRESSES from '../../helpers/coreAssets.json'
import fetchURL from "../../utils/fetchURL"
import { FetchOptions, SimpleAdapter } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"

interface MarinadeAmounts {
  dailyFees: string;
  dailyUserFees: string;
  dailyRevenue: string;
  dailyProtocolRevenue: string;
  dailySupplySideRevenue: string;
}

const fetch = async ({ createBalances }: FetchOptions) => {
  // Amounts in SOL lamports
  const amounts: MarinadeAmounts = (await fetchURL('https://stats-api.marinade.finance/v1/integrations/defillama/fees')).select
  const coin = ADDRESSES.solana.SOL
  const dailyFees = createBalances();
  const dailyUserFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  dailyFees.add(coin, amounts.dailyFees);
  dailyUserFees.add(coin, amounts.dailyUserFees);
  dailyRevenue.add(coin, amounts.dailyRevenue);
  dailyProtocolRevenue.add(coin, amounts.dailyProtocolRevenue);
  dailySupplySideRevenue.add(coin, amounts.dailySupplySideRevenue);

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue: 0, // Select fee split sends 100% to the DAO (validator-bonds prepare-institutional-distribution.yml DAO_FEE_SPLIT_SHARE_BPS 10000)
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.SOLANA]: {
      fetch,
      start: '2025-05-21',
    },
  },
  runAtCurrTime: true,
  methodology: {
    // https://docs.llama.fi/list-your-project/other-dashboards/dimensions
    UserFees: 'Users paid fees to Marinade in Select program.',
    Fees: 'Staking rewards from Solana validators.',
    Revenue: 'Validator bond fees Marinade collects under Select agreements.',
    ProtocolRevenue: 'Validator bond fees retained by the DAO under Select agreements.',
    SupplySideRevenue: 'Staking rewards distributed to stakers.',
    HoldersRevenue: 'MNDE buybacks took 50% of revenue from 2025-09-05 to 2025-12-27; none since, as the Select fee split sends all revenue to the DAO.',
  }
}
export default adapter
