import { FetchOptions, FetchResultV2, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';

// A Safe, which logs every ETH transfer it receives
const FEE_WALLET = '0x79e298e86ddcca138fccc4687d0a4168a6f2dce6';

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  const received = await options.getLogs({ target: FEE_WALLET, eventAbi: 'event SafeReceived(address indexed sender, uint256 value)' });
  received.forEach((log) => dailyFees.addGasToken(log.value));
  
  return {
    dailyFees: dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.KATANA],
  start: '2025-10-16',
  methodology: {
    Fees: 'Tokens launching fees paid by users.',
    Revenue: 'Tokens launching fees paid by users.',
    ProtocolRevenue: 'Tokens launching fees paid by users.',
  },
};

export default adapter;
