import * as sdk from '@defillama/sdk';
import { Dependencies, FetchOptions, FetchResultV2 } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import { METRIC } from '../../helpers/metrics';
import { getETHReceived } from '../../helpers/token';
import { getConfig } from '../../helpers/cache';

const PKSTR_TOKEN = '0xc50673edb3a7b94e8cad8a7d4e0cd68864e33edf'

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const commonTokenTreasuryRevenue = options.createBalances();
  const pkstrTokenTreasuryRevenue = options.createBalances();

  const strategies = await getConfig('token-works/strategies', 'https://www.nftstrategy.fun/api/strategies');
  const tokens = new Set<string>(strategies.map((strategy: any) => strategy.tokenContract.toLowerCase()));
  const commonTokens = Array.from(tokens).filter(token => token !== PKSTR_TOKEN)

  // Only the hooks send the swap tax, other ETH comes mostly from selling the NFTs and tokens a strategy holds
  // Latest block, because tokens launched after the run date have no code at its block
  const hooks: string[] = await sdk.api2.abi.multiCall({
    chain: options.chain,
    abi: 'address:hookAddress',
    calls: [...commonTokens, PKSTR_TOKEN],
  });
  const fromSenders = Array.from(new Set(hooks));

  // Get ETH received by common tokens (10% tax on swaps)
  await getETHReceived({
    targets: commonTokens,
    fromSenders,
    balances: commonTokenTreasuryRevenue,
    options
  });

  // Get ETH received by PKSTR token (10% tax on swaps)
  await getETHReceived({
    targets: [PKSTR_TOKEN],
    fromSenders,
    balances: pkstrTokenTreasuryRevenue,
    options
  });
  commonTokenTreasuryRevenue.resizeBy(1.25) // to adjust for 80% fee receieved in contract address
  pkstrTokenTreasuryRevenue.resizeBy(1.25)

  // Total fees = swap tax received by all token contracts
  const dailyFees = options.createBalances();
  dailyFees.addBalances(commonTokenTreasuryRevenue, METRIC.SWAP_FEES);
  dailyFees.addBalances(pkstrTokenTreasuryRevenue, METRIC.SWAP_FEES);


  // PKSTR: 10% of tax goes to token-works treasury (protocol revenue)
  // PKSTR: another 10% of tax goes to token-works investors counted as supply side revenue
  // 10% of the common tokens tax is used to buy and burn $PNKSTR
  const dailyRevenue = pkstrTokenTreasuryRevenue.clone(0.1, "Team");
  dailyRevenue.addBalances(pkstrTokenTreasuryRevenue.clone(0.8), "CryptoPunks")
  const dailyProtocolRevenue = dailyRevenue.clone(1)
  const dailyHoldersRevenue = commonTokenTreasuryRevenue.clone(0.1, METRIC.TOKEN_BUY_BACK)
  dailyRevenue.addBalances(dailyHoldersRevenue)

  // royalty fees(10% of token tax)
  const dailySupplySideRevenue = commonTokenTreasuryRevenue.clone(0.1, METRIC.CREATOR_FEES);
  dailySupplySideRevenue.addBalances(commonTokenTreasuryRevenue.clone(0.8), "Strategy funding")
  dailySupplySideRevenue.addBalances(pkstrTokenTreasuryRevenue.clone(0.1, "FundingWorks NFT holders"))

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  }
}

export default {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: '10% buy/sell tax (higher on buys right after launch) collected from strategy tokens trading from main uni-v4 pools. The ETH a strategy gets from selling the NFTs or tokens it holds is not counted. The tax a strategy pays when it buys back its own token is counted.',
    Revenue: '10% of PKSTR token tax goes to token-works team and 80% is used to buy CryptoPunks for the protocol.',
    ProtocolRevenue: '10% of PKSTR token tax goes to token-works team and 80% is used to buy CryptoPunks for the protocol.',
    SupplySideRevenue: '10% of token tax is distributed to NFT creators as royalties and 10% of the PKSTR tax is gifted to FundingWorks NFT holders.',
    HoldersRevenue: '10% of the common tokens tax is used to buy and burn $PNKSTR',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: '10% token buy/sell tax on all swaps.',
    },
    Revenue: {
      'Team': '10% of the PunkStrategy fees go to the TokenWorks team',
      'CryptoPunks': '80% of the PunkStrategy fees are used to buy CryptoPunks for the protocol',
      [METRIC.TOKEN_BUY_BACK]: '10% of the common token fees are used to buy and burn $PNKSTR.',
    },
    ProtocolRevenue: {
      'Team': '10% of the PunkStrategy fees go to the TokenWorks team',
      'CryptoPunks': '80% of the PunkStrategy fees are used to buy CryptoPunks for the protocol',
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: '10% of the common token fees are used to buy and burn $PNKSTR.',
    },
    SupplySideRevenue: {
      'Strategy funding': '80% of the common token fees go to the token contract to execute its Strategy',
      'FundingWorks NFT holders': '10% of the PunkStrategy fees gifted to FundingWorks NFT holders',
      [METRIC.CREATOR_FEES]: '10% of the common token fees go to the token creator.',
    }
  },
}


// import ADDRESSES from '../../helpers/coreAssets.json';
// import { ethers } from 'ethers';

// const PunkStreategy = '0xfAaad5B731F52cDc9746F2414c823eca9B06E844';
// const TokenWorksHook = '0xe3C63A9813Ac03BE0e8618B627cb8170cfA468c4';
// const UniswapPositionManager = '0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e';

// const UNISWAP_POOL_MANAGER = "0x000000000004444c5dc75cB358380D2e3dE08A90";
// const SWAP_TOPIC = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';

// const ABI = {
//   HookFee: 'event HookFee(bytes32 indexed id, address indexed sender, uint128 feeAmount0, uint128 feeAmount1)',
//   SWAP_EVENT: 'event Swap (bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)',
//   poolKeys: 'function poolKeys(bytes25) view returns(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)',
// }

// function getPoolKey(poolId: string): string {
//   return poolId.slice(0, 52);
// }

// Not using below code because of token-works hook bug
// https://x.com/0xSLK/status/1975602712185114978

// for (const strategy of STRATEGIES) {
//   const tradeFeeLogs = await options.getLogs({
//     target: UNISWAP_POOL_MANAGER,
//     topics: [
//       SWAP_TOPIC,
//       strategy.poolId,
//       ethers.zeroPadValue(strategy.hook, 32)
//     ],
//     eventAbi: ABI.SWAP_EVENT
//   });

//   tradeFeeLogs.forEach((trade: any) => {
//     dailyFees.add(ADDRESSES.ethereum.WETH, trade.amount0)
//   });
// }

// const hook_set = new Set(STRATEGIES.map(strategy => strategy.hook));
// const feeEvents = await options.getLogs({
//   targets: Array.from(hook_set),
//   eventAbi: ABI.HookFee,
//   flatten: true,
// });

// const uniswapV4Pools: {[key: string]: any} = {}
// for (const strategy of STRATEGIES)   {
//   uniswapV4Pools[strategy.poolId] = {
//     currency0: ADDRESSES.null,
//     currency1: strategy.tokenAddress,
//   }
// }

// for (const feeEvent of feeEvents) {
//   const totalFee0 = Math.abs(Number(feeEvent.feeAmount0));
//   const totalFee1 = Math.abs(Number(feeEvent.feeAmount1));
//   // if (totalFee0 > 0) {
//   //   continue;
//   // }
//   dailyFees.add(uniswapV4Pools[feeEvent.id].currency0, totalFee0 * 0.9, METRIC.TOKEN_BUY_BACK);
//   dailyFees.add(uniswapV4Pools[feeEvent.id].currency1, totalFee1 * 0.9, METRIC.TOKEN_BUY_BACK);
//   dailyFees.add(uniswapV4Pools[feeEvent.id].currency0, totalFee0 * 0.1, METRIC.CREATOR_FEES);
//   dailyFees.add(uniswapV4Pools[feeEvent.id].currency1, totalFee1 * 0.1, METRIC.CREATOR_FEES);

//   dailyRevenue.add(uniswapV4Pools[feeEvent.id].currency0, totalFee0 * 0.9, METRIC.TOKEN_BUY_BACK);
//   dailyRevenue.add(uniswapV4Pools[feeEvent.id].currency1, totalFee1 * 0.9, METRIC.TOKEN_BUY_BACK);

//   dailySupplySideRevenue.add(uniswapV4Pools[feeEvent.id].currency0, totalFee0 * 0.1, METRIC.CREATOR_FEES);
//   dailySupplySideRevenue.add(uniswapV4Pools[feeEvent.id].currency1, totalFee1 * 0.1, METRIC.CREATOR_FEES);
// }
