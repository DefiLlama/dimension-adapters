// Changes to this adapter's revenue methodology require further approval before merging:
// a Trueo market depends on this data.

import { CHAIN } from '../helpers/chains'
import { FetchOptions } from '../adapters/types'
import { METRIC } from '../helpers/metrics'

const abi = {
  "TokenPurchase": "event TokenPurchase(address indexed buyer, uint256 indexed eth_sold, uint256 indexed tokens_bought)",
  "EthPurchase": "event EthPurchase(address indexed buyer, uint256 indexed tokens_sold, uint256 indexed eth_bought)",
  "NewExchange": 'event NewExchange (address indexed token, address indexed exchange)',
}

const blacklists = [
  '0xa539baaa3aca455c986bb1e25301cef936ce1b65', // bad data on 2020-1014
  '0xd1d038818b0c4d7841e464c806db1fcdb6d6ac5d',
  '0xb86f736a0c50583123c44fc43bf56d9aeee040f8',
  // near-empty pools inflated by flash-loan round trips
  '0x87d80dbd37e551f58680b4217b23af6a752da83f', // BNT
  '0xf7e033ab0f295e1e240f2be18a0650b2d2a1a4c3', // COT
  '0xd2eaa9434b7789bdad7650a32ed5637566e7e705', // UNI-V1
  '0x49c4f9bc14884f6210f28342ced592a633801a8b', // KNC
]

export default {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch: async ({ getLogs, createBalances, }: FetchOptions) => {
        const pairLogs = await getLogs({ eventAbi: abi.NewExchange, target: '0xc0a47dFe034B400B47bDaD5FecDa2621de6c4d95', cacheInCloud: true, fromBlock: 6627917, })
        const pairs = new Set(pairLogs.map(log => log.exchange.toLowerCase()))
        const tokenLogs = await getLogs({ eventAbi: abi.TokenPurchase, parseLog: true, entireLog: true, noTarget: true, })
        const ethLogs = await getLogs({ eventAbi: abi.EthPurchase, parseLog: true, entireLog: true, noTarget: true, })
        const dailyVolume = createBalances()

        tokenLogs.forEach(log => {
          if (!pairs.has(log.source.toLowerCase())) return;
          if (blacklists.includes(log.source.toLowerCase())) return;
          // console.log(log.source.toLowerCase(), Number(log.parsedLog.args.eth_sold) / 1e18)
          dailyVolume.addGasToken(log.parsedLog.args.eth_sold)
        })

        ethLogs.forEach(log => {
          if (!pairs.has(log.source.toLowerCase())) return;
          if (blacklists.includes(log.source.toLowerCase())) return;

          dailyVolume.addGasToken(log.parsedLog.args.eth_bought)
        })

        const dailyFees = dailyVolume.clone(0.3 / 100, METRIC.SWAP_FEES)
        const dailySupplySideRevenue = dailyFees.clone(1, 'Swap Fees To Liquidity Providers')

        return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailySupplySideRevenue, dailyRevenue: 0, dailyProtocolRevenue: 0, dailyHoldersRevenue: 0 }
      },
    },
  },
  methodology: {
    Fees: "User pays 0.3% fees on each swap.",
    UserFees: "User pays 0.3% fees on each swap.",
    Revenue: 'Protocol makes no revenue.',
    ProtocolRevenue: 'Protocol makes no revenue.',
    SupplySideRevenue: 'All fees are distributed to LPs.',
    HoldersRevenue: 'No revenue for UNI holders.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: 'User pays 0.3% fees on each swap.',
    },
    UserFees: {
      [METRIC.SWAP_FEES]: 'User pays 0.3% fees on each swap.',
    },
    SupplySideRevenue: {
      'Swap Fees To Liquidity Providers': 'All swap fees are distributed to LPs.',
    },
  },
}
