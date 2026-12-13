import ADDRESSES from '../../helpers/coreAssets.json'
import fetchURL from "../../utils/fetchURL"
import { FetchOptions, SimpleAdapter } from "../../adapters/types"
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
  const amounts: MarinadeAmounts = (await fetchURL('https://stats-api.marinade.finance/v1/integrations/defillama/fees')).select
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
  const buybacks = Number(amounts.dailyRevenue) * getMndeBuybackShare('select', dateString);
  dailyHoldersRevenue.add(coin, buybacks);
  dailyProtocolRevenue.add(coin, Number(amounts.dailyRevenue) - buybacks);

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue: dailyHoldersRevenue,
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
    SupplySideRevenue: 'Staking rewards ditributed to stakers.',
    HoldersRevenue: MNDE_BUYBACK_METHODOLOGY.select,
  }
}
export default adapter
