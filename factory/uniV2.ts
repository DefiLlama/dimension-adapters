import * as sdk from "@defillama/sdk";
import type { Balances } from "@defillama/sdk";
import { encodeBytes32String } from "ethers";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { getUniV2LogAdapter, uniV2Exports } from "../helpers/uniswap";
import { univ2Adapter2 } from "../helpers/getUniSubgraphVolume";
import { addTokensReceived } from "../helpers/token";
import { getLogsSplitAtCap } from "../helpers/logs";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { createFactoryExports } from "./registry";

const velodromeSwapEvent = 'event Swap(address indexed sender, address indexed to, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out)'
const echodexSwapEvent = 'event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to, uint256 amountTokenFee, uint256 amountTokenReward)'
const zealousSwapEvent = 'event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to, bool isDiscountEligible)'

// customLogic hooks: report volume only where the gross fee cannot be measured
const volumeOnly = ({ dailyVolume }: any) => ({ dailyVolume })

const swapFeeLabel = 'Token Swap Fees'
const swapFeeMethodology = 'Trading fees paid by users on tracked swaps.'

const grossSwapFeesOnly = ({ dailyVolume, dailyFees }: { dailyVolume: Balances, dailyFees: Balances }) => ({
  dailyVolume,
  dailyFees: dailyFees.clone(1, swapFeeLabel),
})

// DemaxFactory.CONFIG(); the platform charges SWAP_FEE_PERCENT bps on each hop: https://github.com/burgerswap-org/burgerswap-core/blob/f00a7d58380f9895eb441e92baa64e95614b448f/contracts/demaxPlatform.sol#L360-L391
const burgerSwapConfig = '0xE7F6824706aEee33542088eb2fdd2D69e37455B6'

const burgerSwapFees = async ({ dailyVolume, fetchOptions }: { dailyVolume: Balances, fetchOptions: FetchOptions }) => {
  const feeBps = await fetchOptions.api.call({
    target: burgerSwapConfig,
    abi: 'function getConfigValue(bytes32) view returns (uint256)',
    params: [encodeBytes32String('SWAP_FEE_PERCENT')],
  })
  return { dailyVolume, dailyFees: dailyVolume.clone(Number(feeBps) / 10000, swapFeeLabel) }
}

// GT3: fees are collected by each pair's fees() contract; 85% to token holders, 15% to the protocol
const gt3CustomLogic = async ({ dailyVolume, filteredPairs, fetchOptions }: any) => {
  const filteredPairIds = Object.keys(filteredPairs)
  const feeContracts = await fetchOptions.api.multiCall({ abi: 'address:fees', calls: filteredPairIds })

  const dailyHoldersRevenue = await addTokensReceived({ options: fetchOptions, targets: feeContracts, skipIndexer: true })
  const dailyRevenue = dailyHoldersRevenue.clone(1 / 0.85)
  const dailyProtocolRevenue = dailyRevenue.clone(0.15)

  return { dailyVolume, dailyProtocolRevenue, dailyHoldersRevenue, dailyRevenue, dailyFees: dailyRevenue }
}

const QOMSWAP_FACTORY = '0x35e759b084d97919138Ac8CbC8182fE68dcf69c3'
const qomswapFees = async ({ dailyVolume, dailyFees, fetchOptions }: { dailyVolume: Balances, dailyFees: Balances, fetchOptions: FetchOptions }) => {
  // Uniswap V2 fee switch: one sixth of swap fees (0.05% of volume) goes to the protocol
  // when enabled; otherwise all fees stay with liquidity providers.
  const feeTo = await fetchOptions.api.call({ target: QOMSWAP_FACTORY, abi: 'address:feeTo' })
  const protocolShare = String(feeTo).toLowerCase() === '0x0000000000000000000000000000000000000000' ? 0 : 1 / 6
  return {
    dailyVolume,
    dailyFees: dailyFees.clone(1, 'Token Swap Fees'),
    dailyUserFees: dailyFees.clone(1, 'Token Swap Fees'),
    dailyRevenue: dailyFees.clone(protocolShare, 'Protocol Fees'),
    dailyProtocolRevenue: dailyFees.clone(protocolShare, 'Protocol Fees'),
    dailyHoldersRevenue: dailyFees.clone(0, 'Protocol Fees'),
    dailySupplySideRevenue: dailyFees.clone(1 - protocolShare, 'LP Fees'),
  }
}

const configs: Record<string, Record<string, any>> = {
  "qomswap": {
    // Factory from the QomSwap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js, entry 'qomswap-qomx')
    // scanLogsByTopic off: the getLogs override below needs targets and scans by Swap topic itself
    [CHAIN.QOM_CHAIN]: { factory: QOMSWAP_FACTORY, start: '2026-11-24', fees: 0.003, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0, allowReadPairs: true, noStablePairs: true, scanLogsByTopic: false, customLogic: qomswapFees },
  },
  "blotswap-v2": {
    // Factory: https://blot.wtf/docs/contracts, fee split: https://blot.wtf/docs/fees
    [CHAIN.INK]: { factory: '0x3644DeFa41A60a8DC4DeE8e317138E2446A54cCd', start: '2026-02-18', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6, holdersRevenueRatio: 0, allowReadPairs: true, noStablePairs: true },
  },
  'gerbami-v2': {
    [CHAIN.HYPERLIQUID]: { factory: '0xdf26F34f6908d534fBFD5933167adf538Db5087B', start: '2026-11-25', allowReadPairs: true, noStablePairs: true, minUSDValue: 0, customLogic: volumeOnly },
  },
  "punkswap": {
    // Factory from the PunkSwap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); pair source unverified, PancakeSwap V2 bytecode
    // 0.25% swap fee measured from swap reserves; _mintFee mints 8/25 of fee growth to feeTo (team EOA), measured from feeTo LP mints (checked 2026-12-06)
    [CHAIN.SCROLL]: { factory: '0x5640113EA7F369E6DAFbe54cBb1406E5BF153E90', start: '2023-10-11', fees: 0.0025, userFeesRatio: 1, revenueRatio: 8 / 25, protocolRevenueRatio: 8 / 25, holdersRevenueRatio: 0, noStablePairs: true },
    // useSyncReserves: opBNB and Shibarium public RPCs keep recent state only, so pool balances at a past block cannot be read
    [CHAIN.OP_BNB]: { factory: '0x5640113EA7F369E6DAFbe54cBb1406E5BF153E90', start: '2023-09-13', fees: 0.0025, userFeesRatio: 1, revenueRatio: 8 / 25, protocolRevenueRatio: 8 / 25, holdersRevenueRatio: 0, useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
    [CHAIN.SHIBARIUM]: { factory: '0x5640113EA7F369E6DAFbe54cBb1406E5BF153E90', start: '2023-08-24', fees: 0.0025, userFeesRatio: 1, revenueRatio: 8 / 25, protocolRevenueRatio: 8 / 25, holdersRevenueRatio: 0, useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
  },
  "swapfish": {
    // Factory from the SwapFish TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); verified UniswapV2Pair on Sourcify: swapFee 17/10000, _mintFee mints 2/5 of fee growth to feeTo
    // every pair at 17 and feeTo non-zero on both chains since launch (checked 2026-12-06)
    [CHAIN.ARBITRUM]: { factory: '0x71539D09D3890195dDa87A6198B98B75211b72F3', start: '2022-11-07', fees: 0.0017, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.4, holdersRevenueRatio: 0 },
    [CHAIN.BSC]: { factory: '0x71539D09D3890195dDa87A6198B98B75211b72F3', start: '2022-12-26', fees: 0.0017, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.4, holdersRevenueRatio: 0 },
  },
  "hebeswap": {
    // Factory from the HebeSwap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); verified HebeswapV2Factory/Pair on ETC Blockscout:
    // 997/1000 swap fee, _mintFee (rootK * 2) mints 1/3 of fee growth to feeTo, non-zero since deploy (checked 2026-12-06)
    // start: launch-day pools held test liquidity only; first funded pool (WETC/HEBE) on 2022-01-07
    // useSyncReserves: public ETC RPCs are pruned, so pool balances at a past block cannot be read
    [CHAIN.ETHEREUM_CLASSIC]: { factory: '0x09fafa5eecbc11C3e5d30369e51B7D9aab2f3F53', start: '2022-01-07', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 3, holdersRevenueRatio: 0, useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
  },
  "spaceswap": {
    // Factory from the SpaceSwap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js)
    // Standard Uniswap V2 on Flare, deployed block 76167370 (2026-12-05 20:58:58 UTC). feeTo takes 1/6 of the 0.30% swap fee.
    [CHAIN.FLARE]: { factory: '0xa920d30743393Ea820f7fdB0399e57dB43B7B19B', start: '2026-12-05T20:58:58Z', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6, holdersRevenueRatio: 0, allowReadPairs: true, noStablePairs: true },
  },
  "cubiswap": {
    // Factory from the CUBISwap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); pair source unverified, opBNB public RPCs keep recent state only
    // 0.30% swap fee measured from swap reserves; _mintFee mints 1/3 of fee growth to feeTo (EOA 0x0Db21fEbE700675b515F2bcF12b3bD90bbAf8Ae6), measured from feeTo LP mints (checked 2026-12-06)
    [CHAIN.OP_BNB]: { factory: '0xE6c8488a3078f474D0B75E4ac06a369e3Fb39d76', start: '2023-08-17', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 3, holdersRevenueRatio: 0, useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
  },
  "manaswap": {
    // Factory from the ManaSwap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js)
    // volume only: factory and pair source unverified on Sourcify, Etherscan v2, and Hyperscan
    [CHAIN.HYPERLIQUID]: { factory: '0x46BC787Bf21D9178f2dEbAD939e76c7E9Dd0A392', customLogic: volumeOnly },
  },
  "kwikswap": {
    // Factories from the Kwikswap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); verified KwikswapV1Factory/Pair on Sourcify (3/1000 swap fee, 1/6 protocol share when feeTo is set)
    [CHAIN.ETHEREUM]: { factory: '0xdD9EFCbDf9f422e2fc159eFe77aDD3730d48056d', start: '2020-12-19', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
    [CHAIN.POLYGON]: { factory: '0x0B29D7a989D6647E4A56eE9899DaF7535FF9620c', start: '2021-11-18', fees: 0.003, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
    [CHAIN.BSC]: { factory: '0x64eBD6CaCece790e9C4DDeA1a24952Ddb2715279', start: '2021-05-05', fees: 0.003, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "ezkalibur": {
    // Factory from the ezkalibur TVL adapter (DefiLlama-Adapters registries/uniswapV2.js), deployed block 4127121 (2023-05-22)
    // Verified EZKaliburFactory on zkSync explorer: per-pair, per-direction token0FeePercent/token1FeePercent (0.05% to 2%) with no fee event -> volume only
    [CHAIN.ERA]: { factory: '0x15C664A62086c06D43E75BB3fddED93008B8cE63', start: '2023-05-22', customLogic: volumeOnly },
  },
  "bamboodefi": {
    // Factories from the bamboodefi TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); verified on Sourcify (Ethereum/BSC/Polygon)
    // Per-pair fee() out of 1000 and _mintFee 2/6 (1/3) protocol share with feeTo non-zero on all chains (checked 2026-12-01)
    // Ethereum has 5 pairs at 0.3% and 2 pairs (WBTC/WETH, DAI/USDT) at 0.1% -> volume only; BSC (46/46) and Polygon (23/23) are uniformly 0.3%
    [CHAIN.ETHEREUM]: { factory: '0x3823Ac41b77e51bf0E6536CE465479cBdedcaEa9', start: '2021-02-02', customLogic: volumeOnly },
    [CHAIN.BSC]: { factory: '0xFC2604a3BCB3BA6016003806A288E7aBF75c8Aa3', start: '2021-07-14', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 3 },
    [CHAIN.POLYGON]: { factory: '0x25cc30af6b2957b0ed7ceca026fc204fdbe04e59', start: '2021-11-24', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 3 },
  },
  "spacefi-scroll": {
    // Factory from the spacefi-scroll TVL adapter (DefiLlama-Adapters registries/uniswapV2.js), deployed block 25648 (2023-10-12)
    // volume only: factory and pair source unverified on Sourcify and Scroll Blockscout
    [CHAIN.SCROLL]: { factory: '0x6cC370Ed99f1C11e7AC439F845d0BA6aed55cf50', start: '2023-10-12', customLogic: volumeOnly },
  },
  "andromeada": {
    // Factory from the andromeada TVL adapter (DefiLlama-Adapters registries/uniswapV2.js), deployed block 3327406 (2023-08-31)
    // Verified BaseV1Pair on Sourcify (chainId 8453): fixed 1/10000 (0.01%) swap fee on both stable and volatile pools, 100% accrued to LPs via BaseV1Fees
    [CHAIN.BASE]: { factory: '0xB9e611CaD79f350929C8E36cAbbe5D2Ce9502D51', start: '2023-08-31', fees: 0.0001, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "pyreswap": {
    // Factories from the PyreSwap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); verified PyreswapPair on Etherscan (BSC/Avax) and identical runtime bytecode on Fantom
    // 70/10000 (0.7%) swap fee and _mintFee 35/(35+35) = 50% protocol share; feeTo non-zero on all 3 chains (checked 2026-12-01)
    [CHAIN.BSC]: { factory: '0x045d720873f0260e23da812501a7c5930e510aa4', start: '2023-12-12', fees: 0.007, userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0.5 },
    [CHAIN.AVAX]: { factory: '0x045d720873f0260e23da812501a7c5930e510aa4', fees: 0.007, userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0.5 },
    [CHAIN.FANTOM]: { factory: '0x045d720873f0260e23da812501a7c5930e510aa4', fees: 0.007, userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0.5 },
  },
  "starswap": {
    // Factory from the starswap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js), deployed block 1349597 (2022-07-01)
    // volume only: factory and pair source unverified on Sourcify and Astar Blockscout
    [CHAIN.ASTAR]: { factory: '0x0b657e81a0C3E903cbe1228579fBd49AC5D81Ac1', start: '2022-07-01', customLogic: volumeOnly },
  },
  "foodcourt": {
    // Factory from the foodcourt TVL adapter (DefiLlama-Adapters registries/uniswapV2.js), deployed block 7761428 (2021-05-27)
    // Verified on Sourcify (chainId 56): 25/10000 (0.25%) swap fee, _mintFee 8/(17+8) = 8/25 protocol share, feeTo non-zero (checked 2026-12-01)
    [CHAIN.BSC]: { factory: '0xc801C7980c8C7900Bc898B1F38392b235fF64097', start: '2021-05-27', fees: 0.0025, userFeesRatio: 1, revenueRatio: 8 / 25, protocolRevenueRatio: 8 / 25 },
  },
  "quainance": {
    // Factory from the quainance TVL adapter (DefiLlama-Adapters registries/uniswapV2Logs.js); feeTo is zero, so the 0.3% fee stays with LPs
    [CHAIN.QUAI]: { factory: '0x0018A110b6cA369DCf5Ab062C72F049E93B9eDe2', start: '2026-07-06', fees: 0.003, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0, allowReadPairs: true },
  },
  "plunderswap": {
    // PlunderSwap V2. Factory from the plunderswap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); verified PlunderFactory/PlunderPair
    // source charges 35/10000 per swap: https://zilliqa.blockscout.com/address/0xf42d1058f233329185A36B04B7f96105afa1adD2?tab=contract
    // replaces the static.plunderswap.com/volume-history API, which returns 404
    // start: api.zilliqa.com returns null for blocks before 4,770,089 (2025-06-25 09:14 UTC), so earlier days cannot be read
    // useSyncReserves: api.zilliqa.com answers "execution reverted" to balance calls at a past block
    // scanLogsByTopic off: the getLogs override below needs targets
    [CHAIN.ZILLIQA]: { factory: '0xf42d1058f233329185A36B04B7f96105afa1adD2', start: '2025-06-26', fees: 0.0035, customLogic: grossSwapFeesOnly, useSyncReserves: true, scanLogsByTopic: false, noStablePairs: true },
  },
  "wemix.fi": {
    // factory from the wemix-fi TVL adapter (DefiLlama-Adapters registries/uniswapV2.js), deployed block 207061 (2022-10-22)
    // volume only: pair source unverified, fee split unknown
    [CHAIN.WEMIX]: { factory: '0xe1F36C7B919c9f893E2Cd30b471434Aa2494664A', start: '2023-02-21', customLogic: volumeOnly },
  },
  "rcpswap": {
    // Unchanged Uniswap V2: https://moonsdust.gitbook.io/rcpswap ; V2 charges 0.3%: https://developers.uniswap.org/docs/unichain/guides/create-a-pool
    // Factory deployment: https://arbitrum-nova.blockscout.com/tx/0x64e8b50b2dda7f8d5e36ca43a177954b616a483f92e61535149e4b5a7fc395fa
    [CHAIN.ARBITRUM_NOVA]: { factory: '0xF9901551B4fDb1FE8d5617B5deB6074Bb8E1F6FB', start: '2022-07-24', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "bescswap": {
    // Factory and 3/1000 pair invariant: https://explorer.beschyperchain.com/api?module=contract&action=getsourcecode&address=0x20EE72D1B7E36e97566f31761dfF14eDc35Fbf22
    // Deployment 2025-08-25: https://explorer.beschyperchain.com/api/v2/addresses/0x20EE72D1B7E36e97566f31761dfF14eDc35Fbf22
    [CHAIN.BESC]: { factory: '0x20EE72D1B7E36e97566f31761dfF14eDc35Fbf22', start: '2025-08-25', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "sonefi-xyz": {
    // V2 factory, pair swap event and 5/1000 invariant: https://soneium.blockscout.com/address/0x82d2d0aae77967d42acf4f30b53e2de0055338de?tab=contract
    // Deployed 2025-01-07: https://soneium.blockscout.com/tx/0x0e9e0cced8e574ea223480991ca1e7d612927c49acad741a83aa5adbd4599296
    [CHAIN.SONEIUM]: { factory: '0x82d2d0aAE77967d42ACf4F30B53e2de0055338De', start: '2025-01-07', fees: 0.005, customLogic: grossSwapFeesOnly },
  },
  "latte": {
    // Factory creates V2 pairs with a 25/10000 swap invariant: https://sourcify.dev/server/v2/contract/56/0x4dce5bdb81b8d5edb66ca1b8b2616a8e0dd5f807?fields=all
    [CHAIN.BSC]: { factory: '0x4dce5bdb81b8d5edb66ca1b8b2616a8e0dd5f807', fees: 0.0025, customLogic: grossSwapFeesOnly },
  },
  "pls2e": {
    // V2 factory, pair swap invariant, and 3/1000 fee: https://sourcify.dev/server/v2/contract/56/0x0944ab692786d9104ae9a29778285c41c33c0415?fields=all
    [CHAIN.BSC]: { factory: '0x0944ab692786d9104ae9a29778285c41c33c0415', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "lydia": {
    // V2 factory, pair and 0.2% swap invariant; deployed at block 1160616 (2021-04-20 UTC): https://sourcify.dev/server/v2/contract/43114/0xe0c1bb6df4851feeedc3e14bd509feaf428f7655?fields=all
    [CHAIN.AVAX]: { factory: '0xe0C1bb6DF4851feEEdc3E14Bd509FEAF428f7655', start: '2021-04-20', fees: 0.002, customLogic: grossSwapFeesOnly },
  },
  "pacificswap": {
    // Factory creates V2 pairs with a 2/1000 swap invariant: https://pacific-explorer.manta.network/address/0x19405689008954ccddbc8c7ef2b64dd88b4a674a?tab=contract
    // Factory deployed 2023-10-07: https://pacific-explorer.manta.network/tx/0x387f58211555f7b6e35ff159c9148986c2834ffed8ede7a3ea02045281aced5c
    [CHAIN.MANTA]: { factory: '0x19405689008954ccddbc8c7ef2b64dd88b4a674a', start: '2023-10-07', fees: 0.002, customLogic: grossSwapFeesOnly },
  },
  "qomx": {
    // V2 factory, 3/1000 pair invariant and deployment at block 110369670: https://sourcify.dev/server/v2/contract/56/0x356037CbC77B3A2B36E0484d96DF0De247e66785?fields=all
    [CHAIN.BSC]: { factory: '0x356037CbC77B3A2B36E0484d96DF0De247e66785', start: '2026-07-16', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "cobraswap": {
    // V2 pair creation and 3/1000 swap invariant; deployment block 9503477 (2021-07-26): https://sourcify.dev/server/v2/contract/56/0x3165d94dd2f71381495cb897832de02710a0dce5?fields=all
    [CHAIN.BSC]: { factory: '0x3165d94dd2f71381495cb897832de02710a0dce5', start: '2021-07-26', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "shibanova": {
    // V2 pair creation and 20/10000 swap invariant; factory deployed at block 9212526 on 2021-07-16:
    // https://sourcify.dev/server/v2/contract/56/0x251912de998ec91dfdf67efbe032d6f4ab5ec485?fields=all
    [CHAIN.BSC]: { factory: '0x251912de998ec91dfdf67efbe032d6f4ab5ec485', start: '2021-07-16', fees: 0.002, customLogic: grossSwapFeesOnly },
  },
  "gassss": {
    // Factory deployment and V2 pair's 3/1000 swap invariant: https://github.com/GASSSS-XYZ/swap/tree/5259b2f863a3fc88b2a81d6be543c5247356f13f
    [CHAIN.STABLE]: { factory: '0x603EfDF29606BfB90f8f1068828c79cB2d5eD056', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "candycity": {
    // V2 factory and 15/10000 swap invariant: https://sourcify.dev/server/v2/contract/25/0x84343b84eed78228ccfb65eadee7659f246023bf?fields=all
    // scanLogsByTopic on every Cronos fork in this file: Cronos RPCs cap eth_getLogs at 1,000-2,000 blocks, so a daily
    // window is ~80-150 requests per pair. One scan of the Swap topic (~80 logs per 2,000 blocks chain-wide) serves all pairs.
    [CHAIN.CRONOS]: { factory: '0x84343b84EEd78228CCFB65EAdEe7659F246023bf', scanLogsByTopic: true, fees: 0.0015, customLogic: grossSwapFeesOnly },
  },
  "cafeswap": {
    // Both factories create V2 pairs with a 2/1000 swap invariant:
    // https://sourcify.dev/server/v2/contract/56/0x3e708fdbe3ada63fc94f8f61811196f1302137ad?fields=all
    // https://sourcify.dev/server/v2/contract/137/0x5ede3f4e7203bf1f12d57af1810448e5db20f46c?fields=all
    // PACOCA/WBNB pair excluded: wash volume.
    [CHAIN.BSC]: { factory: '0x3e708fdbe3ada63fc94f8f61811196f1302137ad', fees: 0.002, customLogic: grossSwapFeesOnly, blacklistPools: ['0xb9c7049cb298035640e7b6db219e68c348b976b7'] },
    [CHAIN.POLYGON]: { factory: '0x5ede3f4e7203bf1f12d57af1810448e5db20f46c', fees: 0.002, customLogic: grossSwapFeesOnly },
  },
  "narwhalswap": {
    // V2 pair creation and 3/1000 swap invariant: https://sourcify.dev/server/v2/contract/56/0xb9fa84912ff2383a617d8b433e926adf0dd3fea1?fields=all
    [CHAIN.BSC]: { factory: '0xB9fA84912FF2383a617d8b433E926Adf0Dd3FEa1', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "rocketswap-cc": {
    // Factory creates V2 pairs with a 3/1000 swap fee; deployment block 1732443: https://sourcify.dev/server/v2/contract/8453/0x1b8128c3a1b7d20053d10763ff02466ca7ff99fc?fields=all
    [CHAIN.BASE]: { factory: '0x1b8128c3a1b7d20053d10763ff02466ca7ff99fc', start: '2023-07-25', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "arthswap": {
    // V2 factory and 3/1000 pair invariant: https://astar.blockscout.com/address/0xA9473608514457b4bF083f9045fA63ae5810A03E?tab=contract
    // Deployed 2022-01-18: https://astar.blockscout.com/tx/0xaa7e78a7219f60d2333eab03c8869dfd8eb460996264405949d1682ab80d1983
    [CHAIN.ASTAR]: { factory: '0xA9473608514457b4bF083f9045fA63ae5810A03E', start: '2022-01-18', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "coinswap": {
    // Pair factory() points to this factory at BSC block 132872055; verified pair uses V2 swaps with a 0.2% fee:
    // https://sourcify.dev/server/v2/contract/56/0x693d208d53fe2b3a0920530ba48635f050dc2fca?fields=all
    [CHAIN.BSC]: { factory: '0xc2d8d27f3196d9989abf366230a47384010440c0', fees: 0.002, customLogic: grossSwapFeesOnly },
  },
  "ponder": {
    // Factory address: https://github.com/ponderfinance/protocol/blob/46382ce6604763e24b82caa514caf76efae6df09/addresses/96.json
    // V2 events: https://github.com/ponderfinance/protocol/blob/46382ce6604763e24b82caa514caf76efae6df09/src/core/pair/PonderPair.sol
    // 3/1000 swap invariant and variable creator share: https://github.com/ponderfinance/protocol/blob/46382ce6604763e24b82caa514caf76efae6df09/src/core/pair/libraries/PonderFeesLib.sol
    // Historical pool balance calls failed, so use Sync logs for liquidity filtering.
    [CHAIN.BITKUB]: { factory: '0x20b17e92dd1866ec647acaa38fe1f7075e4b359e', fees: 0.003, customLogic: grossSwapFeesOnly, useSyncReserves: true },
  },
  "julswap": {
    // V2 factory, 3/1000 swap invariant and deployment block 784352 (2020-09-25): https://sourcify.dev/server/v2/contract/56/0x553990f2cba90272390f62c5bdb1681ffc899675?fields=all
    // The listing is disabled pending review of reported wash trading.
    [CHAIN.BSC]: { factory: '0x553990f2cba90272390f62c5bdb1681ffc899675', start: '2020-09-25', fees: 0.003, customLogic: volumeOnly },
  },
  "pantherswap": {
    // Factory creates PantherPair; its invariant charges 2/1000: https://sourcify.dev/server/v2/contract/56/0x670f55c6284c629c23bae99f585e3f17e8b9fc31?fields=all
    // Deployment block 7119352 (2021-05-04 UTC).
    [CHAIN.BSC]: { factory: '0x670f55c6284c629c23bae99f585e3f17e8b9fc31', start: '2021-05-04', fees: 0.002, customLogic: grossSwapFeesOnly },
  },
  "gullnetwork-amm": {
    // Verified factory and pair: https://pacific-explorer.manta.network/address/0x31a78894a2b5de2c4244cd41595cd0050a906db3?tab=contract
    // Deployment: https://pacific-explorer.manta.network/tx/0x78f6bd26a4f27c03f89d3f0701e3df24eaf2c845f740940f5445121ff3b31fed
    // Volume only: fees and protocol split are mutable, so historical attribution is not established.
    [CHAIN.MANTA]: { factory: '0x31a78894a2b5de2c4244cd41595cd0050a906db3', start: '2024-05-21', customLogic: volumeOnly },
  },
  "sharkswap-finance": {
    // V2 factory and pair swap invariant (3/1000): https://sourcify.dev/server/v2/contract/8453/0x57592D44eb60011500961EF177BFf8D8691D5a8B?fields=all
    [CHAIN.BASE]: { factory: '0x57592D44eb60011500961EF177BFf8D8691D5a8B', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "twindex": {
    // V2 factory and pair code, including 3/1000 swap invariant: https://sourcify.dev/server/v2/contract/56/0x4E66Fda7820c53C1a2F601F84918C375205Eac3E?fields=all
    [CHAIN.BSC]: { factory: '0x4E66Fda7820c53C1a2F601F84918C375205Eac3E', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "thetaswap": {
    // V2 protocol: https://thetaswap.org/tos; 0.3% to LPs: https://thetaswap.org/
    // Factory: https://github.com/DefiLlama/DefiLlama-Adapters/blob/6143db0bdca0485b8cc75a599cb051b573a32d9a/registries/uniswapV2.js#L2117
    // feeTo was zero at Theta block 36645910.
    [CHAIN.THETA]: { factory: '0xe8b97478ae8ab1fcfd46cdb2f62869ec63bbf69f', fees: 0.003, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "squidswap": {
    // V2 factory and 3/1000 pair swap invariant: https://explorer.inkonchain.com/address/0x63b54dBBD2DAbf89D5c536746e534711f6094199?tab=contract
    // Deployed 2024-12-18: https://explorer.inkonchain.com/tx/0xb6f24032d7f8b428e3eb4114f19af175944d049639f0dea2dda8b3798db89f2b
    [CHAIN.INK]: { factory: '0x63b54dBBD2DAbf89D5c536746e534711f6094199', start: '2024-12-18', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "w3swap": {
    // V2 pair creation and 3/10000 swap invariant: https://sourcify.dev/server/v2/contract/56/0xd04a80baeef12fd7b1d1ee6b1f8ad354f81bc4d7?fields=all
    // Factory deployment block 19248971 was 2022-07-04 UTC.
    [CHAIN.BSC]: { factory: '0xD04A80baeeF12fD7b1D1ee6b1f8ad354f81bc4d7', start: '2022-07-04', fees: 0.0003, customLogic: grossSwapFeesOnly },
  },
  "cronaswap": {
    // Factory: https://docs.cronaswap.org/contract-detail
    // V2 Swap and 0.25% invariant: https://cronos.org/explorer/address/0xc9B718963aeF15D7558f6114e717058bB013204a/contracts
    [CHAIN.CRONOS]: { factory: '0x73A48f8f521EB31c55c0e1274dB0898dE599Cb11', scanLogsByTopic: true, fees: 0.0025, customLogic: grossSwapFeesOnly },
  },
  "spartadex": {
    // V2 pair creation and 0.3% swap invariant: https://sourcify.dev/server/v2/contract/42161/0xFe8EC10Fe07A6a6f4A2584f8cD9FE232930eAF55?fields=all
    // Linea factory uses the same pair code: https://sourcify.dev/server/v2/contract/59144/0x9E4Fc4a5A0769ba74088856C229c4a1Db2Ea5A9e?fields=all
    // Deployment blocks 117753271 and 3590497.
    [CHAIN.ARBITRUM]: { factory: '0xFe8EC10Fe07A6a6f4A2584f8cD9FE232930eAF55', start: '2023-08-03', fees: 0.003, customLogic: grossSwapFeesOnly },
    [CHAIN.LINEA]: { factory: '0x9E4Fc4a5A0769ba74088856C229c4a1Db2Ea5A9e', start: '2024-04-11', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "koffeeswap": {
    // Factory and V2 pair source: https://koffeeswap.medium.com/exchange-contracts-dba53d7bae14
    // Pair swap charges 3/1000: https://github.com/KoffeeSwap/koffeeswap-contracts/blob/master/factory/KoffeeSwapPair.sol
    // Factory deployment 2021-06-17: https://scan.kcc.io/tx/0x48c06beb59797b7fc8537341537d5cbd934e381b33256166882aba188e36b402
    [CHAIN.KCC]: { factory: '0xc0ffee00000e1439651c6ad025ea2a71ed7f3eab', start: '2021-06-17', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "pureswap": {
    // Factory creates V2 pairs; swap invariant charges 3/1000: https://sourcify.dev/server/v2/contract/56/0x94b4188d143b9dd6bd7083ae38a461fcc6aad07e?fields=all
    [CHAIN.BSC]: { factory: '0x94b4188D143b9dD6bd7083aE38A461FcC6AAd07E', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "arbswap": {
    // Factories create SwapPair contracts with a 3/1000 swap fee; deployment blocks give the UTC start dates:
    // https://sourcify.dev/server/v2/contract/42161/0xd394e9cc20f43d2651293756f8d320668e850f1b?fields=all (block 3692134)
    // https://sourcify.dev/server/v2/contract/42170/0xf6239423fcf1c19ed2791d9648a90836074242fd?fields=all (block 727)
    [CHAIN.ARBITRUM]: { factory: '0xd394e9cc20f43d2651293756f8d320668e850f1b', start: '2021-12-09', fees: 0.003, customLogic: grossSwapFeesOnly },
    [CHAIN.ARBITRUM_NOVA]: { factory: '0xf6239423fcf1c19ed2791d9648a90836074242fd', start: '2022-08-09', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "gibxswap": {
    // Verified factory and pair: https://sourcify.dev/server/v2/contract/56/0x97bCD9BB482144291D77ee53bFa99317A82066E8?fields=all
    // V2 PairCreated and Swap events; swap fee 3/1000. Factory deployed at block 10913313 on 2021-09-14.
    [CHAIN.BSC]: { factory: '0x97bCD9BB482144291D77ee53bFa99317A82066E8', start: '2021-09-14', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "inkyswap": {
    // Verified V2 factory and 0.3% pair fee: https://explorer.inkonchain.com/address/0x458c5d5b75ccba22651d2c5b61cb1ea1e0b0f95d?tab=contract
    // Factory deployed 2024-12-17: https://explorer.inkonchain.com/tx/0x6d777441da3a1df1e2317d7bd00f9ed56a176f6a21bf8167aef212534e029b96
    [CHAIN.INK]: { factory: '0x458C5d5B75ccBA22651D2C5b61cB1EA1e0b0f95D', start: '2024-12-17', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "beam-swap": {
    // Factory and 0.3% V2 pair invariant: https://sourcify.dev/server/v2/contract/4337/0x662b526fb70ebb508962f3f61c9f735f687c8fa5?fields=sources,compilation,deployment
    // Factory deployment block 295 is 2023-08-18 UTC.
    [CHAIN.BEAM]: { factory: '0x662b526FB70EBB508962f3f61c9F735f687C8fA5', start: '2023-08-18', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "bscswap": {
    // V2 pair creation and 3/1000 swap invariant: https://sourcify.dev/server/v2/contract/56/0xce8fd65646f2a2a897755a1188c04ace94d2b8d0?fields=sources
    // Deployment block 458157 (2020-09-14).
    [CHAIN.BSC]: { factory: '0xce8fd65646f2a2a897755a1188c04ace94d2b8d0', start: '2020-09-14', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "spacefi-zksync": {
    // Factory from the spacefi-zksync TVL adapter (DefiLlama-Adapters registries/uniswapV2.js)
    // Deployed 2023-03-18: https://explorer.zksync.io/tx/0x4e768c3e9cd2e765c03fc74fe558f4b1b54f9357b29ca43364add1106458ace9
    // start is the first day the pools can be valued: coins.llama.fi has no historical price for Era USDC
    // (0x3355df6d...) before 2024-02-15, so earlier days filter down to zero pools.
    // SpaceSwap charges 0.3%: https://docs.spacefi.io/products/trading
    [CHAIN.ERA]: { factory: '0x0700Fb51560CfC8F896B2c812499D17c5B0bF6A7', start: '2024-02-15', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "rocketswap-anubis": {
    // V2 factory from the rocketswap-anubis TVL adapter (DefiLlama-Adapters registries/uniswapV2.js), deployed at Anubis block 2059 (2026-04-07)
    // start is the first full day pool balances can be read: Multicall3 only exists on Anubis from 2026-05-06,
    // and scanning Sync logs of all 900+ pairs instead (useSyncReserves) does not complete for a day.
    // maxPairSize 100: 53 to 56 pools pass the $200 pooled value filter (2026-11-13), above the default cap of 42.
    // V2 pair runtime uses a 3/1000 swap invariant, verified on Anubis at block 20123775: https://browser.anubispace.org/address/0x32A4586797E3f561F41C0F47CA57eD08D64f3dC0
    // _mintFee denominator is rootK * 5 + rootKLast (1/6 of fee growth minted to feeTo). feeTo was set 2026-05-01, before this start.
    // scanLogsByTopic off: the getLogs override below needs targets
    [CHAIN.ANUBI]: { factory: '0xaf6F4e641C86A25518509BC840051A8652Af598A', start: '2026-05-07', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6, holdersRevenueRatio: 0, maxPairSize: 100, scanLogsByTopic: false },
  },
  "bdex-v2": {
    // stock uniV2 fork on BOT Chain. Factory: https://dev-docs.botchain.ai/docs/DEX/contract-addresses/
    // feeTo() is the zero address (https://scan.botchain.ai/address/0x117115f3B72C8d1989178089A67D0C26f8EE0AA3, checked 2026-09-22) => 0.3% swap fee, 100% to LPs
    // USDT/SOLEN pair excluded: wash volume. Its creator holds 99.99% of the LP and bought from it once a day, 2026-11-25 to 11-29.
    [CHAIN.BOT_CHAIN]: { factory: '0x117115f3B72C8d1989178089A67D0C26f8EE0AA3', start: '2026-06-02', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, blacklistPools: ['0xf513cab4c84516b3bb47ad9a28c9fb964a9f4737'] },
  },
  "melegaswap": {
    [CHAIN.BSC]: { factory: '0xb7E5848e1d0CB457f2026670fCb9BbdB7e9E039C', start: '2022-08-10', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0 },
  },
  "ebisus-bay-dex": {
    [CHAIN.CRONOS]: {
      factory: '0x5f1d751f447236f486f4268b883782897a902379',
      scanLogsByTopic: true,
      start: '2024-03-27',
    },
    [CHAIN.CRONOS_ZKEVM]: {
      factory: '0x1A695B3aC30D41F9A1D856A27DD0D9DdaaCe750d',
      start: '2024-08-13',
    },
  },
  "katana": {
    [CHAIN.RONIN]: { factory: '0xb255d6a720bb7c39fee173ce22113397119cb930', userFeesRatio: 1, revenueRatio: 0.0005 / 0.003, protocolRevenueRatio: 0.0005 / 0.003 },
  },
  'fusionx-v2': {
    [CHAIN.MANTLE]: { factory: '0xe5020961fa51ffd3662cdf307def18f9a87cce7c', fees: 0.25 / 100, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 6 },
  },
  "zero-swap": {
    // 0% swap fee uniV2 fork
    [CHAIN.ROBINHOOD]: { factory: '0xc802A440559cEE8A66E2023403d34Be9084A720e', fees: 0, start: '2026-09-01' },
  },
  "megaswap": {
    [CHAIN.MEGAETH]: { factory: '0x72B94fA9F854Da1bCCD03F3bAB54cF60C32193F3' },
  },
  "energiswap": {
    // uniV2 fork on Energi; graph.energi.network no longer resolves. Factory from TVL registry uniswapV2.js.
    [CHAIN.ENERGI]: { factory: '0x875aDBaF8109c9CC9AbCC708a42607F573f594E4' },
  },
  "glide-finance": {
    // uniV2 fork on Elastos; api.glidefinance.io subgraph stopped indexing. Factory from TVL registry uniswapV2.js.
    // useSyncReserves: past-block balance multicalls fail on the Elastos RPC and fall back to ~290 single calls per run
    [CHAIN.ELASTOS]: { factory: '0xaAbe38153b25f0d4b2bDa620f67059B3a45334e5', start: '2021-10-29', useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
  },
  "heliswap": {
    // uniV2 fork on Hedera, replaces dead GraphQL backend
    [CHAIN.HEDERA]: { factory: '0x0000000000000000000000000000000000134224', start: '2022-10-05' },
  },
  "somnex-xyz": {
    // uniV2 fork on Somnia; the api.subgraph.somnia.network subgraph no longer resolves. Factory from TVL registry uniswapV2.js.
    // 0.5% swap fee: swaps on pair 0x994570aa6a46d2bc0358f799634ae8db79b8cd73 match the 0.5% constant-product quote against the prior reserves (checked 2026-11-01).
    // fetch is overridden below to split log requests under the Somnia RPC log cap
    [CHAIN.SOMNIA]: { factory: '0xaFd71143Fb155058e96527B07695D93223747ed1', start: '2025-09-02', fees: 0.005, scanLogsByTopic: true },
  },
  "reddex": {
    // uniV2 fork on Redbelly; replaces the rednode.elephantthink.com subgraph (host returns 502, last stored day 2026-10-18). Factory from TVL registry uniswapV2.js.
    // WRBNT and USDC.e have DefiLlama prices only from 2025-07-10, so earlier days undercount: history before 2026-10-19 comes from the subgraph, do not refill it from here.
    // reddexv2Pair._mintFee uses denominator (rootK * 3) + rootKLast instead of the usual (rootK * 5), so feeTo takes 1/4 of the 0.3% swap fee
    // scanLogsByTopic off: the getLogs override below needs targets
    [CHAIN.REDBELLY]: { factory: '0x262E06314Af8f4EEd70dbd8C7EFe2a5De686C142', start: '2025-01-12', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25, holdersRevenueRatio: 0, allowReadPairs: true, scanLogsByTopic: false },
  },
  "tealswap": {
    // uniV2 fork on Oasys hub-layer; the sbb.sooho.io dashboard API no longer resolves. Factory from TVL registry uniswapV2.js.
    // 0.5% swap fee: swaps on pairs 0x19c6d1c6b13eff2125f9b7c9551f4bbb264f0bd4 and 0x1bbebf2d72a8f76e02c848168c37bbc2c3783deb match the 0.5% constant-product quote against the prior reserves (checked 2026-11-01).
    // feeTo is set but the protocol's share is undocumented, so revenue is not split out
    // start: swaps begin 2022-12-14 but WOAS has no price before 2022-12-15, so that day would store $0
    [CHAIN.OAS]: { factory: '0x5200000000000000000000000000000000000018', start: '2022-12-15', fees: 0.005 },
  },
  "defi-swap": {
    // Crypto.com DeFi Swap; replaces the subgraph read, whose cumulative totalVolumeUSD differed between runs from 2025-03-20
    // factory: pair 0x3aa370aacf4cb08c7e1e7aa8e8ff9418d73c7e0f returns it from factory(); totalFeeBasisPoint() returns 30 (0.3%)
    // maxPairSize 100: 44 to 68 of the 100 pairs pass the $200 pooled value filter on days from 2021-09-22 to 2024-01-01, above the default cap of 42
    [CHAIN.ETHEREUM]: { factory: '0x9DEB29c9a4c7A88a3C0257393b7f3335338D9A9D', start: '2021-09-21', fees: 0.003, maxPairSize: 100 },
  },
  "warpx-v2": {
    [CHAIN.MEGAETH]: { factory: '0xB3Ae00A68F09E8b8a003B7669e2E84544cC4a385' },
  },
  "helios-v2": {
    // stock uniV2 fork with feeTo enabled at deploy => 1/6 of the 0.3% swap fee to protocol
    // allowReadPairs: the TVL adapter has not written a pair cache for this factory, so the pairs are read from the factory
    [CHAIN.RISE]: { factory: '0xd479E71C45aEB1E846A7B549c346D62fE77B39bA', start: '2026-05-31', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6, allowReadPairs: true },
  },
  "piperx-v2": {
    // replaces the goldsky subgraph adapter, which stopped writing rows in 2026-09
    // useSyncReserves: since ~2026-11-03 no public Story RPC serves past state (ankr wants a key, thirdweb,
    // storyrpc.io, datarpc.io prune; the datanetscan.io explorer proxy allows 10 requests/hour), but logs are full history
    [CHAIN.STORY]: { factory: '0x6D3e2f58954bf4E1d0C4bA26a85a1b49b2e244C6', start: '2025-02-12', fees: 0.003, userFeesRatio: 1, useSyncReserves: true },
  },
  "flowswap-v2": {
    [CHAIN.FLOW]: { factory: '0x681D1bFE03522e0727730Ba02a05CD3C0a08fa30' },
  },
  "Scale": {
    [CHAIN.BASE]: { factory: '0xEd8db60aCc29e14bC867a497D94ca6e3CeB5eC04' },
  },
  "dfyn": {
    [CHAIN.POLYGON]: { factory: '0xE7Fb3e833eFE5F9c441105EB65Ef8b261266423B' },
  },
  "shibaswap": {
    [CHAIN.ETHEREUM]: { factory: '0x115934131916c8b277dd010ee02de363c09d037c' },
    [CHAIN.SHIBARIUM]: { factory: '0xc2b4218F137e3A5A9B98ab3AE804108F0D312CBC', start: '5-15-24' },
  },
  "kittypunch": {
    [CHAIN.FLOW]: { factory: '0x29372c22459a4e373851798bFd6808e71EA34A71' },
  },
  "linehub-v2": {
    [CHAIN.LINEA]: { factory: '0x7811DeF28977060784cC509641f2DD23584b7671' },
  },
  "metavault-amm-v2": {
    [CHAIN.SCROLL]: { factory: '0xCc570Ec20eCB62cd9589FA33724514BDBc98DC7E' },
    [CHAIN.LINEA]: { factory: '0xCc570Ec20eCB62cd9589FA33724514BDBc98DC7E' },
  },
  "rockswap": {
    [CHAIN.BITROCK]: { factory: '0x02c73ecb9B82e545E32665eDc42Ae903F8AA86a9' },
  },
  "sonicxswap": {
    [CHAIN.SONIC]: { factory: '0x0569F2A6B281b139bC164851cf86E4a792ca6e81' },
  },
  "Viridian": {
    [CHAIN.CORE]: { factory: '0xb54a83cfEc6052E05BB2925097FAff0EC22893F3' },
  },
  "luaswap": {
    [CHAIN.ETHEREUM]: { factory: '0x0388C1E0f210AbAe597B7DE712B9510C6C36C857' },
  },
  "bakeryswap": {
    [CHAIN.BSC]: { factory: '0x01bF7C66c6BD861915CdaaE475042d3c4BaE16A7' },
  },
  "abcdefx": {
    [CHAIN.FANTOM]: { factory: '0x01f43d2a7f4554468f77e06757e707150e39130c' },
    [CHAIN.KCC]: { factory: '0x01f43d2a7f4554468f77e06757e707150e39130c' },
    [CHAIN.KAVA]: { factory: '0x01f43d2a7f4554468f77e06757e707150e39130c' },
  },
  "alita-finance": {
    [CHAIN.BSC]: { factory: '0xC7a506ab3ac668EAb6bF9eCf971433D6CFeF05D9' },
  },
  "archerswap": {
    [CHAIN.CORE]: { factory: '0xe0b8838e8d73ff1CA193E8cc2bC0Ebf7Cf86F620' },
  },
  "astroswap": {
    [CHAIN.VELAS]: { factory: '0xe82d721A6CdeC2f86e9Fca074Ff671c8621F8459' },
  },
  "auroraswap": {
    [CHAIN.AURORA]: { factory: '0xC5E1DaeC2ad401eBEBdd3E32516d90Ab251A3aA3' },
  },
  "champagneswap": {
    [CHAIN.BSC]: { factory: '0xb31A337f1C3ee7fA2b2B83c6F8ee0CA643D807a0' },
  },
  "chronos": {
    [CHAIN.ARBITRUM]: { factory: '0xCe9240869391928253Ed9cc9Bcb8cb98CB5B0722' },
  },
  "cryptoswap": {
    [CHAIN.BSC]: { factory: '0x4136A450861f5CFE7E860Ce93e678Ad12158695C' },
  },
  "defi-kingdoms": {
    [CHAIN.HARMONY]: { factory: '0x9014B937069918bd319f80e8B3BB4A2cf6FAA5F7' },
  },
  "deltaswap": {
    [CHAIN.ARBITRUM]: { factory: '0xcb85e1222f715a81b8edaeb73b28182fa37cffa8' },
    [CHAIN.BASE]: { factory: '0x9a9a171c69cc811dc6b59bb2f9990e34a22fc971' },
    [CHAIN.ETHEREUM]: { factory: '0x5fbe219e88f6c6f214ce6f5b1fcaa0294f31ae1b' },
  },
  "equalizer-exchange": {
    // scanLogsByTopic: the per-pair getLogs (42 pairs, ~700 requests a run) got 429 from every public Fantom RPC
    [CHAIN.FANTOM]: { factory: '0xc6366efd0af1d09171fe0ebf32c7943bb310832a', scanLogsByTopic: true },
    [CHAIN.SONIC]: { factory: '0xDDD9845Ba0D8f38d3045f804f67A1a8B9A528FcC' },
  },
  "equilibre": {
    [CHAIN.KAVA]: { factory: '0xA138FAFc30f6Ec6980aAd22656F2F11C38B56a95' },
  },
  "heraswap": {
    [CHAIN.ONUS]: { factory: '0x6CD368495D90b9Ba81660e2b35f7Ea2AcE2B8cD6' },
  },
  "hermes-protocol": {
    [CHAIN.METIS]: { factory: '0x633a093C9e94f64500FC8fCBB48e90dd52F6668F' },
  },
  "jswap": {
    [CHAIN.OKEXCHAIN]: { factory: '0xd654CbF99F2907F06c88399AE123606121247D5C' },
  },
  "kyotoswap": {
    [CHAIN.BSC]: { factory: '0x1c3E50DBBCd05831c3A695d45D2b5bCD691AD8D8' },
  },
  "luigiswap": {
    [CHAIN.SCROLL]: { factory: '0x0dAe6d22182c20AB9150a4DCB3160591Dc41027a' },
  },
  "merchant-moe": {
    [CHAIN.MANTLE]: { factory: '0x5bef015ca9424a7c07b68490616a4c1f094bedec' },
  },
  "meridian-swap": {
    [CHAIN.TELOS]: { factory: '0x1F2542D8F784565D526eeaDC9F1ca8Fbb75e5996' },
  },
  "miaswap": {
    [CHAIN.ONUS]: { factory: '0xA5DA4dC244c7aD33a0D8a10Ed5d8cFf078E86Ef3' },
  },
  "mimo": {
    [CHAIN.IOTEX]: { factory: '0xda257cBe968202Dea212bBB65aB49f174Da58b9D', start: '2021-06-22', fees: 0.003, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0, allowReadPairs: true },
  },
  "mistswap": {
    [CHAIN.SMARTBCH]: { factory: '0x6008247F53395E7be698249770aa1D2bfE265Ca0' },
  },
  "mojitoswap": {
    // https://docs.mojitoswap.finance/q-and-a/make-your-own-drinks-on-mojitoswap
    // https://docs.mojitoswap.finance/q-and-a/faq
    // 0.30% swap fee: 0.18% LPs, 0.08% MJT buyback-and-burn, 0.04% treasury.
    [CHAIN.KCC]: {
      factory: '0x79855A03426e15Ad120df77eFA623aF87bd54eF3',
      start: '2021-09-27',
      allowReadPairs: true,
      fees: 0.003,
      userFeesRatio: 1,
      revenueRatio: 0.12 / 0.3,
      protocolRevenueRatio: 0.04 / 0.3,
      holdersRevenueRatio: 0.08 / 0.3,
    },
  },
  "gateswap": {
    [CHAIN.GATE_LAYER]: { factory: '0xaD8d59f3e026c02Aed0DAdFB46Ceca127030DFa2', start: '2025-09-28', },
  },
  "nearpad": {
    [CHAIN.AURORA]: { factory: '0x34484b4E416f5d4B45D4Add0B6eF6Ca08FcED8f1' },
  },
  "okcswap": {
    [CHAIN.OKEXCHAIN]: { factory: '0x7b9F0a56cA7D20A44f603C03C6f45Db95b31e539' },
  },
  "pearl-v1-5": {
    [CHAIN.REAL]: { factory: '0xAed0A784f357BE9C3f8113BB227a7517a3444Afe' },
  },
  "pearlfi": {
    [CHAIN.POLYGON]: { factory: '0xEaF188cdd22fEEBCb345DCb529Aa18CA9FcB4FBd' },
  },
  "photonswap-finance": {
    [CHAIN.CRONOS]: { factory: '0x462C98Cae5AffEED576c98A55dAA922604e2D875', scanLogsByTopic: true },
  },
  "ramses-exchange": {
    [CHAIN.ARBITRUM]: { factory: '0xaaa20d08e59f6561f242b08513d36266c5a29415' },
  },
  "satoshiswap": {
    [CHAIN.CORE]: { factory: '0x8f5c03a1c86bf79ae0baC0D72E75aee662083e26' },
  },
  "solidlizard": {
    [CHAIN.ARBITRUM]: { factory: '0x734d84631f00dC0d3FCD18b04b6cf42BFd407074' },
  },
  "soulswap": {
    [CHAIN.FANTOM]: { factory: '0x1120e150dA9def6Fe930f4fEDeD18ef57c0CA7eF' },
  },
  "soy-finance": {
    [CHAIN.CALLISTO]: { factory: '0x9CC7C769eA3B37F1Af0Ad642A268b80dc80754c5' },
  },
  "trisolaris": {
    [CHAIN.AURORA]: { factory: '0xc66F594268041dB60507F00703b152492fb176E7' },
  },
  "unicly": {
    [CHAIN.ETHEREUM]: { factory: '0xbacc776b231c571a7e6ab7bc2c8a099e07153377' },
  },
  "verse": {
    [CHAIN.ETHEREUM]: { factory: '0xee3E9E46E34a27dC755a63e2849C9913Ee1A06E2' },
    [CHAIN.SMARTBCH]: { factory: '0x16bc2B187D7C7255b647830C05a6283f2B9A3AF8' },
  },
  "voltage": {
    [CHAIN.FUSE]: { factory: '0x1998E4b0F1F922367d8Ec20600ea2b86df55f34E' },
  },
  "wagyuswap": {
    [CHAIN.VELAS]: { factory: '0x69f3212344a38b35844cce4864c2af9c717f35e3' },
  },
  "wannaswap": {
    [CHAIN.AURORA]: { factory: '0x7928D4FeA7b2c90C732c10aFF59cf403f0C38246' },
  },
  "wigoswap": {
    // 0.19% swap fee: 0.18% to LPs, 0.01% to WIGO stakers
    [CHAIN.FANTOM]: { factory: '0xc831a5cbfb4ac2da5ed5b194385dfd9bf5bfcba7', start: '2022-01-24', fees: 0.0019, userFeesRatio: 1, revenueRatio: 0.01 / 0.19, protocolRevenueRatio: 0, holdersRevenueRatio: 0.01 / 0.19 },
  },
  "wineryswap": {
    [CHAIN.BSC]: { factory: '0x79C342FddBBF376cA6B4EFAc7aaA457D6063F8Cb' },
  },
  "wojak-finance": {
    [CHAIN.DOGECHAIN]: { factory: '0xc7c86B4f940Ff1C13c736b697e3FbA5a6Bc979F9' },
  },
  "yieldfields": {
    [CHAIN.BSC]: { factory: '0x0A376eE063184B444ff66a9a22AD91525285FE1C' },
  },
  "yoshi-exchange": {
    [CHAIN.FANTOM]: { factory: '0xc5bc174cb6382fbab17771d05e6a918441deceea' },
    [CHAIN.BSC]: { factory: '0x542b6524abf0bd47dc191504e38400ec14d0290c' },
    [CHAIN.ETHEREUM]: { factory: '0x773cadc167deafa46f603d96172fa45686c4fa58' },
  },
  "Omnidrome": {
    [CHAIN.ZETA]: { factory: '0x769d1BcB5FDf30F5a9D19f1ab8A3cF8b60a6e855' },
  },
  "nuri-exchange-v1": {
    [CHAIN.SCROLL]: { factory: '0xAAA16c016BF556fcD620328f0759252E29b1AB57' },
  },
  "leonicornswap": {
    [CHAIN.BSC]: { factory: '0xEB10f4Fe2A57383215646b4aC0Da70F8EDc69D4F', fees: 0.003 },
  },
  "mm-finance-arbitrum": {
    [CHAIN.ARBITRUM]: { factory: '0xfe3699303D3Eb460638e8aDA2bf1cFf092C33F22', fees: 0.003 },
  },
  "morpheus-swap": {
    [CHAIN.FANTOM]: { factory: '0x9C454510848906FDDc846607E4baa27Ca999FBB6', fees: 0.003 },
  },
  "3xcalibur": {
    [CHAIN.ARBITRUM]: { factory: '0xD158bd9E8b6efd3ca76830B66715Aa2b7Bad2218', start: '2022-11-06' },
  },
  "wardenswap": {
    [CHAIN.BSC]: { factory: '0x3657952d7bA5A0A4799809b5B6fdfF9ec5B46293', start: '2021-06-23' },
  },
  // Changes to this entry require further approval before merging: a Trueo market depends on the
  // Velodrome V1 revenue fees/velodrome derives from it.
  "velodrome": {
    [CHAIN.OPTIMISM]: { factory: '0x25CbdDb98b35ab1FF77413456B31EC81A6B6B746', fees: 0.0005, stableFees: 0.0002, start: '2023-02-23' },
  },
  "bitgenie-amm": {
    [CHAIN.MERLIN]: { factory: '0xEa51E2E458aE7Cb921d47fC463Ac4fED7ae65a41' },
  },
  "blasterswap": {
    [CHAIN.BLAST]: { factory: '0x9CC1599D4378Ea41d444642D18AA9Be44f709ffD' },
  },
  "cleopatra-v2": {
    [CHAIN.MANTLE]: { factory: '0xAAA16c016BF556fcD620328f0759252E29b1AB57' },
  },
  "eddyfinance-v2": {
    [CHAIN.ZETA]: { factory: '0x9fd96203f7b22bCF72d9DCb40ff98302376cE09c' },
  },
  "infusion": {
    [CHAIN.BASE]: { factory: '0x2D9A3a2bd6400eE28d770c7254cA840c82faf23f' },
  },
  "kim-exchange-v2": {
    [CHAIN.MODE]: { factory: '0xc02155946dd8C89D3D3238A6c8A64D04E2CD4500' },
  },
  "nova-fi": {
    [CHAIN.ABSTRACT]: { factory: '0xE1e98623082f662BCA1009a05382758f86F133b3' },
  },
  "omax-swap": {
    [CHAIN.OMAX]: { factory: '0x441b9333D1D1ccAd27f2755e69d24E60c9d8F9CF' },
  },
  "thruster-v2": {
    [CHAIN.BLAST]: { factory: '0xb4A7D971D0ADea1c73198C97d7ab3f9CE4aaFA13' },
  },
  "vanillaswap-v2": {
    defichain_evm: { factory: '0x79Ea1b897deeF37e3e42cDB66ca35DaA799E93a3' },
  },
  "vapordex-v1": {
    // 0.29% fee hardcoded in Pair.swap, all of it to LPs
    [CHAIN.AVAX]: { factory: '0xc009a670e2b02e21e7e75ae98e254f467f7ae257', start: '2023-09-19', fees: 0.0029, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0, allowReadPairs: true },
    [CHAIN.TELOS]: { factory: '0xDef9ee39FD82ee57a1b789Bc877E2Cbd88fd5caE', start: '2024-01-17', fees: 0.0029, userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0, allowReadPairs: true }, // no pair created so far, expect 0 values
    // [CHAIN.APECHAIN]: no active contract, no pools to track
  },
  'capybara-v2': {
    [CHAIN.KLAYTN]: { factory: '0xE4296d6161c8a1554a18dba79C0f825cE23bAE42', start: '2025-01-01', fees: 0.25 / 100, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.4 },
  },
  "archly-finance-v2": {
    [CHAIN.ARBITRUM_NOVA]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.ARBITRUM]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.AVAX]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.BASE]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.BLAST]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.BSC]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.CRONOS]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824', scanLogsByTopic: true },
    [CHAIN.ETHEREUM]: { factory: '0xE8E2b714C57937E0b29c6ABEAF00B52388cAb598' },
    [CHAIN.FANTOM]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.FILECOIN]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.FRAXTAL]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.KAVA]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.MANTLE]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.METIS]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.MODE]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.NEON]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.OPTIMISM]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.POLYGON]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.SONIC]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.TELOS]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
    [CHAIN.ERA]: { factory: '0x30A0DD3D0D9E99BD0E67b323FB706788766dCff2' },
    [CHAIN.ZORA]: { factory: '0x12508dd9108Abab2c5fD8fC6E4984E46a3CF7824' },
  },
  // with fee ratios / options / methodology
  "solidly": {
    [CHAIN.FANTOM]: { factory: '0x3fAaB499b519fdC5819e3D7ed0C26111904cbc28', fees: 0.002, stableFees: 0.0001, start: '2022-02-10', revenueRatio: 1, protocolRevenueRatio: 0, holdersRevenueRatio: 1, userFeesRatio: 1 },
  },
  "icecreamswap": {
    [CHAIN.BITGERT]: { factory: '0x9E6d21E759A7A288b80eef94E4737D313D31c13f', fees: 0.003, revenueRatio: 1 / 6, userFeesRatio: 1 },
    [CHAIN.CORE]: { factory: '0x9E6d21E759A7A288b80eef94E4737D313D31c13f', fees: 0.003, revenueRatio: 1 / 6, userFeesRatio: 1 },
  },
  "auragi": {
    [CHAIN.ARBITRUM]: { factory: '0xa36b55DBe8e83Eb69C686368cF93ABC8A238CC5f' },
  },
  "fcon-dex": {
    [CHAIN.MANTLE]: { factory: '0x3eF942017d51BA257c4B61BE2f8f641209C8b341' },
  },
  "zkSwap_Finance": {
    [CHAIN.ERA]: { factory: '0x3a76e377ed58c8731f9df3a36155942438744ce3', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.067 / 0.2, protocolRevenueRatio: 0.067 / 0.2 },
    [CHAIN.SONIC]: { factory: '0xCe98a0E578b639AA90EE96eD5ba8E5a4022de529', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.067 / 0.2, protocolRevenueRatio: 0.067 / 0.2 },
    [CHAIN.MONAD]: { factory: '0x0ff16867BcaC3C5fdc2dc73558e3F8e2ed89EEA2', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.067 / 0.2, protocolRevenueRatio: 0.067 / 0.2 },
  },
  // "velodrome-v2": {
  //   [CHAIN.OPTIMISM]: { factory: '0xF1046053aa5682b4F9a81b5481394DA16BE5FF5a', swapEvent: velodromeSwapEvent },
  //   [CHAIN.MODE]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.LISK]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.FRAXTAL]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.INK]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.BOB]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.SONEIUM]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.UNICHAIN]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.SWELLCHAIN]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  //   [CHAIN.CELO]: { factory: '0x31832f2a97Fd20664D76Cc421207669b55CE4BC0', swapEvent: velodromeSwapEvent },
  // },
  "dyorswap": {
    [CHAIN.MODE]: { factory: '0xE470699f6D0384E3eA68F1144E41d22C6c8fdEEf', start: '2023-11-20', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.BLAST]: { factory: '0xA1da7a7eB5A858da410dE8FBC5092c2079B58413', start: '2024-03-01', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.PLASMA]: { factory: '0xA9F2c3E18E22F19E6c2ceF49A88c79bcE5b482Ac', start: '2025-09-27', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "SwapX-v2": {
    [CHAIN.SONIC]: { factory: '0x05c1be79d3aC21Cc4B727eeD58C9B2fF757F5663', start: '2024-12-23', stableFees: 0.001 },
  },
  "squadswap-dynamo": {
    [CHAIN.BSC]: { factory: '0x918Adf1f2C03b244823Cd712E010B6e3CD653DbA', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "squadswap-v2": {
    [CHAIN.BSC]: { factory: '0x1D9F43a6195054313ac1aE423B1f810f593b6ac1', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "babydogeswap": {
    [CHAIN.BSC]: { factory: '0x4693B62E5fc9c0a45F89D62e6300a03C85f43137', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.1 / 0.3, protocolRevenueRatio: 0.1 / 0.3 },
  },
  "hydrometer": {
    [CHAIN.BASE]: { factory: '0xF60caCf0A3daa5B6a79ca6594BEF38F85391AE0A', swapEvent: velodromeSwapEvent },
  },
  "jibswap": {
    [CHAIN.JBC]: { factory: '0x4BBdA880C5A0cDcEc6510f0450c6C8bC5773D499', start: '2023-12-13' },
  },
  "keller": {
    [CHAIN.SCROLL]: { factory: '0xbc83f7dF70aE8A3e4192e1916d9D0F5C2ee86367' },
  },
  "kinetix-v2": {
    [CHAIN.KAVA]: { factory: '0xE8E917BC80A26CDacc9aA42C0F4965d2E1Fa52da' },
    [CHAIN.BASE]: { factory: '0x8aD3d3e6B1b7B65138bD508E48330B544539b2C3' },
  },
  "nile-exchange-v1": {
    [CHAIN.LINEA]: { factory: '0xAAA16c016BF556fcD620328f0759252E29b1AB57', revenueRatio: 0.8, userFeesRatio: 1, protocolRevenueRatio: 0.05, holdersRevenueRatio: 0.75 },
  },
  "smartdex": {
    [CHAIN.POLYGON]: { factory: '0xBE087BeD88539d28664c9998FE3f180ea7b9749C', userFeesRatio: 1, revenueRatio: 0 },
  },
  "xswap-protocol": {
    [CHAIN.XDC]: { factory: '0x347D14b13a68457186b2450bb2a6c2Fd7B38352f', userFeesRatio: 1, revenueRatio: 0 },
  },
  "babyswap": {
    [CHAIN.BSC]: { factory: '0x86407bEa2078ea5f5EB5A52B2caA963bC1F889Da', userFeesRatio: 1, revenueRatio: 0 },
  },
  "gin-finance": {
    [CHAIN.BOBA]: { factory: '0x06350499760aa3ea20FEd2837321a84a92417f39', userFeesRatio: 1, revenueRatio: 0 },
  },
  "cl-dex": {
    [CHAIN.KLAYTN]: { factory: '0x93fa0E1deE99ac4158a617a6EC79cB941bD9a39F', userFeesRatio: 1, protocolRevenueRatio: 0.3, revenueRatio: 0.3, holdersRevenueRatio: 0 },
  },
  "ionex-v1": {
    // Solidly factory from https://docs.ionex.trade/docs/info-and-security/contracts, first pair 2025-09-27
    // pair getFee() / 100000: 0.18% volatile, 0.04% stable, vAMM-INX/USDT0 overridden to 1% (checked 2026-12-06)
    // docs give no fee split, so revenue is not split out
    [CHAIN.PLASMA]: { factory: '0xbf05db69176E47Bf89A6b19F7492d50751D20452', start: '2025-09-27', pairFee: { abi: 'uint256:getFee', denominator: 1e5 } },
  },
  "lynex-v1": {
    [CHAIN.LINEA]: { factory: '0xbc7695fd00e3b32d08124b7a4287493aee99f9ee', start: '2024-02-11', fees: 0.0025, stableFees: 0.0001, userFeesRatio: 1, revenueRatio: 1, protocolRevenueRatio: 0, holdersRevenueRatio: 1 },
  },
  "gt3": {
    [CHAIN.POLYGON]: { factory: '0x2d7360Db7216792cfc2c73B79C0cA629007E2af4', start: '2025-04-23', customLogic: gt3CustomLogic },
  },
  "9mm-v2": {
    [CHAIN.PULSECHAIN]: { factory: '0x3a0Fa7884dD93f3cd234bBE2A0958Ef04b05E13b', fees: 0.0025, revenueRatio: 0.08 / 0.25, protocolRevenueRatio: 0.08 / 0.25 },
    [CHAIN.BASE]: { factory: '0x4c1b8D4ae77A37b94e195CAB316391d3C687ebd1', fees: 0.0025, revenueRatio: 0.08 / 0.25, protocolRevenueRatio: 0.08 / 0.25 },
    [CHAIN.SONIC]: { factory: '0x0f7B3FcBa276A65dd6E41E400055dcb75BA66750', fees: 0.0025, revenueRatio: 0.08 / 0.25, protocolRevenueRatio: 0.08 / 0.25 },
  },
  "canto-dex": {
    [CHAIN.CANTO]: { factory: '0xE387067f12561e579C5f7d4294f51867E0c1cFba', blacklistedAddresses: ['0x76200899Ee4CCAC8FCa5CF3E6976BAE71e25f3ED'] },
  },
  "solarbeam": {
    [CHAIN.MOONRIVER]: { factory: '0x049581aEB6Fe262727f290165C29BDAB065a1B68', start: '2021-09-06', fees: 0.0025, revenueRatio: 0.2, protocolRevenueRatio: 0.2, holdersRevenueRatio: 0 },
  },
  "spiritswap": {
    [CHAIN.FANTOM]: { factory: '0xEF45d134b73241eDa7703fa787148D9C9F4950b0', start: '2021-05-13', fees: 0.003, revenueRatio: 0.0005 / 0.003, protocolRevenueRatio: 0.0005 / 0.003 },
  },
  "stellaswap": {
    [CHAIN.MOONBEAM]: { factory: '0x68A384D826D3678f78BB9FB1533c7E9577dACc0E', fees: 0.0025, revenueRatio: 0.2, protocolRevenueRatio: 0.2 },
  },
  "supswap-v2": {
    [CHAIN.MODE]: { factory: '0x557f46F67a36E16Ff27e0a39C5DA6bFCB4Ff89c0', start: '2024-01-27', fees: 0.002, revenueRatio: 0.25 },
  },
  "velocimeter-v2": {
    [CHAIN.CANTO]: { factory: '0xF80909DF0A01ff18e4D37BF682E40519B21Def46' },
  },
  "velocimeter-v4": {
    [CHAIN.IOTAEVM]: { factory: '0x10A288eF87586BE54ea690998cAC82F7Cc90BC50', fees: 0.0025, voter: '0x6c9BB73106501c6E0241Fe8E141620868b3F0096' },
  },
  "viperswap": {
    [CHAIN.HARMONY]: { factory: '0x7d02c116b98d0965ba7b642ace0183ad8b8d2196' },
  },
  "arena-dex": {
    [CHAIN.AVAX]: { factory: '0xF16784dcAf838a3e16bEF7711a62D12413c39BD1', fees: 0.003, revenueRatio: 1, start: '2025-04-23' },
  },
  "diviswap": {
    [CHAIN.CHILIZ]: { factory: '0xBDd9c322Ecf401E09C9D2Dca3be46a7E45d48BB1', start: '2024-04-08', revenueRatio: 0.3, protocolRevenueRatio: 0.3, holdersRevenueRatio: 0 },
  },
  "fanx-protocol": {
    [CHAIN.CHILIZ]: { factory: '0xE2918AA38088878546c1A18F2F9b1BC83297fdD3', start: '2024-04-01', revenueRatio: 0.5, protocolRevenueRatio: 0.5, holdersRevenueRatio: 0 },
  },
  // moved to a standalone adapter at fees/kodiak-v2.ts
  // "kodiak-v2": {
  //   [CHAIN.BERACHAIN]: { factory: '0x5e705e184d233ff2a7cb1553793464a9d0c3028f', revenueRatio: 0.1667, protocolRevenueRatio: 0.1667, holdersRevenueRatio: 0, userFeesRatio: 1 },
  // },
  "moai-v2": {
    [CHAIN.XRPL_EVM]: { factory: '0x645541A2e2fb655fd7765898DFfbc7dd051E5B67', revenueRatio: 0 },
  },
  "octoswap-classic": {
    [CHAIN.MONAD]: { factory: '0xCe104732685B9D7b2F07A09d828F6b19786cdA32', revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
  },
  // "pharaoh-v2": {
  //   [CHAIN.AVAX]: { factory: '0xAAA16c016BF556fcD620328f0759252E29b1AB57', revenueRatio: 1, holdersRevenueRatio: 1 },
  // },
  "swapmode-v2": {
    [CHAIN.MODE]: { factory: '0xfb926356BAf861c93C3557D7327Dbe8734A71891', start: '2024-02-02', userFeesRatio: 1, revenueRatio: 0.8, protocolRevenueRatio: 0.8 },
  },
  "parity-dex": {
    [CHAIN.MONAD]: { factory: '0x6DBb0b5B201d02aD74B137617658543ecf800170', start: '2026-02-11', stableFees: 0.0004, userFeesRatio: 1, revenueRatio: 1, protocolRevenueRatio: 0.1, holdersRevenueRatio: 0.9 },
  },
  "swyrl-legacy": {
    [CHAIN.MONAD]: { factory: '0xD158CDfeC90E9429A290c3144Afeb72E8C23603a' },
  },
  "purps": {
    [CHAIN.MONAD]: { factory: '0xAfE4d3eB898591ACe6285176b26f0F5BEb894447', userFeesRatio: 1, revenueRatio: 0.2, protocolRevenueRatio: 0.2 },
  },
  "hunnyswap": {
    [CHAIN.AVAX]: { factory: '0x0c6A0061F9D0afB30152b8761a273786e51bec6d', start: '2022-06-06', userFeesRatio: 1, revenueRatio: 0.12 / 0.3, protocolRevenueRatio: 0.02 / 0.3, holdersRevenueRatio: 0.1 / 0.3 },
  },
  "hybra-v2": {
    [CHAIN.HYPERLIQUID]: { factory: '0x9c7397c9C5ecC400992843408D3A283fE9108009', start: '2025-05-22', fees: 0.0025, stableFees: 0.0002, userFeesRatio: 1, revenueRatio: 0.12, protocolRevenueRatio: 0.12 },
    [CHAIN.ROBINHOOD]: { factory: '0x76c1D39C33b773ABe8fBDD6253f4D09B735b2e7b', start: '2026-09-07', userFeesRatio: 1 },
  },
  "superswap-v2": {
    [CHAIN.OPTIMISM]: { factory: '0x22505cb4d5d10b2c848a9d75c57ea72a66066d8c', userFeesRatio: 1, revenueRatio: 0.8, protocolRevenueRatio: 0.8 },
  },
  "madness-finance": {
    [CHAIN.MONAD]: { factory: '0x93d71152A93619c0b10A2EFc856AC46120FD01Ab', userFeesRatio: 1, revenueRatio: 0 },
  },
  "currentx": {
    [CHAIN.MEGAETH]: { factory: '0xC60940F182F7699522970517f6d753A560546937', start: '2026-02-05', userFeesRatio: 1, revenueRatio: 0 },
  },
  "daoaas-swap": {
    // scanLogsByTopic off: the getLogs override below needs targets
    [CHAIN.ENI]: { factory: '0x548C0E26CE90B333c07abb6d55546304D46d269d', start: '2025-06-01', userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0.5, enforceBalanceFailureRatio: true, scanLogsByTopic: false },
  },
  "mute.io": {
    [CHAIN.ERA]: { factory: '0x40be1cba6c5b47cdf9da7f963b6f761f4c60627d', start: '2023-03-23', userFeesRatio: 1, revenueRatio: 0.2, protocolRevenueRatio: 0.2 },
  },
  "archly-finance": {
    [CHAIN.TELOS]: { factory: '0x39fdd4Fec9b41e9AcD339a7cf75250108D32906c' },
  },
  "pandoraswap": {
    [CHAIN.ASTAR]: { factory: '0x8D4f9b98FC21787382647BFCfC9ce75C08B50481', userFeesRatio: 1, revenueRatio: 0 },
  },
  "auraswap": {
    [CHAIN.POLYGON]: { factory: '0x015DE3ec460869eb5ceAe4224Dc7112ac0a39303', userFeesRatio: 1, revenueRatio: 0 },
  },
  "solarflare": {
    [CHAIN.MOONBEAM]: { factory: '0x19B85ae92947E0725d5265fFB3389e7E4F191FDa', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.12, holdersRevenueRatio: 0.2 },
  },
  "swappi": {
    [CHAIN.CONFLUX]: { factory: '0xe2a6f7c0ce4d5d300f97aa7e125455f5cd3342f5', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.12, holdersRevenueRatio: 0.2 },
  },
  // "sushiswap-classic": {
  //   [CHAIN.ETHEREUM]: { factory: '0xc0aee478e3658e2610c5f7a4a2e1777ce9e4f2ac', start: '2020-09-05', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.AVAX]: { factory: '0xc35dadb65012ec5796536bd9864ed8773abc74c4', start: '2021-03-10', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.FUSE]: { factory: '0x43eA90e2b786728520e4f930d2A71a477BF2737C', start: '2021-09-15', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.ARBITRUM]: { factory: '0xc35dadb65012ec5796536bd9864ed8773abc74c4', start: '2021-04-01', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.POLYGON]: { factory: '0xc35dadb65012ec5796536bd9864ed8773abc74c4', start: '2021-03-01', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.BSC]: { factory: '0xc35dadb65012ec5796536bd9864ed8773abc74c4', start: '2021-03-01', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.CORE]: { factory: '0xb45e53277a7e0f1d35f2a77160e91e25507f1763', start: '2023-11-01', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.BLAST]: { factory: '0x42fa929fc636e657ac568c0b5cf38e203b67ac2b', start: '2024-03-03', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.KATANA]: { factory: '0x72d111b4d6f31b38919ae39779f570b747d6acd9', start: '2025-04-01', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.XDAI]: { factory: '0xc35dadb65012ec5796536bd9864ed8773abc74c4', start: '2021-03-01', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.OPTIMISM]: { factory: '0xfbc12984689e5f15626bad03ad60160fe98b303c', start: '2023-10-16', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.BASE]: { factory: '0x71524b4f93c58fcbf659783284e38825f0622859', start: '2023-08-15', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.SONIC]: { factory: '0xb45e53277a7e0f1d35f2a77160e91e25507f1763', start: '2024-12-13', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   // [CHAIN.CELO]: { factory: '0xc35dadb65012ec5796536bd9864ed8773abc74c4', start: '2021-06-17', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.LINEA]: { factory: '0xfbc12984689e5f15626bad03ad60160fe98b303c', start: '2023-10-15', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  //   [CHAIN.METIS]: { factory: '0x580ED43F3BBa06555785C81c2957efCCa71f7483', start: '2023-10-15', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 6, allowReadPairs: true },
  // },
  "camelot": {
    [CHAIN.APECHAIN]: { factory: '0x7d8c6B58BA2d40FC6E34C25f9A488067Fe0D2dB4', start: '2024-10-15', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.175, holdersRevenueRatio: 0.225 },
    [CHAIN.ARBITRUM]: { factory: '0x6EcCab422D763aC031210895C81787E87B43A652', start: '2022-11-22', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.175, holdersRevenueRatio: 0.225 },
    [CHAIN.GRAVITY]: { factory: '0x7d8c6B58BA2d40FC6E34C25f9A488067Fe0D2dB4', start: '2024-07-04', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.175, holdersRevenueRatio: 0.225 },
    // [CHAIN.RARI]: { factory: '0x7d8c6B58BA2d40FC6E34C25f9A488067Fe0D2dB4', start: '2024-06-05', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.175, holdersRevenueRatio: 0.225 },
    [CHAIN.REYA]: { factory: '0x7d8c6B58BA2d40FC6E34C25f9A488067Fe0D2dB4', start: '2024-06-20', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.175, holdersRevenueRatio: 0.225 },
    // sanko: { factory: '0x7d8c6B58BA2d40FC6E34C25f9A488067Fe0D2dB4', start: '2024-04-17', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.175, holdersRevenueRatio: 0.225 },
  },
  "apeswap": {
    [CHAIN.BSC]: { factory: '0x0841BD0B734E4F5853f0dD8d7Ea041c241fb0Da6', start: '2021-02-14', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.15, protocolRevenueRatio: 0, holdersRevenueRatio: 0.15 },
    [CHAIN.POLYGON]: { factory: '0xcf083be4164828f00cae704ec15a36d711491284', start: '2021-06-16', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.15, protocolRevenueRatio: 0, holdersRevenueRatio: 0.15 },
    [CHAIN.ETHEREUM]: { factory: '0xBAe5dc9B19004883d0377419FeF3c2C8832d7d7B', start: '2022-05-11', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.15, protocolRevenueRatio: 0, holdersRevenueRatio: 0.15 },
    [CHAIN.ARBITRUM]: { factory: '0xCf083Be4164828f00cAE704EC15a36D711491284', start: '2023-03-10', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.15, protocolRevenueRatio: 0, holdersRevenueRatio: 0.15 },
  },
  "jetswap": {
    [CHAIN.BSC]: { factory: '0x0eb58E5c8aA63314ff5547289185cC4583DfCBD5', userFeesRatio: 1, revenueRatio: 0.05 / 0.3, protocolRevenueRatio: 0.05 / 0.3, blacklistedAddresses: ['0x81eE41C232e2c7fba40c9EaC02ae1eAE33570382'] },
    [CHAIN.POLYGON]: { factory: '0x668ad0ed2622C62E24f0d5ab6B6Ac1b9D2cD4AC7', userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0.5 },
    [CHAIN.FANTOM]: { factory: '0xf6488205957f0b4497053d6422F49e27944eE3Dd', userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0.5 },
  },
  "spookyswap": {
    [CHAIN.FANTOM]: { factory: '0x152eE697f2E276fA89E96742e9bB9aB1F2E61bE3', start: '2021-04-18', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.15, protocolRevenueRatio: 0, holdersRevenueRatio: 0.15, scanLogsByTopic: true, useSyncReserves: true, noStablePairs: true },
    [CHAIN.SONIC]: { factory: '0xEE4bC42157cf65291Ba2FE839AE127e3Cc76f741', start: '2024-12-12', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.15, protocolRevenueRatio: 0, holdersRevenueRatio: 0.15 },
  },
  "biswap": {
    [CHAIN.BSC]: { factory: '0x858e3312ed3a876947ea49d572a7c42de08af7ee', start: '2021-05-24', fees: 0.002 },
  },
  "honeyswap": {
    [CHAIN.POLYGON]: { factory: '0x03daa61d8007443a6584e3d8f85105096543c19c', start: '2021-05-28' },
    [CHAIN.XDAI]: { factory: '0xa818b4f111ccac7aa31d0bcc0806d64f2e0737d7', start: '2020-09-04' },
  },
  "echodex": {
    [CHAIN.LINEA]: { factory: '0x6D1063F2187442Cc9adbFAD2f55A96B846FCB399', start: '2023-07-18', swapEvent: echodexSwapEvent },
  },
  "elk": {
    [CHAIN.XDAI]: { factory: '0xCB018587dA9590A18f49fFE2b85314c33aF3Ad3B', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.POLYGON]: { factory: '0xE3BD06c7ac7E1CeB17BdD2E5BA83E40D1515AF2a', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.FANTOM]: { factory: '0x7Ba73c99e6f01a37f3e33854c8F544BbbadD3420', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.BSC]: { factory: '0x31aFfd875e9f68cd6Cd12Cee8943566c9A4bBA13', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.AVAX]: { factory: '0x091d35d7F63487909C863001ddCA481c6De47091', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.MOONRIVER]: { factory: '0xd45145f10fD4071dfC9fC3b1aefCd9c83A685e77', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.ETHEREUM]: { factory: '0x6511eBA915fC1b94b2364289CCa2b27AE5898d80', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.OPTIMISM]: { factory: '0xedfad3a0F42A8920B011bb0332aDe632e552d846', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.ARBITRUM]: { factory: '0xA59B2044EAFD15ee4deF138D410d764c9023E1F0', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.METIS]: { factory: '0xfbb4E52FEcc90924c79F980eb24a9794ae4aFFA4', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.BASE]: { factory: '0xfbb4E52FEcc90924c79F980eb24a9794ae4aFFA4', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.LINEA]: { factory: '0xfbb4E52FEcc90924c79F980eb24a9794ae4aFFA4', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "empiredex": {
    [CHAIN.BSC]: { factory: '0x06530550A48F990360DFD642d2132354A144F31d', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.CRONOS]: { factory: '0x06530550A48F990360DFD642d2132354A144F31d', scanLogsByTopic: true, fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.XDAI]: { factory: '0x06530550A48F990360DFD642d2132354A144F31d', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.POLYGON]: { factory: '0x06530550A48F990360DFD642d2132354A144F31d', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.FANTOM]: { factory: '0x06530550A48F990360DFD642d2132354A144F31d', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.AVAX]: { factory: '0x06530550A48F990360DFD642d2132354A144F31d', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.ETHEREUM]: { factory: '0xd674b01E778CF43D3E6544985F893355F46A74A5', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.KAVA]: { factory: '0x06530550A48F990360DFD642d2132354A144F31d', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "swapr": {
    [CHAIN.ETHEREUM]: { factory: '0xd34971BaB6E5E356fd250715F5dE0492BB070452', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
    [CHAIN.ARBITRUM]: { factory: '0x359f20ad0f42d75a5077e65f30274cabe6f4f01a', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
    [CHAIN.XDAI]: { factory: '0x5d48c95adffd4b40c1aaadc4e08fc44117e02179', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "swapsicle": {
    [CHAIN.AVAX]: { factory: '0x9c60c867ce07a3c403e2598388673c10259ec768', userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.POLYGON]: { factory: '0x735ab9808d792B5c8B54e31196c011c26C08b4ce', userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.BSC]: { factory: '0xEe673452BD981966d4799c865a96e0b92A8d0E45', userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.FANTOM]: { factory: '0x98F23162E3a7FE610aC89C88E4217a599A15858F', userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.ARBITRUM]: { factory: '0x2f0c7c98462651bb2102f6cd05acdad333e031b0', userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.ETHEREUM]: { factory: '0x2f0c7c98462651bb2102f6cd05acdad333e031b0', userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.OPTIMISM]: { factory: '0x2f0c7c98462651bb2102f6cd05acdad333e031b0', userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.TELOS]: { factory: '0xB630F53DF13645BFF0Ef55eB44a8a490a7DD4514', userFeesRatio: 1, revenueRatio: 0 },
  },
  "dackieswap-v2": {
    [CHAIN.BASE]: { factory: '0x591f122d1df761e616c13d265006fcbf4c6d6551', userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32 },
    [CHAIN.OPTIMISM]: { factory: '0xaedc38bd52b0380b2af4980948925734fd54fbf4', userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32 },
    [CHAIN.ARBITRUM]: { factory: '0x507940c2469e6e3b33032f1d4ff8d123bdde2f5c', userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32 },
    [CHAIN.BLAST]: { factory: '0xf5190e64db4cbf7ee5e72b55cc5b2297e20264c2', userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32 },
    [CHAIN.MODE]: { factory: '0x757cd583004400ee67e5cc3c7a60c6a62e3f6d30', userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32 },
    [CHAIN.LINEA]: { factory: '0x9790713770039cefcf4faaf076e2846c9b7a4630', userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32 },
  },
  "traderjoe-v1": {
    [CHAIN.BSC]: { factory: '0x4f8bdc85e3eec5b9de67097c3f59b6db025d9986', start: '2022-10-04', fees: 0.003, revenueRatio: 0.0005 / 0.003, holdersRevenueRatio: 0.0005 / 0.003, },
    [CHAIN.AVAX]: { factory: '0x9Ad6C38BE94206cA50bb0d90783181662f0Cfa10', start: '2021-08-09', fees: 0.003, revenueRatio: 0.0005 / 0.003, holdersRevenueRatio: 0.0005 / 0.003, },
  },
  "tethys-finance": {
    [CHAIN.METIS]: { factory: '0x2CdFB20205701FF01689461610C9F321D1d00F80', start: '2021-12-18', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.3, protocolRevenueRatio: 0, holdersRevenueRatio: 0.3 },
  },
  "sphynx": {
    [CHAIN.BSC]: { factory: '0x8BA1a4C24DE655136DEd68410e222cCA80d43444', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.CRONOS]: { factory: '0x5019EF5dd93A7528103BB759Bb2F784D065b826a', scanLogsByTopic: true, fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "sparkdex-v2": {
    [CHAIN.FLARE]: { factory: '0x16b619B04c961E8f4F06C10B42FDAbb328980A89', start: '2024-06-27', userFeesRatio: 1, revenueRatio: 0 },
  },
  "hyperswap-v2": {
    [CHAIN.HYPERLIQUID]: { factory: '0x724412C00059bf7d6ee7d4a1d0D5cd4de3ea1C48', start: '2025-02-18', userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.08, holdersRevenueRatio: 0.32 },
  },
  "enosys-v2": {
    [CHAIN.FLARE]: { factory: '0x28b70f6Ed97429E40FE9a9CD3EB8E86BCBA11dd4', start: '2023-09-05', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
    //[CHAIN.SONGBIRD]: { factory: '0x7a39408809441814469A8Fb3F5CFea1aA2774fB6', start: '2021-11-19', userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "fenix-finance": {
    [CHAIN.BLAST]: { factory: '0xa19c51d91891d3df7c13ed22a2f89d328a82950f', fees: 0.001, stableFees: 0.0003, userFeesRatio: 1, revenueRatio: 0.1, protocolRevenueRatio: 0.1 },
  },
  "dystopia": {
    [CHAIN.POLYGON]: { factory: '0x1d21Db6cde1b18c7E47B0F7F42f4b3F68b9beeC9', start: '2022-05-19', fees: 0.002, userFeesRatio: 1, revenueRatio: 0 },
  },
  "wingswap": {
    [CHAIN.FANTOM]: { factory: '0xc0719a9A35a2D9eBBFdf1C6d383a5E8E7b2ef7a8', start: '2021-11-21', userFeesRatio: 1, revenueRatio: 0 },
  },
  "complus-network": {
    [CHAIN.POLYGON]: { factory: '0x973c934137dd687eca67bdd1c5a8b74286964ac6', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.BSC]: { factory: '0xdf97982bf70be91df4acd3d511c551f06a0d19ec', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.AVAX]: { factory: '0x5c02e78a3969d0e64aa2cfa765acc1d671914ac0', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "gravis": {
    [CHAIN.BSC]: { factory: '0x4a3b76860c1b76f0403025485de7bfa1f08c48fd', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
    [CHAIN.POLYGON]: { factory: '0x17c1d25d5a2d833c266639de5fbe8896bdbeb234', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
  },
  "zkswap": {
    [CHAIN.ERA]: { factory: '0xeeE1Af1CE68D280e9cAfD861B7d4af776798F18d', userFeesRatio: 1, revenueRatio: 1, protocolRevenueRatio: 1 },
  },
  "titano-swych": {
    [CHAIN.BSC]: { factory: '0x80f112CD8Ac529d6993090A0c9a04E01d495BfBf', start: '2022-03-23', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
  },
  "zebra-v1": {
    [CHAIN.SCROLL]: { factory: '0xa63eb44c67813cad20A9aE654641ddc918412941', start: '2023-10-27', userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
  },
  "zipswap": {
    [CHAIN.ARBITRUM]: { factory: '0x9e343Bea27a12B23523ad88333a1B0f68cc1F05E', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "autoshark": {
    [CHAIN.BSC]: { factory: '0xe759Dd4B9f99392Be64f1050a6A8018f73B53a13', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "blue-planet": {
    [CHAIN.BSC]: { factory: '0xa053582601214FEb3778031a002135cbBB7DBa18', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
  },
  "cometh": {
    [CHAIN.POLYGON]: { factory: '0x800b052609c355cA8103E06F022aA30647eAd60a', start: '2021-06-01', fees: 0.005, userFeesRatio: 1, revenueRatio: 0 },
  },
  "crodex": {
    [CHAIN.CRONOS]: { factory: '0xe9c29cB475C0ADe80bE0319B74AD112F1e80058F', scanLogsByTopic: true, start: '2021-12-01', userFeesRatio: 1, revenueRatio: 0 },
  },
  "dinosaur-eggs": {
    [CHAIN.BSC]: { factory: '0x73d9f93d53505cb8c4c7f952ae42450d9e859d10', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "gravity-finance": {
    [CHAIN.POLYGON]: { factory: '0x3ed75AfF4094d2Aaa38FaFCa64EF1C152ec1Cf20', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
  },
  "hakuswap": {
    [CHAIN.AVAX]: { factory: '0x2Db46fEB38C57a6621BCa4d97820e1fc1de40f41', fees: 0.002, userFeesRatio: 1, revenueRatio: 0 },
  },
  "huckleberry": {
    [CHAIN.MOONRIVER]: { factory: '0x017603C8f29F7f6394737628a93c57ffBA1b7256', start: '2021-09-26', userFeesRatio: 1, revenueRatio: 0 },
  },
  "ocelex-v1": {
    [CHAIN.ZIRCUIT]: { factory: '0xdd018347c29a27088eb2d0bf0637d9a05b30666c', start: '2024-10-25', fees: 0.0018, stableFees: 0.0004, userFeesRatio: 1, revenueRatio: 1, protocolRevenueRatio: 1 },
  },
  "oolongswap": {
    [CHAIN.BOBA]: { factory: '0x7DDaF116889D655D1c486bEB95017a8211265d29', start: '2021-11-03', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
  },
  "pandora": {
    [CHAIN.BSC]: { factory: '0xFf9A4E72405Df3ca3D909523229677e6B2b8dC71', start: '2022-05-17', userFeesRatio: 1, revenueRatio: 0 },
  },
  "protofi": {
    [CHAIN.FANTOM]: { factory: '0x39720E5Fe53BEEeb9De4759cb91d8E7d42c17b76', fees: 0.003, userFeesRatio: 1, revenueRatio: 0 },
  },
  "alienfi": {
    [CHAIN.ARBITRUM]: { factory: '0xac9d019B7c8B7a4bbAC64b2Dbf6791ED672ba98B', start: '2023-02-16', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
  },
  "benswap": {
    [CHAIN.BSC]: { factory: '0x4dC6048552e2DC6Eb1f82A783E859157d40FA193', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
    [CHAIN.SMARTBCH]: { factory: '0x8d973bAD782c1FFfd8FcC9d7579542BA7Dd0998D', fees: 0.002, userFeesRatio: 1, revenueRatio: 0.25, protocolRevenueRatio: 0.25 },
  },
  "subzero-zswap": {
    [CHAIN.AVAX]: { factory: '0xcDE3F9e6D452be6d955B1C7AaAEE3cA397EAc469', start: '2023-02-08', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
  },
  "carbonswap": {
    [CHAIN.ENERGYWEB]: { factory: '0x17854c8d5a41d5A89B275386E24B2F38FD0AfbDd', start: '2021-04-15', noStablePairs: true },
  },
  "cone": {
    [CHAIN.BSC]: { factory: '0x0EFc2D2D054383462F2cD72eA2526Ef7687E1016', start: '2021-07-19' },
  },
  "padswap": {
    [CHAIN.BSC]: { factory: '0xB836017ACf10b8A7c6c6C9e99eFE0f5B0250FC45', start: '2021-05-09' },
    [CHAIN.MOONRIVER]: { factory: '0x760d2Bdb232027aB3b1594405077F9a1b91C04c1', start: '2021-10-31' },
    [CHAIN.MOONBEAM]: { factory: '0x663a07a2648296f1A3C02EE86A126fE1407888E5', start: '2022-01-13' },
  },
  "pegasys": {
    [CHAIN.SYSCOIN]: { factory: '0x7Bbbb6abaD521dE677aBe089C85b29e3b2021496' },
  },
  "pinkswap": {
    [CHAIN.BSC]: { factory: '0x7D2Ce25C28334E40f37b2A068ec8d5a59F11Ea54' },
  },
  "polycat": {
    [CHAIN.POLYGON]: { factory: '0x477Ce834Ae6b7aB003cCe4BC4d8697763FF456FA' },
  },
  "ultronswap": {
    [CHAIN.ULTRON]: { factory: '0xe1F0D4a5123Fd0834Be805d84520DFDCd8CF00b7', start: '2022-08-01' },
  },
  "ampleswap": {
    [CHAIN.BSC]: { factory: '0x381fefadab5466bff0e8e96842e8e76a143e8f73', start: '2021-09-10' },
  },
  "bxh": {
    [CHAIN.BSC]: { factory: '0x7897c32cbda1935e97c0b59f244747562d4d97c1' },
    [CHAIN.ETHEREUM]: { factory: '0x8d0fCA60fDf50CFE65e3E667A37Ff3010D6d1e8d' },
    [CHAIN.AVAX]: { factory: '0xDeC9231b2492ccE6BA01376E2cbd2bd821150e8C' },
  },
  "dao-swap": {
    [CHAIN.BSC]: { factory: '0x940BEb635cbEeC04720AC97FADb97205676e6aa4', start: '2022-09-23' },
  },
  "netswap": {
    [CHAIN.METIS]: { factory: '0x70f51d68D16e8f9e418441280342BD43AC9Dff9f', start: '2021-12-06', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.05 / 0.3, protocolRevenueRatio: 0.05 / 0.3 },
  },
  "revoswap": {
    [CHAIN.XLAYER]: { factory: '0xa38498983e7b31DE851e36090bc9D1D8fB96BE5E', start: '2024-04-16', userFeesRatio: 1 },
  },
  "okieswap-v2": {
    [CHAIN.XLAYER]: { factory: '0xF1cBfB1b12408dEDbA6Dcd7BB57730bAef6584fB', start: '2025-08-17', allowReadPairs: true, fees: 0.25 / 100, userFeesRatio: 1, revenueRatio: 0.08 / 0.25, protocolRevenueRatio: 0.08 / 0.25 },
  },
  "spartacus-exchange": {
    [CHAIN.FANTOM]: { factory: '0x535646cf57E4155Df723bb24625f356d98ae9D2F', start: '2022-04-25' },
  },
  "tetu": {
    [CHAIN.POLYGON]: { factory: '0x684d8c187be836171a1af8d533e4724893031828', start: '2021-10-22' },
  },
  "knightswap-finance": {
    [CHAIN.BSC]: { factory: '0xf0bc2E21a76513aa7CC2730C7A1D6deE0790751f', start: '2021-10-28' },
    [CHAIN.FANTOM]: { factory: '0x7d82F56ea0820A9d42b01C3C28F1997721732218', start: '2021-11-25' },
  },
  "radioshack": {
    [CHAIN.POLYGON]: { factory: '0xB581D0A3b7Ea5cDc029260e989f768Ae167Ef39B' },
    [CHAIN.BSC]: { factory: '0x98957ab49b8bc9f7ddbCfD8BcC83728085ecb238' },
    [CHAIN.AVAX]: { factory: '0xa0fbfda09b8815dd42ddc70e4f9fe794257cd9b6' },
  },
  "shimmersea": {
    [CHAIN.SHIMMER_EVM]: { factory: '0x4fb5d3a06f5de2e88ce490e2e11d22b840d5ac47', start: '2023-10-04' },
  },
  "whaleswap": {
    [CHAIN.BSC]: { factory: '0xabc26f8364cc0dd728ac5c23fa40886fda3dd121', start: '2021-10-28' },
    [CHAIN.FANTOM]: { factory: '0xabc26f8364cc0dd728ac5c23fa40886fda3dd121', start: '2021-11-25' },
  },
  "reservoir-tools-amm": {
    [CHAIN.ABSTRACT]: { factory: '0x566d7510dEE58360a64C9827257cF6D0Dc43985E', start: '2025-01-07', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    // Ink is Uniswap's own v2 deployment (Uniswap/contracts deployments/json/57073.json,
    // Uniswap/sdks V2_FACTORY_ADDRESSES[ChainId.INK]), tracked in dexs/uniswap-v2.ts
    // [CHAIN.INK]: { factory: '0xfe57A6BA1951F69aE2Ed4abe23e0f095DF500C04', start: '2025-01-07', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
    // [CHAIN.ZERO]: { factory: '0x1B4427e212475B12e62f0f142b8AfEf3BC18B559', start: '2025-01-07', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "shapeswap-v2": {
    [CHAIN.SHAPE]: { factory: '0xb411eAF2f2070822B26E372E3Ea63c5060BA45E6', start: '2024-12-13', userFeesRatio: 1, revenueRatio: 0, protocolRevenueRatio: 0, holdersRevenueRatio: 0 },
  },
  "hyperjump": {
    [CHAIN.BSC]: { factory: '0xac653ce27e04c6ac565fd87f18128ad33ca03ba2', start: '2020-11-10' },
    [CHAIN.FANTOM]: { factory: '0x991152411A7B5A14A8CF0cDDE8439435328070dF', start: '2021-04-19' },
    [CHAIN.METIS]: { factory: '0xAA1504c878B158906B78A471fD6bDbf328688aeB', start: '2022-05-04' },
  },
  "tideswap-dex": {
    [CHAIN.INK]: { factory: '0x2ebE0528aDED9fA8d745B7C7082fb90d7C7B6Ec8', start: '2026-02-20' },
  },
  "forest-v1": {
    [CHAIN.BSC]: { factory: '0x9d5ef0f61a5e88d90fb231f84413b5fc43bf6a9e', start: '2025-12-09' },
  },
  "virtus-protocol": {
    [CHAIN.BASE]: { factory: '0x7F03ae4452192b0E280fB0d4f9c225DDa88C7623', swapEvent: velodromeSwapEvent, start: '2026-03-05', userFeesRatio: 1, revenueRatio: 1, holdersRevenueRatio: 1 },
  },
  "stableswap-xyz": {
    [CHAIN.STABLE]: { factory: "0x25D2d657F539F2bB16eC82773cBE5ee49ddD3c69", fees: 0.003, revenueRatio: 0, }
  },
  "zealousswap": {
    [CHAIN.KASPLEX]: { factory: '0x98Bb580A77eE329796a79aBd05c6D2F2b3D5E1bD', start: '2025-09-26', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, swapEvent: zealousSwapEvent, noStablePairs: true },
    [CHAIN.IGRA]: { factory: '0x98Bb580A77eE329796a79aBd05c6D2F2b3D5E1bD', start: '2026-04-03', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, swapEvent: zealousSwapEvent, noStablePairs: true },
  },
  "qie-dex": {
    [CHAIN.QIEV3]: { factory: "0x8E23128a5511223bE6c0d64106e2D4508C08398C", start: '2025-08-05', fees: 0.003, revenueRatio: 0, }
  },
  // migrated off deleted Goldsky subgraph to on-chain logs; factory (same on every chain) from
  // DefiLlama-Adapters registries/uniswapV2.js. bsc omitted: one of its pairs returns a malformed
  // multicall result that trips a @defillama/sdk crash (abi/index.js filter on undefined).
  "omni-exchange-v2": {
    [CHAIN.BASE]: { factory: "0x7d9D51267f7e9e6b46a48E0A75c0086F46777087", fees: 0.003, revenueRatio: 0, },
    [CHAIN.ARBITRUM]: { factory: "0x7d9D51267f7e9e6b46a48E0A75c0086F46777087", fees: 0.003, revenueRatio: 0, },
    [CHAIN.AVAX]: { factory: "0x7d9D51267f7e9e6b46a48E0A75c0086F46777087", fees: 0.003, revenueRatio: 0, },
    [CHAIN.OPTIMISM]: { factory: "0x7d9D51267f7e9e6b46a48E0A75c0086F46777087", fees: 0.003, revenueRatio: 0, },
  },
  // migrated off deleted subgraph to on-chain logs; 0.25% swap fee, 0.1% of volume (40% of fees) to protocol
  "zyberswap-v2": {
    [CHAIN.ARBITRUM]: { factory: '0xaC2ee06A14c52570Ef3B9812Ed240BCe359772e7', start: '2023-01-23', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0.4, protocolRevenueRatio: 0.4, holdersRevenueRatio: 0, },
  },
  "wswap": {
    [CHAIN.WCHAIN]: { factory: "0x2A44f013aD7D6a1083d8F499605Cf1148fbaCE31", start: '2025-06-19', fees: 0.003, revenueRatio: 0, },
    [CHAIN.ETHEREUM]: { factory: "0x46B0B17Bb1f637CcfFA9fCc34bD591E3A0fF58F9", start: '2026-02-22', fees: 0.003, revenueRatio: 0, },
    //No bsc pools yet
    //[CHAIN.BSC]: { factory: "0x5105989c863e801fC610396529BE9f2A6B95bF0A", start: '2026-05-20', fees: 0.003, revenueRatio: 0, }
  },
  "noxa-fi": {
    [CHAIN.ABSTRACT]: { factory: "0xE1e98623082f662BCA1009a05382758f86F133b3", start: "2025-01-22", fees: 0.003, revenueRatio: 0, },
    [CHAIN.MEGAETH]: { factory: "0xd6a8198307a51Ae8d33695BDee2F82E48925B445", start: "2025-11-13", fees: 0.003, revenueRatio: 0, },
    [CHAIN.MONAD]: { factory: "0x8361060eD5F4E8789F1442FB4284eca9b4305985", start: "2025-11-20", fees: 0.003, revenueRatio: 0, },
    [CHAIN.BERACHAIN]: { factory: "0xec4a56061d86955d0df883efb2e5791d99ea71f2", start: "2025-02-04", fees: 0.003, revenueRatio: 0, },
    [CHAIN.SONIC]: { factory: "0xfDE31CCAf95b8bF65a0D3805CD1668969787992c", start: "2025-02-21", fees: 0.003, revenueRatio: 0, },
    [CHAIN.SOMNIA]: { factory: "0xeC4a56061d86955D0Df883efb2E5791d99Ea71f2", start: "2025-09-03", fees: 0.003, revenueRatio: 0, },
    [CHAIN.OG]: { factory: "0xD9eC2db5f3D1b236843925949fe5bd8a3836FCcB", start: "2025-09-22", fees: 0.003, revenueRatio: 0, },
    [CHAIN.PLASMA]: { factory: "0x630957Cf4582baDa8B583B5A9476a7108cFdE0A4", start: "2025-09-25", fees: 0.003, revenueRatio: 0, },
    [CHAIN.STABLE]: { factory: "0xf306fEdB206ac1Baff1dB8BB63A14151Cb72ee7B", start: "2025-11-27", fees: 0.003, revenueRatio: 0, },
    [CHAIN.KATANA]: { factory: "0xeC4a56061d86955D0Df883efb2E5791d99Ea71f2", start: "2025-06-17", fees: 0.003, revenueRatio: 0, },
    [CHAIN.HYPERLIQUID]: { factory: "0xec4a56061d86955d0df883efb2e5791d99ea71f2", start: "2025-02-18", fees: 0.003, revenueRatio: 0, },
  },
  "robinswap": {
    [CHAIN.ROBINHOOD]: { factory: "0xa95DA9b9fCef09A07F99444fE9304457d6ECdccA", start: "2026-07-09", fees: 0.0025, revenueRatio: 1 / 4 },
  },
  "ouro-dex-v2": {
    // 0.3% swap fee; feeTo is set, so 1/6 of it goes to the protocol
    [CHAIN.ROBINHOOD]: { factory: "0xaf0660Fd4d96F4e925AE85eba7A90a74C727fA2F", start: "2026-09-26", fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
  },
  "upheaval-v2": {
    [CHAIN.HYPERLIQUID]: { factory: "0x98e19A533FadB2C9853983772E4e7aa09a1478e0", fees: 0.003, revenueRatio: 0.16, start: "2025-07-26" },
  },
  "catnip": {
    // 0.3% swap fee; feeTo is set to the NIP maker, and AlleyPair._mintFee mints it 1/3 of fee growth
    // (denominator rootK * 2 + rootKLast), which the maker converts to NIP for the xNIP vault (Catnip Cache)
    [CHAIN.ROBINHOOD]: { factory: "0x002EC9782d70f4e79396c58964D4691cA648FB49", fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 0, holdersRevenueRatio: 1 / 3, start: "2026-07-14" }
  },
  "sheriff-v2": {
    [CHAIN.ROBINHOOD]: { factory: "0x10F7D1eF77f58181484936170430DF13539C5162", fees: 0.005, revenueRatio: 0.3, protocolRevenueRatio: 0.3, start: "2026-07-03" }
  },
  "parityswap-v2": {
    [CHAIN.ROBINHOOD]: { factory: "0xaA5f8c18EF9be81ffED30c223F9CD0D012a2AdB9", fees: 0.003, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6, start: "2026-07-20" }
  },
  "bulbaswap-v2": {
    [CHAIN.MORPH]: { factory: "0x8D2A8b8F7d200d75Bf5F9E84e01F9272f90EFB8b", fees: 0.0035, userFeesRatio: 1, revenueRatio: 2 / 7, protocolRevenueRatio: 2 / 7, start: "2024-10-27" }
  },
  "beamswap-classic": {
    // 0.30% swap fee, 0.13% of it to the protocol
    [CHAIN.MOONBEAM]: { factory: '0x985BcA32293A7A496300a48081947321177a86FD', revenueRatio: 0.13 / 0.30, protocolRevenueRatio: 0.13 / 0.30 },
  },
  "baseswap-v2": {
    // PancakeSwap V2 fork: 0.25% swap fee, 32% of it (8/25 in _mintFee) minted to feeTo, the treasury multisig
    [CHAIN.BASE]: { factory: '0xFDa619b6d20975be80A10332cD39b9a4b0FAa8BB', start: '2023-07-28', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0.32, protocolRevenueRatio: 0.32, holdersRevenueRatio: 0 },
  },
  "alienbase": {
    // 0.16% swap fee. Deployed _mintFee uses rootK + rootKLast, so half of fee growth is taken and paid to esALB holders.
    [CHAIN.BASE]: { factory: '0x3E84D913803b02A4a7f027165E8cA42C14C0FdE7', start: '2023-08-09', fees: 0.0016, userFeesRatio: 1, revenueRatio: 0.5, protocolRevenueRatio: 0, holdersRevenueRatio: 0.5 },
  },
  "voltswap-v1": {
    // all swap fees go to VOLT stakers
    [CHAIN.METER]: { factory: '0x56aD9A9149685b290ffeC883937caE191e193135', revenueRatio: 1, protocolRevenueRatio: 0, holdersRevenueRatio: 1 },
  },
  "voltswap-v2": {
    // all swap fees go to VOLT stakers
    [CHAIN.METER]: { factory: '0xb33dE8C0843F90655ad6249F20B473a627443d21', revenueRatio: 1, protocolRevenueRatio: 0, holdersRevenueRatio: 1 },
  },
  "surfswap-classic": {
    [CHAIN.KAVA]: { factory: '0xc449665520C5a40C9E88c7BaDa149f02241B1f9F', start: '2022-08-05' },
  },
  "smbswap-v2": {
    // PancakeSwap-v2 fork: 0.25% swap fee; no documented protocol take, all fees to LPs
    [CHAIN.BSC]: { factory: '0x2Af5c23798FEc8E433E11cce4A8822d95cD90565', fees: 0.0025, userFeesRatio: 1, revenueRatio: 0 },
  },
  "fstswap": {
    // Uniswap-V2 fork, 0.3% swap fee and feeTo-gated _mintFee (verified source: https://sourcify.dev/server/v2/contract/56/0x9a272d734c5a0d7d84e0a892e891a553e8066dce)
    // feeTo is mutable and its history is unverified.
    [CHAIN.BSC]: { factory: '0x9a272d734c5a0d7d84e0a892e891a553e8066dce', start: '2021-12-23', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "swapbased-v2": {
    // 0.30% swap fee: 0.25% to LPs, 0.05% to the treasury
    [CHAIN.BASE]: { factory: '0x04C9f118d21e8B767D2e50C946f0cC9F6C367300', start: '2023-07-28', userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
  },
  "dragonswap-v2": {
    // 0.30% swap fee, 20% of it to the treasury
    [CHAIN.KLAYTN]: { factory: '0x224302153096E3ba16c4423d9Ba102D365a94B2B', revenueRatio: 0.2, protocolRevenueRatio: 0.2 },
  },
  "baryon": {
    // volume only: fee split not documented
    [CHAIN.BSC]: { factory: '0x03879e2a3944fd601e7638dfcbc9253fb793b599', start: '2023-08-12', customLogic: volumeOnly },
    [CHAIN.ANCIENT8]: { factory: '0xAE12C5930881c53715B369ceC7606B70d8EB229f', start: '2023-08-12', customLogic: volumeOnly },
    [CHAIN.BITKUB]: { factory: '0xf7eEe3A8363731C611A24CdDfCBcaDE9C153Cfe8', start: '2023-08-12', customLogic: volumeOnly },
  },
  "diamond-fi": {
    // Factory creates V2-style pairs; the 0.3% swap fee's protocol share varies by pair and feeTo:
    // https://www.kubscan.com/address/0x6E906Dc4749642a456907deCB323A0065dC6F26E?tab=contract
    // Factory deployed 2021-10-23: https://www.kubscan.com/tx/0x1ca9e708fde620d2f08884d944a7f3b4a95c94c8907ecfdeb5ce64645353f041
    // useSyncReserves: public Bitkub RPCs answer past-block calls with "missing trie node"
    [CHAIN.BITKUB]: { factory: '0x6E906Dc4749642a456907deCB323A0065dC6F26E', start: '2021-10-23', fees: 0.003, customLogic: grossSwapFeesOnly, useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
  },
  "fvm-exchange": {
    [CHAIN.FANTOM]: { factory: '0x472f3C3c9608fe0aE8d702f3f8A2d12c410C881A', blacklistTokens: ['0xB8a32897016C1B2ee0797090162eAFe58f032795'] },
  },
  "metropolis-amm": {
    // 0.3% swap fee: 60% to LPs, 30% to holders, 10% to the protocol
    [CHAIN.SONIC]: { factory: '0x1570300e9cFEC66c9Fb0C8bc14366C86EB170Ad0', start: '2024-12-16', fees: 0.003, userFeesRatio: 1, revenueRatio: 0.4, holdersRevenueRatio: 0.3, protocolRevenueRatio: 0.1 },
  },
  "integral": {
    // no revenue from fees: https://docs.integral.link/size/getting-started/liquidity-provider/earning-fees#mechanism
    [CHAIN.ETHEREUM]: { factory: '0xC480b33eE5229DE3FbDFAD1D2DCD3F3BAD0C56c6', revenueRatio: 0 },
    [CHAIN.ARBITRUM]: { factory: '0x717EF162cf831db83c51134734A15D1EBe9E516a', revenueRatio: 0 },
  },
  "potatoswap": {
    // flat 0.25% swap fee on volatile and stable pools: 0.17% to LPs, 0.08% to vePOT holders
    [CHAIN.XLAYER]: { factory: '0x630db8e822805c82ca40a54dae02dd5ac31f7fcf', start: '2024-04-16', fees: 0.0025, stableFees: 0.0025, userFeesRatio: 1, revenueRatio: 8 / 25, protocolRevenueRatio: 0, holdersRevenueRatio: 8 / 25 },
  },
  "dexswap": {
    [CHAIN.ARBITRUM]: { factory: '0x3e40739d8478c58f9b973266974c58998d4f9e8b', start: '2023-05-21' },
  },
  "bitblocks-finance-v2": {
    // 0.25% swap fee; 8/25 (32%) of it to the protocol through LP-token minting while the factory feeTo is set.
    // fetch is overridden below to read feeTo at run time, so revenue drops to zero if it is ever unset.
    [CHAIN.BSC]: { factory: '0x65b3cc7a7cb167221266fc93884717de2dbd074e', start: '2022-04-26', fees: 0.0025, userFeesRatio: 1, revenueRatio: 8 / 25, protocolRevenueRatio: 8 / 25, allowReadPairs: true },
  },
  "convergence": {
    [CHAIN.ETHEREUM]: { factory: '0x4eef5746ED22A2fD368629C1852365bf5dcb79f1', start: '2021-05-07', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
  },
  "burgerswap": {
    // DemaxFactory (BurgerSwap v1)
    [CHAIN.BSC]: { factory: '0x8a1E9d3aEbBBd5bA2A64d3355A48dD5E9b511256', start: '2020-09-19', customLogic: burgerSwapFees },
  },
  "sumswap": {
    // 3/1000 pair invariant; 1/3 of fees minted to feeTo (rootK.mul(2) denominator), feeTo is set
    [CHAIN.ETHEREUM]: { factory: '0x96FF042f8c6757fCE515d171F194b5816CAFEe11', start: '2021-03-15', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 3 },
  },
  "mm-finance": {
    // MeerkatPair: swapFee 17/10000 by default (settable per pair), 2/5 of fees minted to feeTo, feeTo is set
    [CHAIN.CRONOS]: { factory: '0xd590cC180601AEcD6eeADD9B7f2B7611519544f4', scanLogsByTopic: true, start: '2021-12-06', fees: 0.0017, userFeesRatio: 1, revenueRatio: 2 / 5, protocolRevenueRatio: 2 / 5 },
  },
  "binaryswap": {
    // The first factory pair (0x1A9b0B70e57c288AB601d5090a743D1f86dA1Fa4) uses a 3/1000 invariant at opBNB block 210283121.
    // useSyncReserves: opBNB public RPCs keep recent state only, so pool balances at a past block cannot be read
    [CHAIN.OP_BNB]: { factory: '0xd50aaE6C73E2486B0Da718D23F35Dcf5aad25911', fees: 0.003, customLogic: grossSwapFeesOnly, useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
  },
  "lfgswap-arbitrum": {
    // 3/1000 pair invariant; 1/3 of fees minted to feeTo (rootK.mul(2) denominator), feeTo is set: https://sourcify.dev/server/v2/contract/42161/0xE5552e0318531F9Ec585c83bDc8956C08Bf74b71?fields=all
    [CHAIN.ARBITRUM]: { factory: '0xE5552e0318531F9Ec585c83bDc8956C08Bf74b71', start: '2023-03-25', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 3, protocolRevenueRatio: 1 / 3 },
  },
  "lfgswap-core": {
    // volume only: pair source is not verified on Core, so the swap fee and its split are unknown
    [CHAIN.CORE]: { factory: '0xA1ADD165AED06D26fC1110b153ae17a5A5ae389e', customLogic: volumeOnly },
  },
  "lfgswap": {
    // The first factory pair (0xC51a4ADa61DaF084A5d6E894f6fcA791C07a375D) uses a 3/1000 invariant at EthereumPoW block 25537656.
    // vvXEN is priced ~3,000x above its LFG pool price (vvXEN/WETHW pair 0x739b7690b19d25c31febad91b49b39c5655863dd)
    [CHAIN.ETHPOW]: { factory: '0xf66cef53c518659bFA0A9a4Aa07445AF08bf9B3a', useSyncReserves: true, scanLogsByTopic: true, fees: 0.003, customLogic: grossSwapFeesOnly, blacklistTokens: [ADDRESSES.ethpow.vvXEN] },
  },
  "newswap": {
    // volume only: pair source is not verified, so the swap fee and its split are unknown
    [CHAIN.NEWTON]: { factory: '0x723913136a42684B5e3657e3cD2f67ee3e83A82D', customLogic: volumeOnly },
  },
  "youswap": {
    // 3/1000 pair invariant; 1 / (feeToRate + 1) of fees minted to feeTo: https://sourcify.dev/server/v2/contract/56/0x137f34df5bcdb30f5e858fc77cb7ab60f8f7a09a?fields=all
    // factory.feeToRate() is 5 on BSC (1/6 to the protocol) and 0 on Ethereum (all fee growth minted to feeTo); feeTo is set on both
    [CHAIN.BSC]: { factory: '0x137f34df5bcdb30f5e858fc77cb7ab60f8f7a09a', start: '2021-04-27', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
    [CHAIN.ETHEREUM]: { factory: '0xa7028337d3da1f04d638cc3b4dd09411486b49ea', start: '2021-03-26', fees: 0.003, userFeesRatio: 1, revenueRatio: 1, protocolRevenueRatio: 1 },
  },
  "justmoney": {
    // useSyncReserves: the public BitTorrent RPC is not archival, so pool balances at a past block cannot be read
    [CHAIN.BITTORRENT]: { factory: '0x4dEb2f0976DC3Bf351555524B3A24A4feA4e137E', fees: 0.003, useSyncReserves: true, scanLogsByTopic: true, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
    [CHAIN.BSC]: { factory: '0xF2Fb1b5Be475E7E1b3C31082C958e781f73a1712', start: '2021-09-21', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
    [CHAIN.ETHEREUM]: { factory: '0xd36Aba9Ec96523b0A89886c76065852aDFE2Eb39', start: '2021-10-07', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
    [CHAIN.POLYGON]: { factory: '0xD36ABA9EC96523B0A89886C76065852ADFE2EB39', start: '2021-12-02', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
    // Tron (factory TBfTeNjh7k8PbkTad8z6WS2vqh7SQZUfQ8) is not tracked: Tron RPCs only serve eth_call at the latest block, so the log helper cannot read pairs for a past window
  },
  "mdex": {
    // Volume only: the factory owner can change each pair's swap fee and protocol share
    // Heco is not tracked: the chain has shut down
    [CHAIN.BSC]: { factory: '0x3CD1C46068dAEa5Ebb0d3f55F6915B10648062B8', start: '2021-04-05', customLogic: volumeOnly },
    // useSyncReserves: the public BitTorrent RPC is not archival, so pool balances at a past block cannot be read
    [CHAIN.BITTORRENT]: { factory: '0x36117cc868139FA3AeD4067142C5EF3C121c6a72', useSyncReserves: true, scanLogsByTopic: true, customLogic: volumeOnly },
  },
  "butterswap": {
    // Factory from the butterswap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js). 3/1000 pair invariant; _mintFee mints
    // 1/6 of fee growth to feeTo (rootK * 5 + rootKLast): https://sourcify.dev/server/v2/contract/56/0x1Ba94C0851D96b2c0a01382Bf895B5b25361CcB2?fields=all
    // feeTo is set (0xDD053B667a1ebDF72942F39a80EF31119fb0fDa6 on 2026-11-23)
    [CHAIN.BSC]: { factory: '0x1Ba94C0851D96b2c0a01382Bf895B5b25361CcB2', start: '2021-10-12', fees: 0.003, userFeesRatio: 1, revenueRatio: 1 / 6, protocolRevenueRatio: 1 / 6 },
  },
  "busta": {
    // Factory from the busta TVL adapter (DefiLlama-Adapters registries/uniswapV2.js): https://sourcify.dev/server/v2/contract/56/0xCdAfc63DE847bBfb7E6B56B21aad12f8F6D877be?fields=all
    // volume only: each pair has its own swapFee (0.2% to 5% on 2026-11-23), devFee share and feeTo, all changeable by the factory's feeToSetter
    [CHAIN.BSC]: { factory: '0xCdAfc63DE847bBfb7E6B56B21aad12f8F6D877be', start: '2021-08-25', customLogic: volumeOnly },
  },
  "dfs-v2": {
    // Factory from the dfs-v2 TVL adapter (DefiLlama-Adapters registries/uniswapV2.js)
    // The first factory pair (0xb6fd17297544076228ae0f7f43975CD564d47551) uses a 3/1000 invariant at X Layer block 76918677.
    [CHAIN.XLAYER]: { factory: '0x32f2C88B2096088CF0e5Ea67D62ee1bf950d5D6e', start: '2025-09-22', fees: 0.003, customLogic: grossSwapFeesOnly },
  },
  "mochiswap": {
    // Factories from the mochiswap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js)
    // volume only: fee rate and protocol share not verified (pair source not checked, Harmony factory unverified)
    [CHAIN.BSC]: { factory: '0xCBac17919f7aad11E623Af4FeA98B10B84802eAc', customLogic: volumeOnly },
    [CHAIN.HARMONY]: { factory: '0x3bEF610a4A6736Fd00EBf9A73DA5535B413d82F6', customLogic: volumeOnly },
  },
  "phos-swap": {
    // Factory from the phos-swap TVL adapter (DefiLlama-Adapters registries/uniswapV2.js); the 0.3% fee stays with LPs.
    // Launch pool fees are in fees/phos-launchpad.
    // The only public Xphere RPC keeps recent state only and 429s on per-pair getLogs.
    [CHAIN.XP]: { factory: '0xde4e7629Dc3eb7517774866D9ced192F26AF4Da6', start: '2026-09-16', fees: 0.003, revenueRatio: 0, protocolRevenueRatio: 0, useSyncReserves: true, scanLogsByTopic: true, noStablePairs: true },
  },
}

const optionsMap: Record<string, any> = {
  // replaced with pullHourly
  // "dyorswap": { runAsV1: true },
}

const methodologyMap: Record<string, any> = {
  "qomswap": {
    Volume: "Trading volume from Swap events emitted by pairs created by the QomSwap factory on QOM Chain.",
    Fees: "Traders pay a 0.30% fee on each swap.",
    UserFees: "Traders pay a 0.30% fee on each swap.",
    Revenue: "One sixth of swap fees (0.05% of trading volume) accrues to the protocol while the factory protocol fee is enabled.",
    ProtocolRevenue: "One sixth of swap fees accrues to the protocol while the factory protocol fee is enabled.",
    HoldersRevenue: "This adapter does not attribute swap fees directly to token holders.",
    SupplySideRevenue: "The remainder of swap fees accrues to liquidity providers: five sixths when the protocol fee is enabled, otherwise all swap fees.",
  },
  "blotswap-v2": {
    Volume: "Swap volume on BlotSwap V2 pairs on Ink.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One sixth of the 0.3% swap fee (0.05% of volume), minted as LP tokens to the BlotSwap feeTo address.",
    ProtocolRevenue: "One sixth of the 0.3% swap fee (0.05% of volume), minted as LP tokens to the BlotSwap feeTo address.",
    SupplySideRevenue: "Five sixths of the 0.3% swap fee (0.25% of volume), kept by liquidity providers.",
    HoldersRevenue: "No share of the swap fee goes to BLOT holders.",
  },
  "gerbami-v2": {
    Volume: "Swap volume on Gerbami V2 pairs on HyperEVM.",
  },
  "punkswap": {
    Volume: "Swap volume on PunkSwap pairs on Scroll, opBNB and Shibarium.",
    Fees: "Traders pay a 0.25% fee on every swap.",
    UserFees: "Traders pay a 0.25% fee on every swap.",
    Revenue: "8/25 of the 0.25% swap fee (0.08% of volume), minted as LP tokens to the PunkSwap feeTo wallet.",
    ProtocolRevenue: "8/25 of the 0.25% swap fee (0.08% of volume), minted as LP tokens to the PunkSwap feeTo wallet.",
    SupplySideRevenue: "17/25 of the 0.25% swap fee (0.17% of volume), kept by liquidity providers.",
    HoldersRevenue: "No share of the swap fee goes to PUNK holders.",
  },
  "hebeswap": {
    Volume: "Swap volume on HebeSwap pairs on Ethereum Classic.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One third of the 0.3% swap fee (0.1% of volume), minted as LP tokens to the HebeSwap feeTo wallet.",
    ProtocolRevenue: "One third of the 0.3% swap fee (0.1% of volume), minted as LP tokens to the HebeSwap feeTo wallet.",
    SupplySideRevenue: "Two thirds of the 0.3% swap fee (0.2% of volume), kept by liquidity providers.",
    HoldersRevenue: "No share of the swap fee goes to HEBE holders.",
  },
  "cubiswap": {
    Volume: "Swap volume on CUBISwap pairs on opBNB.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One third of the 0.3% swap fee (0.1% of volume), minted as LP tokens to the CUBISwap feeTo wallet.",
    ProtocolRevenue: "One third of the 0.3% swap fee (0.1% of volume), minted as LP tokens to the CUBISwap feeTo wallet.",
    SupplySideRevenue: "Two thirds of the 0.3% swap fee (0.2% of volume), kept by liquidity providers.",
    HoldersRevenue: "No share of the swap fee goes to CUBI holders.",
  },
  "swapfish": {
    Volume: "Swap volume on SwapFish pairs on Arbitrum and BSC.",
    Fees: "Traders pay a 0.17% fee on every swap.",
    UserFees: "Traders pay a 0.17% fee on every swap.",
    Revenue: "40% of the 0.17% swap fee (0.068% of volume), minted as LP tokens to the SwapFish feeTo wallet.",
    ProtocolRevenue: "40% of the 0.17% swap fee (0.068% of volume), minted as LP tokens to the SwapFish feeTo wallet.",
    SupplySideRevenue: "60% of the 0.17% swap fee (0.102% of volume), kept by liquidity providers.",
    HoldersRevenue: "No share of the swap fee goes to FISH holders.",
  },
  "spaceswap": {
    Volume: "Swap volume on SpaceSwap Uniswap V2 pairs on Flare, counted from the standard Swap event (one side per swap).",
    Fees: "0.30% swap fee on SpaceSwap pairs (constant-product 997/1000). This rate has been unchanged since the current factory was deployed on 2026-12-05.",
    UserFees: "Same as Fees: traders pay the 0.30% swap fee.",
    Revenue: "The 0.05% treasury cut (1/6 of the 0.30% fee), accrued to feeTo (SpaceSwap treasury 0xdAf66cDe6A3e77766cc21bE899575c485598Cd48).",
    ProtocolRevenue: "Same as Revenue: the 0.05% treasury cut.",
    SupplySideRevenue: "The remaining 0.25% of each swap, which stays in the pool for liquidity providers.",
    HoldersRevenue: "No share of the swap fee is paid to token holders. FTSO LP rewards sit in a separate rewardReserve and are not counted here.",
  },
  "rocketswap-anubis": {
    Volume: "Swap volume on RocketSwap pairs on Anubis.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One sixth of the 0.3% swap fee (0.05% of volume), minted as LP tokens to the RocketSwap feeTo wallet.",
    ProtocolRevenue: "One sixth of the 0.3% swap fee (0.05% of volume), minted as LP tokens to the RocketSwap feeTo wallet.",
    SupplySideRevenue: "Five sixths of the 0.3% swap fee (0.25% of volume), kept by liquidity providers.",
    HoldersRevenue: "No share of the swap fee goes to token holders.",
  },
  "mochiswap": {
    Volume: "Swap volume on MochiSwap pairs.",
  },
  "phos-swap": {
    Volume: "Swap volume on Phos Swap pairs on Xphere.",
    Fees: "The 0.3% swap fee paid by traders on every swap. Pool fees on pools created by the Phos launchpad are tracked in the Phos launchpad listing.",
    Revenue: "Phos takes no share of the 0.3% swap fee.",
    ProtocolRevenue: "Phos takes no share of the 0.3% swap fee.",
    SupplySideRevenue: "The 0.3% swap fee, kept by liquidity providers.",
  },
  "quainance": {
    Volume: "Swap volume on Quainance pairs on Quai.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "The protocol takes no share of the swap fee.",
    ProtocolRevenue: "The protocol takes no share of the swap fee.",
    HoldersRevenue: "Token holders receive no share of the swap fee.",
    SupplySideRevenue: "The full 0.3% swap fee stays with liquidity providers.",
  },
  "lfgswap-arbitrum": {
    Volume: "Swap volume on LFGSwap pairs on Arbitrum.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One third of the 0.3% swap fee (0.1% of volume) goes to the LFGSwap fee address.",
    ProtocolRevenue: "One third of the 0.3% swap fee (0.1% of volume) goes to the LFGSwap fee address.",
    SupplySideRevenue: "Two thirds of the 0.3% swap fee (0.2% of volume) stay with liquidity providers.",
  },
  "lfgswap-core": {
    Volume: "Swap volume on LFGSwap pairs on Core.",
  },
  "lfgswap": {
    Volume: "Swap volume on LFGSwap pairs on EthereumPoW.",
  },
  "newswap": {
    Volume: "Swap volume on NewSwap pairs on Newton.",
  },
  "youswap": {
    Volume: "Swap volume on YouSwap pairs on BNB Smart Chain and Ethereum. Excludes the Heco deployment.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "The share of the 0.3% swap fee sent to the YouSwap fee address: one sixth on BNB Smart Chain and all of it on Ethereum.",
    ProtocolRevenue: "The share of the 0.3% swap fee sent to the YouSwap fee address: one sixth on BNB Smart Chain and all of it on Ethereum.",
    SupplySideRevenue: "Swap fees left to liquidity providers: five sixths on BNB Smart Chain and none on Ethereum.",
  },
  "manaswap": {
    Volume: "Swap volume on ManaSwap pairs on Hyperliquid.",
  },
  "kwikswap": {
    Volume: "Swap volume on Kwikswap pairs on Ethereum, Polygon, BNB Smart Chain, and Shiden.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the Kwikswap fee address on Ethereum; feeTo is unset on Polygon, BNB Smart Chain, and Shiden.",
    ProtocolRevenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the Kwikswap fee address on Ethereum; feeTo is unset on Polygon, BNB Smart Chain, and Shiden.",
    SupplySideRevenue: "Five sixths of the 0.3% swap fee on Ethereum and 100% on Polygon, BNB Smart Chain, and Shiden stay with liquidity providers.",
  },
  "ezkalibur": {
    Volume: "Swap volume on EZKalibur pairs on zkSync Era.",
  },
  "bamboodefi": {
    Volume: "Swap volume on BambooDeFi pairs on Ethereum, BNB Smart Chain, and Polygon. Excludes the Velas deployment due to RPC getLogs limits.",
    Fees: "Traders pay a 0.3% fee on every swap on BNB Smart Chain and Polygon (Ethereum pairs have mixed 0.1%/0.3% fees and report volume only).",
    UserFees: "Traders pay a 0.3% fee on every swap on BNB Smart Chain and Polygon.",
    Revenue: "One third of the 0.3% swap fee (0.1% of volume) goes to the BambooDeFi fee address on BNB Smart Chain and Polygon.",
    ProtocolRevenue: "One third of the 0.3% swap fee (0.1% of volume) goes to the BambooDeFi fee address on BNB Smart Chain and Polygon.",
    SupplySideRevenue: "Two thirds of the 0.3% swap fee (0.2% of volume) stay with liquidity providers on BNB Smart Chain and Polygon.",
  },
  "spacefi-scroll": {
    Volume: "Swap volume on SpaceFi pairs on Scroll.",
  },
  "andromeada": {
    Volume: "Swap volume on Andromeada pairs on Base.",
    Fees: "Traders pay a 0.01% fee on every swap.",
    UserFees: "Traders pay a 0.01% fee on every swap.",
    Revenue: "Andromeada takes no protocol fee.",
    ProtocolRevenue: "Andromeada takes no protocol fee.",
    SupplySideRevenue: "All 0.01% swap fees accrue to liquidity providers.",
  },
  "pyreswap": {
    Volume: "Swap volume on PyreSwap pairs on BNB Smart Chain, Avalanche, and Fantom.",
    Fees: "Traders pay a 0.7% fee on every swap.",
    UserFees: "Traders pay a 0.7% fee on every swap.",
    Revenue: "Half of the 0.7% swap fee (0.35% of volume) goes to the PyreSwap fee address.",
    ProtocolRevenue: "Half of the 0.7% swap fee (0.35% of volume) goes to the PyreSwap fee address.",
    SupplySideRevenue: "Half of the 0.7% swap fee (0.35% of volume) stays with liquidity providers.",
  },
  "starswap": {
    Volume: "Swap volume on StarSwap pairs on Astar.",
  },
  "foodcourt": {
    Volume: "Swap volume on Foodcourt pairs on BNB Smart Chain. Excludes the dead REI Chain deployment.",
    Fees: "Traders pay a 0.25% fee on every swap.",
    UserFees: "Traders pay a 0.25% fee on every swap.",
    Revenue: "8/25 of the 0.25% swap fee (0.08% of volume) goes to the Foodcourt fee address.",
    ProtocolRevenue: "8/25 of the 0.25% swap fee (0.08% of volume) goes to the Foodcourt fee address.",
    SupplySideRevenue: "17/25 of the 0.25% swap fee (0.17% of volume) stays with liquidity providers.",
  },
  "plunderswap": {
    Volume: "Swap volume on PlunderSwap V2 pairs on Zilliqa.",
  },
  "sumswap": {
    Volume: "Swap volume on Sumswap pairs on Ethereum.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One third of the 0.3% swap fee (0.1% of volume) goes to the Sumswap fee address.",
    ProtocolRevenue: "One third of the 0.3% swap fee (0.1% of volume) goes to the Sumswap fee address.",
    SupplySideRevenue: "Two thirds of the 0.3% swap fee (0.2% of volume) stay with liquidity providers.",
  },
  "mm-finance": {
    Volume: "Swap volume on MM Finance pairs on Cronos.",
    Fees: "Traders pay a 0.17% fee on every swap.",
    UserFees: "Traders pay a 0.17% fee on every swap.",
    Revenue: "Two fifths of the 0.17% swap fee (0.068% of volume) go to the MM Finance fee address.",
    ProtocolRevenue: "Two fifths of the 0.17% swap fee (0.068% of volume) go to the MM Finance fee address.",
    SupplySideRevenue: "Three fifths of the 0.17% swap fee (0.102% of volume) stay with liquidity providers.",
  },
  "binaryswap": {
    Volume: "Swap volume on BinarySwap pairs on opBNB.",
  },
  "burgerswap": {
    Volume: "Swap volume on BurgerSwap pairs on BNB Smart Chain.",
  },
  "convergence": {
    Volume: "Swap volume on Convergence pairs on Ethereum. Excludes the Moonbeam deployment.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the Convergence fee address.",
    ProtocolRevenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the Convergence fee address.",
    SupplySideRevenue: "Five sixths of the 0.3% swap fee (0.25% of volume) stay with liquidity providers.",
  },
  "justmoney": {
    Volume: "Swap volume on JustMoney pairs on BitTorrent, BNB Smart Chain, Ethereum and Polygon. Excludes the Tron deployment.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the JustMoney fee address.",
    ProtocolRevenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the JustMoney fee address.",
    SupplySideRevenue: "Five sixths of the 0.3% swap fee (0.25% of volume) stay with liquidity providers.",
  },
  "fstswap": {
    Volume: "Swap volume from all FstSwap V2 pairs deployed by the FstSwap factory on BNB Smart Chain.",
  },
  "bitblocks-finance-v2": {
    Volume: 'Volume is derived from Swap events emitted by BitBlocks Finance V2 pairs on BNB Smart Chain.',
    Fees: 'Traders pay a 0.25% fee on every V2 swap.',
    UserFees: 'Users pay the full 0.25% swap fee charged by V2 pairs.',
    Revenue: '32% of V2 swap fees go to the protocol while feeTo is enabled on the factory.',
    ProtocolRevenue: '32% of V2 swap fees accrue to the protocol through LP token minting while feeTo is enabled.',
    SupplySideRevenue: 'Liquidity providers receive V2 swap fees minus the protocol share.',
  },
  "bdex-v2": {
    Volume: "Swap volume from all BDEX V2 pools deployed via the V2 factory on BOT Chain.",
    Fees: "Users pay a 0.3% fee on every swap.",
    Revenue: "No protocol fee is taken (factory feeTo is unset), all swap fees go to liquidity providers.",
    ProtocolRevenue: "No protocol fee is taken.",
    SupplySideRevenue: "100% of swap fees are distributed to liquidity providers.",
  },
  "somnex-xyz": {
    Volume: "Swap volume from all Somnex V2 pairs deployed by the Somnex V2 factory on Somnia.",
    Fees: "Users pay a 0.5% fee on every swap.",
  },
  "reddex": {
    Volume: "Swap volume from all Reddex pairs deployed by the Reddex factory on Redbelly.",
    Fees: "User pays 0.3% fees on each swap.",
    UserFees: "User pays 0.3% fees on each swap.",
    Revenue: "Protocol takes 25% of the 0.3% swap fee (0.075% of volume), minted to feeTo on each liquidity event.",
    ProtocolRevenue: "Protocol takes 25% of the 0.3% swap fee (0.075% of volume).",
    SupplySideRevenue: "Liquidity providers keep 75% of the 0.3% swap fee (0.225% of volume).",
    HoldersRevenue: "Token holders receive no revenue.",
  },
  "ionex-v1": {
    Volume: "Swap volume from Ionex classic stable and volatile pools on Plasma.",
    Fees: "Swap fees paid by traders: 0.18% on volatile pools and 0.04% on stable pools, or the pool's own fee where set.",
  },
  "tealswap": {
    Volume: "Swap volume from all Tealswap V2 pairs deployed by the Tealswap factory on Oasys.",
    Fees: "Users pay a 0.5% fee on every swap.",
  },
  "defi-swap": {
    Volume: "Swap volume from Crypto.com DeFi Swap pairs deployed by the DeFi Swap factory on Ethereum, skipping pairs whose estimated pooled value at the window block is under $200.",
    Fees: "Users pay a 0.3% fee on every swap.",
  },
  "melegaswap": {
    Volume: 'Swap volume from MelegaSwap V2 liquidity pairs on BNB Smart Chain.',
    Fees: 'A 0.25% fee is charged on each swap.',
    UserFees: 'Users pay the 0.25% swap fee.',
    Revenue: 'The factory fee recipient is disabled, so the protocol receives no swap-fee revenue.',
    ProtocolRevenue: 'The factory fee recipient is disabled, so protocol revenue is zero.',
    SupplySideRevenue: 'Swap fees accrue to liquidity providers.',
  },
  "ebisus-bay-dex": {
    Volume: "Trading volume on the Cronos Ebisus Bay DEX, measured from one token side of each pool swap using the shared Uniswap V2 liquidity filters; excludes NFT trades.",
    Fees: "Swap fees paid by users"
  },
  "zyberswap-v2": {
    UserFees: "User pays 0.25% fees on each swap.",
    Fees: "A 0.25% of each swap is collected as trading fees",
    Revenue: "Protocol receives 0.1% on each swap.",
    ProtocolRevenue: "Protocol receives 0.1% on each swap.",
    SupplySideRevenue: "0.15% of each swap is distributed among LPs.",
    HoldersRevenue: "No revenue for holders.",
  },
  "icecreamswap": {
    UserFees: "Users pays 0.3% of each swap",
    Fees: "A 0.3% trading fee is collected",
    Revenue: "A 1/6 fees goes to the protocol",
    SupplySideRevenue: "5/6 of trading fees are distributed among liquidity providers.",
  },
  "zkSwap_Finance": {
    Fees: "A 0.2% trading fee is collected",
    UserFees: "Users pays 0.2% of each swap",
    Revenue: "A 0.067% fees goes to the protocol",
    ProtocolRevenue: "A 0.067% fees goes to the protocol",
    SupplySideRevenue: "A 0.133% is distributed proportionally to liquidity providers (ZFLP token holders)",
  },
  "babydogeswap": {
    Fees: "Fees collected from user trading fees",
    UserFees: "Users pays 0.3% of each swap. Different user fee discounts depending on Baby Doge wallet balance (up to 70% off). Calculation made with base 0.3%",
    Revenue: "Up to 0.1% of user fees are distributed to treasury",
    ProtocolRevenue: "Up to 0.1% of user fees are distributed to treasury",
    SupplySideRevenue: "A 0.2% user fees is distributed among LPs",
  },
  "nile-exchange-v1": {
    Fees: "User pays 0.05%, 0.30%, or 1% on each swap.",
    UserFees: "User pays 0.05%, 0.30%, or 1% on each swap.",
    Revenue: "80% fees are collected as revenue.",
    ProtocolRevenue: "Revenue going to the protocol. 5% of collected fees. (is probably right because the distribution is dynamic.)",
    HoldersRevenue: "User fees are distributed among holders. 75% of collected fees. (is probably right because the distribution is dynamic.)",
    SupplySideRevenue: "20% of collected fees are distributed among LPs. (is probably right because the distribution is dynamic.)",
  },
  "purps": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    SupplySideRevenue: '80% swap fees distributed to LPs.',
    Revenue: '20% swap fees collected by Purps.',
    ProtocolRevenue: '20% swap fees collected by Purps.',
  },
  "hunnyswap": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    SupplySideRevenue: '0.18% swap fees distributed to LPs.',
    Revenue: '0.12% swap fees goes to protocol and holders',
    ProtocolRevenue: '0.02% swap fees goes to treasury',
    HoldersRevenue: '0.1%  swap fees goes to LOVE and gXOXO token stakers',
  },
  "hybra-v2": {
    Volume: 'Total swap volume on Hyperliquid and Robinhood.',
    Fees: 'Users paid 0.25% per swap for volatile pairs and 0.02% for stable pairs on Hyperliquid; Robinhood uses the factory rates at the end of each window.',
    UserFees: 'Swap fees paid by users.',
    Revenue: '12% of swap fees on Hyperliquid; the factory referral share goes to the treasury on Robinhood.',
    ProtocolRevenue: 'The protocol share of swap fees goes to the treasury.',
    SupplySideRevenue: 'Swap fees less the protocol share.',
  },
  "superswap-v2": {
    Fees: "User pays 0.3% fees on each swap.",
    UserFees: "User pays 0.3% fees on each swap.",
    SupplySideRevenue: "LPs receive 20% of swap fees.",
    ProtocolRevenue: "Treasury receives 80% of swap fees.",
    Revenue: "Treasury receives 80% of swap fees.",
  },
  "madness-finance": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "archly-finance": {
    Fees: "The trading fees are 0.05%, and can be adjusted from 0.01% up to 0.1%.",
    UserFees: "Currently users pay a trading fee of 0.05%.",
    HoldersRevenue: "veArc voters receive all protocol fees.",
    Revenue: "All trading fees are paid to veArc voters.",
    SupplySideRevenue: "LPs do not earn any revenue from trading fees, only Arc emission decided by veArc voters.",
    ProtocolRevenue: "Treasury does not earn any revenue from trading fees.",
  },
  "pandoraswap": {
    Fees: 'Users pay fees per swap.',
    UserFees: 'Users pay fees per swap.',
    Revenue: 'No revenue.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "auraswap": {
    Fees: 'Users pay 03% per swap.',
    UserFees: 'Users pay 03% per swap.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "solarflare": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    Revenue: 'Solarflare collects 20% swap fees for FLARE buy back.',
    ProtocolRevenue: 'No revenue for Solarflare protocol.',
    HoldersRevenue: 'Solarflare collects 20% swap fees for FLARE buy back.',
    SupplySideRevenue: 'Solarflare distributes 80% swap fees to LPs.',
  },
  "swappi": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    Revenue: 'Swappi collects 32% swap fees for protocol treasury and PPI buy back.',
    ProtocolRevenue: 'Swappi collects 12% swap fees for protocol treasury.',
    HoldersRevenue: 'Swappi collects 20% swap fees for PPI buy back.',
    SupplySideRevenue: 'Swappi distributes 68% swap fees to LPs.',
  },
  "sushiswap-classic": {
    Fees: "SushiSwap charges a flat 0.3% fee",
    UserFees: "Users pay a 0.3% fee on each trade",
    Revenue: "A 0.05% of each trade goes to treasury",
    HoldersRevenue: "Share of swap fee goes to xSUSHI stakers.",
    ProtocolRevenue: "Treasury receives a share of the fees",
    SupplySideRevenue: "Liquidity providers get 5/6 of all trades in their pools",
  },
  "camelot": {
    Fees: 'Trading fees charged on swaps. Camelot V2 is a Uniswap V2 fork with 0.3% swap fee.',
    UserFees: 'Users pay 0.3% fee on each swap.',
    Revenue: 'Portion of trading fees that goes to the protocol (17.5%) and xGRAIL holders (22.5%), totaling 40% of swap fees.',
    ProtocolRevenue: '17.5% of trading fees (5% operating expenses + 12.5% GRAIL buyback/burn).',
    HoldersRevenue: '22.5% of trading fees go to xGRAIL holders via Real Yield Staking.',
    SupplySideRevenue: '60% of trading fees go to liquidity providers.',
  },
  "apeswap": {
    UserFees: "Users pays 0.2% of each swap",
    Fees: "A 0.2% trading fee is collected",
    Revenue: "A 0.05% (bsc and ethereum) or 0.15% (polygon and telos) of the fees goes to treasury, 50% of that fee is used to buyback and burn BANANA, on Telos 25% of the collected fees goes to Telos",
    ProtocolRevenue: "A 0.05% (bsc and ethereum) or 0.15% (polygon) or 0.0375% (telos) of the fees goes to treasury",
    HoldersRevenue: "Of all DEX trading fees earned by ApeSwap, 50% are used to buy back and burn BANANA on a quarterly basis",
    SupplySideRevenue: "A 0.15% (bsc and ethereum) or 0.05% (polygon and telos) is distributed proportionally to all APE-LP token holders",
  },
  "jetswap": {
    Fees: 'Users pay 0.3% on BSC, 0.1% on Fantom, Polygon per swap.',
    UserFees: 'Users pay 0.3% on BSC, 0.1% on Fantom, Polygon per swap.',
    Revenue: 'Protocol collects 16% swap fees on BSC and 50% swap fees on Fantom, Polygon.',
    ProtocolRevenue: 'Protocol collects 16% swap fees on BSC and 50% swap fees on Fantom, Polygon.',
    SupplySideRevenue: '84% swap fees on BSC and 50% swap fees on Fantom, Polygon distributed to LPs.',
  },
  "spookyswap": {
    Fees: "SpookySwap charges a flat 0.2% fee",
    UserFees: "Users pay a 0.2% fee on each trade",
    Revenue: "A 0.03% of each trade goes to treasury",
    HoldersRevenue: "Share of swap fee goes to xBOO stakers.",
    ProtocolRevenue: "Treasury receives a share of the fees",
    SupplySideRevenue: "Liquidity providers get 0.17% of all trades in their pools",
  },
  "elk": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "empiredex": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "swapr": {
    Fees: 'Swap fees paid by users.',
    UserFees: 'Swap fees paid by users.',
    Revenue: '10% swap fees collected by Swapr protocol.',
    ProtocolRevenue: '10% swap fees collected by Swapr protocol.',
    SupplySideRevenue: '90% swap fees distributed to LPs.',
  },
  "swapsicle": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "dackieswap-v2": {
    Fees: "All fees comes from the user.",
    UserFees: "User pays 0.25% fees on each swap.",
    SupplySideRevenue: "LPs receive 0.17% of each swap.",
    Revenue: "Treasury receives 0.08% of each swap.",
    ProtocolRevenue: "Treasury receives 0.08% of each swap.",
  },
  "tethys-finance": {
    Fees: 'Users pay 0.2% per swap',
    UserFees: 'Users pay 0.2% per swap',
    SupplySideRevenue: '70% swap fees distributed to LPs.',
    Revenue: '30% of fees generated from swaps are converted to METIS and distributed to staked TETHYS tokens',
    ProtocolRevenue: 'Protocol collects no revenue',
    HoldersRevenue: '30% of fees generated from swaps are converted to METIS and distributed to staked TETHYS tokens',
  },
  "sphynx": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "sparkdex-v2": {
    Volume: 'Total swap volume',
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue.',
    SupplySideRevenue: 'All swap fees are distributed to LPs.',
  },
  "hyperswap-v2": {
    Fees: "Total swap fees paid by users.",
    Revenue: "8% protocol revenue share and 32% holders revenue share.",
    ProtocolRevenue: "8% of fees collected by the protocol.",
    SupplySideRevenue: "60% of fees distributed to LPs.",
    HoldersRevenue: "32% of fees used for buy-back and burn.",
    UserFees: "Total swap fees paid by users.",
  },
  "fenix-finance": {
    Fees: 'Users pay 0.1% per swap for volitile pools and 0.03% per swap for stable pools.',
    UserFees: 'Users pay 0.1% per swap.',
    Revenue: 'Protocol collects 10% swap fees.',
    ProtocolRevenue: 'Protocol collects 10% swap fees.',
    SupplySideRevenue: '90% swap fees distributes to LPs.',
  },
  "dystopia": {
    Fees: 'Users pay 0.2% per swap.',
    UserFees: 'Users pay 0.2% per swap.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "complus-network": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "gravis": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "mimo": {
    UserFees: "Users pay 0.30% fees on each swap.",
    Fees: "Swap fees paid by users.",
    Revenue: "Mimo Exchange does not collect protocol revenue.",
    ProtocolRevenue: "Mimo Exchange does not collect protocol revenue.",
    SupplySideRevenue: "Swap fees are distributed to liquidity providers.",
    HoldersRevenue: "Mimo Exchange does not distribute swap fees to token holders.",
  },
  "zkswap": {
    Fees: "Total swap fees paided by users.",
    Revenue: "Revenue collected from 100% swap fees.",
    ProtocolRevenue: "Revenue for HyperSwap from 100% swap fees.",
    SupplySideRevenue: "No fees distributed to LPs.",
    UserFees: "Total swap fees paided by users.",
  },
  "titano-swych": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'All swap fees distributes to LPs.',
  },
  "zebra-v1": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'Zebra collects 25% revenue from swap fees.',
    ProtocolRevenue: 'Zebra collects 25% revenue from swap fees.',
    SupplySideRevenue: 'Zebra distributes 75% swap fees to LPs.',
  },
  "zipswap": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "autoshark": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "blue-planet": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "cometh": {
    Fees: 'Users pay 0.5% per swap for most of pairs, 0.01% for stable pairs.',
    UserFees: 'Users pay 0.5% per swap for most of pairs, 0.01% for stable pairs.',
    Revenue: 'No revenue.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "crodex": {
    Fees: 'Users pay 0.3% per swap for most of pairs, 0.01% for stable pairs.',
    UserFees: 'Users pay 0.3% per swap for most of pairs, 0.01% for stable pairs.',
    Revenue: 'No revenue.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "dinosaur-eggs": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "gravity-finance": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "hakuswap": {
    Fees: 'Users pay 0.2% per swap.',
    UserFees: 'Users pay 0.2% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "huckleberry": {
    Fees: 'Users pay 0.3% fees per swap.',
    UserFees: 'Users pay 0.3% fees per swap.',
    Revenue: 'No protocol revenue.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "ocelex-v1": {
    Fees: 'Users pay 0.18% per swap for most of pairs, 0.04% for stable pairs.',
    UserFees: 'Users pay 0.18% per swap for most of pairs, 0.04% for stable pairs.',
    Revenue: 'Protocol collects all swap fees.',
    ProtocolRevenue: 'Protocol collects all swap fees.',
    SupplySideRevenue: 'No swap fees are distributed to LPs.',
  },
  "oolongswap": {
    Fees: 'Users pay 0.3% per swap for most of pairs, 0.01% for stable pairs.',
    UserFees: 'Users pay 0.3% per swap for most of pairs, 0.01% for stable pairs.',
    Revenue: 'Oolongswap collects 1/6 swap fees for protocol treasury.',
    ProtocolRevenue: 'Oolongswap collects 1/6 swap fees for protocol treasury.',
    SupplySideRevenue: 'Oolongswap distributes 5/6 swap fees to LPs.',
  },
  "protofi": {
    Fees: 'Users pay 0.3% per swap.',
    UserFees: 'Users pay 0.3% per swap.',
    Revenue: 'No revenue',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "alienfi": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "benswap": {
    Fees: 'Users pay 0.2% per swap.',
    UserFees: 'Users pay 0.2% per swap.',
    Revenue: 'Protocol collects 25% swap fees.',
    ProtocolRevenue: 'Protocol collects 25% swap fees.',
    SupplySideRevenue: '75% swap fees distributed to LPs.',
  },
  "subzero-zswap": {
    Fees: 'Users pay 0.25% per swap.',
    UserFees: 'Users pay 0.25% per swap.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "pandora": {
    Fees: 'Users pay 0.3% fees per swap.',
    UserFees: 'Users pay 0.3% fees per swap.',
    Revenue: 'No protocol revenue.',
    SupplySideRevenue: 'Swap fees distributed to LPs.',
  },
  "reservoir-tools-amm": {
    Fees: 'Swap fees paid by users on each trade.',
    UserFees: 'User pays fees on each swap.',
    Revenue: 'Protocol has no revenue.',
    ProtocolRevenue: 'Protocol has no revenue.',
    SupplySideRevenue: 'All user fees are distributed among LPs.',
    HoldersRevenue: 'Holders have no revenue.',
  },
  "shapeswap-v2": {
    Fees: 'Swap fees paid by users on each trade.',
    UserFees: 'User pays fees on each swap.',
    Revenue: 'Protocol has no revenue.',
    ProtocolRevenue: 'Protocol has no revenue.',
    SupplySideRevenue: 'All user fees are distributed among LPs.',
    HoldersRevenue: 'Holders have no revenue.',
  },
  "beamswap-classic": {
    UserFees: "User pays 0.30% fees on each swap.",
    Fees: "A 0.30% of each swap is collected as trading fees",
    Revenue: "Protocol receives 0.13% on each swap.",
    ProtocolRevenue: "Protocol receives 0.13% on each swap.",
    SupplySideRevenue: "All user fees are distributed among LPs.",
    HoldersRevenue: "Stakers received $GLINT in staking rewards.",
  },
  "alienbase": {
    Volume: "Swap volume on Alien Base V2.",
    Fees: "Traders pay 0.16% on each swap.",
    UserFees: "Traders pay 0.16% on each swap.",
    Revenue: "Half of swap fees is paid to esALB holders.",
    ProtocolRevenue: "The protocol keeps no V2 swap fees.",
    SupplySideRevenue: "Half of swap fees stays with liquidity providers.",
    HoldersRevenue: "Half of swap fees is paid to esALB holders.",
  },
  "baseswap-v2": {
    Fees: "Traders pay a 0.25% fee on every swap in BaseSwap V2 pairs.",
    UserFees: "All fees are the 0.25% swap fee paid by traders.",
    Revenue: "32% of swap fees (0.08% of volume) go to the BaseSwap protocol.",
    ProtocolRevenue: "The full 32% protocol share is collected by the BaseSwap treasury multisig.",
    SupplySideRevenue: "68% of swap fees (0.17% of volume) stay in the pools for liquidity providers.",
    HoldersRevenue: "No fixed share of swap fees is distributed to BSX/xBSX holders.",
  },
  "swapbased-v2": {
    UserFees: "User pays 0.30% fees on each swap.",
    SupplySideRevenue: "LPs receive 0.25% of each swap.",
    ProtocolRevenue: "Treasury receives 0.05% of each swap.",
    Revenue: "All revenue generated comes from user fees.",
    Fees: "All fees come from the user.",
  },
  "dragonswap-v2": {
    UserFees: "User pays 0.3% fees on each swap.",
    ProtocolRevenue: "Treasury receives 0.06% of each swap.",
    SupplySideRevenue: "LPs receive 0.24% of the fees.",
    Revenue: "All revenue generated comes from user fees.",
    Fees: "All fees comes from the user."
  },
  "metropolis-amm": {
    Fees: "0.3% of the trading volume",
    Revenue: "40% of the swap fees",
    ProtocolRevenue: "10% of the swap fees",
    SupplySideRevenue: "60% of the swap fees",
    HoldersRevenue: "30% of the swap fees",
  },
  "potatoswap": {
    Fees: "PotatoSwap charges a 0.25% swap fee on v2 pools.",
    UserFees: "Users pay a 0.25% swap fee per trade.",
    Revenue: "0.08% of swap volume (the non-LP share) is distributed to vePOT holders.",
    SupplySideRevenue: "Liquidity providers receive 0.17% of swap volume.",
    HoldersRevenue: "0.08% of swap volume is distributed to vePOT holders.",
    ProtocolRevenue: "The protocol does not retain a direct fee share.",
  },
  "wigoswap": {
    Fees: "0.19% swap fee paid by traders.",
    UserFees: "Users pay a 0.19% fee on each swap.",
    Revenue: "0.01% of swap volume is distributed to WIGO stakers.",
    ProtocolRevenue: "The protocol keeps no share of swap fees.",
    HoldersRevenue: "0.01% of swap volume is distributed to WIGO stakers.",
    SupplySideRevenue: "0.18% of swap volume goes to liquidity providers.",
  },
  "vapordex-v1": {
    Fees: "0.29% swap fee, hardcoded in the pair contract.",
    UserFees: "Users pay a 0.29% fee on each swap.",
    Revenue: "The protocol takes no share of swap fees.",
    ProtocolRevenue: "The protocol takes no share of swap fees.",
    SupplySideRevenue: "All swap fees go to liquidity providers.",
    HoldersRevenue: "Holders have no revenue.",
  },
  "butterswap": {
    Volume: "Swap volume on ButterSwap pairs on BNB Smart Chain. Excludes the Heco deployment.",
    Fees: "Traders pay a 0.3% fee on every swap.",
    UserFees: "Traders pay a 0.3% fee on every swap.",
    Revenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the ButterSwap fee address.",
    ProtocolRevenue: "One sixth of the 0.3% swap fee (0.05% of volume) goes to the ButterSwap fee address.",
    SupplySideRevenue: "Five sixths of the 0.3% swap fee (0.25% of volume) stay with liquidity providers.",
  },
  "busta": {
    Volume: "Swap volume on Busta pairs on BNB Smart Chain.",
  },
  "dfs-v2": {
    Volume: "Swap volume on DFS V2 pairs on X Layer.",
  },
}

const deadFromMap: Record<string, string> = {
  "auragi": '2025-06-01',
  "capx": '2026-07-31',
  // DFX V2 is retired (DefiLlama lists it with a dead URL; DFX V3 is the live product).
  // Last recorded V2 volume 2025-11-15, and the goldsky dfx-v2 subgraphs were deleted (404).
  "dfx-finance": '2025-11-16',
  "fcon-dex": '2023-12-12',
  "metavault-amm-v2": '2025-06-04',
  "beamswap": "2025-08-12",
  "wagyuswap": "2026-03-16",
  "zircon-gamma": '2023-03-26',
  "velocimeter-v2": "2026-05-17",
  "astroswap": "2023-08-06",
  "jswap": '2023-03-03',
  "okcswap": '2025-10-22',
  "bcswap": '2026-10-27',
  "vanillaswap-v2": '2026-11-14',
  // Meter halted at block 100768776 on 2026-09-24 after an exploit; blocks after 100731417 may not be honored
  "voltswap-v1": '2026-09-24',
  "voltswap-v2": '2026-09-24',
  // Zilliqa shut down for good: no transactions since block 42940800 (2026-12-18 19:40 UTC), ZIL moved to Ethereum
  "plunderswap": '2026-12-18',
}

// Fees-specific configs (same protocol name may have different config for fees vs dexs)
const feesConfigs: Record<string, Record<string, any>> = {
  "merchant-moe-dex": {
    [CHAIN.MANTLE]: { factory: '0x5bef015ca9424a7c07b68490616a4c1f094bedec', revenueRatio: 0.05 / 0.3 },
  },
  "hydrometer": {
    [CHAIN.BASE]: { factory: '0xF60caCf0A3daa5B6a79ca6594BEF38F85391AE0A', swapEvent: velodromeSwapEvent, voter: '0x0207F9fee1e4F787f7d9F07d07401199cBb27a3F', maxPairSize: 65 },
  },
  "keller": {
    [CHAIN.SCROLL]: { factory: '0xbc83f7dF70aE8A3e4192e1916d9D0F5C2ee86367', voter: '0x30f827DECe6F25c74F37d0dD45bC245d893266e6' },
  },
  "Viridian": {
    [CHAIN.CORE]: { factory: '0xb54a83cfEc6052E05BB2925097FAff0EC22893F3', voter: '0xbB7855fA0Ad297EC6e4aa1d4BE30f148447eD68c' },
  },
  "abcdefx": {
    [CHAIN.FANTOM]: { factory: '0x01f43d2a7f4554468f77e06757e707150e39130c' },
    [CHAIN.KCC]: { factory: '0x01f43d2a7f4554468f77e06757e707150e39130c' },
    [CHAIN.KAVA]: { factory: '0x01f43d2a7f4554468f77e06757e707150e39130c' },
  },
  "chronos": {
    [CHAIN.ARBITRUM]: { factory: '0xCe9240869391928253Ed9cc9Bcb8cb98CB5B0722' },
  },
  "equilibre-exchange": {
    [CHAIN.KAVA]: { factory: '0xA138FAFc30f6Ec6980aAd22656F2F11C38B56a95' },
  },
  'tomb-swap': {
    [CHAIN.FANTOM]: { factory: '0xE236f6890F1824fa0a7ffc39b1597A5A6077Cfe9' },
  },
  "pearlfi": {
    [CHAIN.POLYGON]: { factory: '0xEaF188cdd22fEEBCb345DCb529Aa18CA9FcB4FBd' },
  },
  "nuri-exchange-v1": {
    [CHAIN.SCROLL]: { factory: '0xAAA16c016BF556fcD620328f0759252E29b1AB57' },
  },
  "capx": {
    [CHAIN.CAPX]: { factory: '0x5C5A750681708599A77057Fe599c1a7942dcc086', fees: 0.01, revenueRatio: 0.9, protocolRevenueRatio: 0.9, allowReadPairs: true, start: '2025-11-16' },
  },
  "beamswap": {
    [CHAIN.MOONBEAM]: { factory: '0x985BcA32293A7A496300a48081947321177a86FD', userFeesRatio: 1, revenueRatio: 0.13 / 0.30, protocolRevenueRatio: 0.13 / 0.30 },
  },
  "fwx-dex": {
    [CHAIN.AVAX]: { factory: '0x2131Bdb0E0B451BC1C5A53F2cBC80B16D43634Fa', fees: 0.001, start: '2024-06-06' },
    [CHAIN.BASE]: { factory: '0x3512DA8F30D9AE6528e8e0787663C14Fe263Fbea', fees: 0.0025, start: '2024-09-04' },
  },
  "honeyswap": {
    [CHAIN.POLYGON]: { factory: '0x03daa61d8007443a6584e3d8f85105096543c19c', start: '2021-05-28' },
    [CHAIN.XDAI]: { factory: '0xa818b4f111ccac7aa31d0bcc0806d64f2e0737d7', start: '2020-09-04' },
  },
  "shibaswap": {
    [CHAIN.ETHEREUM]: { factory: '0x115934131916c8b277dd010ee02de363c09d037c', start: '2021-07-06' },
  },
  "biswap": {
    [CHAIN.BSC]: { factory: '0x858e3312ed3a876947ea49d572a7c42de08af7ee', fees: 0.002, start: '2021-05-24' },
  },
  'bcswap': {
    [CHAIN.BCYPHER]: { factory: '0x927bf500361987b365f6d0ff38c1d45155f4975c', start: '2026-01-01' }
  },
  "velox": {
    [CHAIN.BASE]: { factory: "0xa28dBAE4D926067F4c343aA8071e833b04C8b99E", fees: 0.0001, start: "2026-03-08" }
  }
}

const feesMethodologyMap: Record<string, any> = {
  "abcdefx": {
    UserFees: "Users pay a Trading fee on each swap, including Flash Loans.",
    Fees: "Net Trading fees paid by all ABcDeFx users.",
    Revenue: "100% of the trading fee is collected by Protocol.",
    ProtocolRevenue: "100% of the trading fee is collected by Protocol Treasury.",
    HoldersRevenue: "100% of Trade Fees is used to buyback ELITE.",
    SupplySideRevenue: "0% of trading fees are distributed among liquidity providers.",
  },
  "capx": {
    UserFees: "Users pay 1% of each swap",
    Fees: "A 1% trading fee is collected on all swaps",
    Revenue: "90% of the fees (0.9% of volume) goes to protocol treasury",
    ProtocolRevenue: "0.9% of trading volume goes to protocol treasury at 0x87b8F64BE420353d927aBF149EA62B68d45e8CE8",
    SupplySideRevenue: "10% of the fees (0.1% of volume) is distributed to liquidity providers",
  },
}

// --- Subgraph-based adapter configs ---
// These use univ2Adapter2 (subgraph queries) instead of on-chain log parsing.
// Each entry maps a protocol name to its subgraph configuration.
interface SubgraphProtocolConfig {
  endpoints: { [chain: string]: string };
  factoriesName?: string;
  totalVolume?: string;
  totalFeesField?: string | null;
  feeConfig?: {
    totalFees?: number;
    protocolFees?: number;
    revenue?: number;
    userFees?: number;
    supplySideRevenue?: number;
    holdersRevenue?: number;
  };
  start?: string | number;
  perChainStart?: { [chain: string]: string | number };
  methodology?: any;
  deadFrom?: string;
}

const subgraphConfigs: Record<string, SubgraphProtocolConfig> = {
  "minerswap": {
    endpoints: {
      [CHAIN.ETHEREUM]: "https://subgraph.minerswap.fi/subgraphs/name/pancakeswap/exchange",
    },
    factoriesName: "pancakeFactories",
  },
  "neby-dex": {
    endpoints: {
      [CHAIN.SAPPHIRE]: "https://graph.api.neby.exchange/dex",
    },
    factoriesName: "factories",
    deadFrom: "2026-02-11",
  },
  "pyeswap": {
    endpoints: {
      [CHAIN.BSC]: sdk.graph.modifyEndpoint('56dMe6VDoxCisTvkgXw8an3aQbGR8oGhR292hSu6Rh3K'),
    },
    factoriesName: "pyeFactories",
    start: '2022-08-19',
    deadFrom: '2023-05-30'
  },
  "savmswap": {
    endpoints: {
      [CHAIN.SVM]: "https://subgraph.8gr.xyz/subgraphs/name/savmswap/savmswap",
    },
    start: '2024-03-26',
  },
  "sharkswap": {
    endpoints: {
      [CHAIN.SX]: "https://rollup-graph.sx.technology/subgraphs/name/sharkswap/exchange",
    },
    factoriesName: "factories",
    totalVolume: "volumeUSD",
  },
  "solidlydex": {
    endpoints: {
      [CHAIN.ETHEREUM]: sdk.graph.modifyEndpoint('4GX8RE9TzEWormbkayeGj4NQmmhYE46izVVUvXv8WPDh'),
    },
    start: '2022-12-31',
  },
  "sonic-market-cpmm": {
    endpoints: {
      [CHAIN.SONIC]: "https://subgraph.satsuma-prod.com/f6a8c4889b7b/clober/cpmm-v2-subgraph-sonic-mainnet/api",
    },
    deadFrom: "2025-12-07"
  },
  "stellaswap-v3": {
    endpoints: {
      [CHAIN.MOONBEAM]: sdk.graph.modifyEndpoint('85R1ZetugVABa7BiqKFqE2MewRuJ8b2SaLHffyTHDAht'),
    },
    factoriesName: "factories",
    totalVolume: "totalVolumeUSD",
    start: '2023-01-05',
  },
  "step-exchange": {
    endpoints: {
      [CHAIN.STEP]: "https://graph.step.network/subgraphs/name/stepapp/stepex",
    },
    factoriesName: "stepExFactories",
  },
  "ubeswap": {
    endpoints: {
      [CHAIN.CELO]: sdk.graph.modifyEndpoint('JWDRLCwj4H945xEkbB6eocBSZcYnibqcJPJ8h9davFi'),
    },
    factoriesName: "ubeswapFactories",
    start: '2021-03-01',
  },
  "wanswap-dex": {
    endpoints: {
      [CHAIN.WAN]: "https://thegraph.one/subgraphs/name/wanswap/wanswap-subgraph-3",
    },
    start: '2021-09-22',
  },
  "yokaiswap": {
    endpoints: {
      [CHAIN.GODWOKEN]: "https://v0.yokaiswap.com/subgraphs/name/yokaiswap/exchange",
      [CHAIN.GODWOKEN_V1]: "https://www.yokaiswap.com/subgraphs/name/yokaiswap/exchange",
    },
    factoriesName: "yokaiFactories",
    deadFrom: "2025-12-31",
  },
  "zircon-gamma": {
    endpoints: {
      [CHAIN.MOONRIVER]: "https://api.thegraph.com/subgraphs/name/reshyresh/zircon-alpha",
    },
    start: '2022-09-15',
  },
  "canary": {
    endpoints: {
      [CHAIN.AVAX]: sdk.graph.modifyEndpoint('An3x5Mz4YXEERomXYC4AhGgNhRthPFXNYDnrMCjrAJe'),
    },
    factoriesName: "canaryFactories",
  },
  "candyswap": {
    endpoints: {
      [CHAIN.MEER]: "https://subgraph.candyswap.exchange/subgraphs/name/exchange",
    },
    factoriesName: "pancakeFactories",
    start: '2022-09-12',
    deadFrom: '2025-08-20'
  },
  "cytoswap": {
    endpoints: {
      [CHAIN.HELA]: "https://subgraph.snapresearch.xyz/subgraphs/name/cytoswap-mainnet",
    },
    factoriesName: "factories",
    totalVolume: "totalVolumeUSD",
    start: '2024-05-10',
  },
  "dfx-finance": {
    endpoints: {
      [CHAIN.ETHEREUM]: "https://api.goldsky.com/api/public/project_clasdk93949ub0h10a9lf9pkq/subgraphs/dfx-v2/latest/gn",
      [CHAIN.POLYGON]: "https://api.goldsky.com/api/public/project_clasdk93949ub0h10a9lf9pkq/subgraphs/dfx-v2-polygon/latest/gn",
    },
    factoriesName: "dfxfactoryV2S",
    totalVolume: "totalVolumeUSD",
    start: '2021-05-19',
  },
  "fathom-dex": {
    endpoints: {
      [CHAIN.XDC]: "https://xinfin-graph.fathom.fi/subgraphs/name/dex-subgraph",
    },
    factoriesName: "fathomSwapFactories",
    start: '2023-04-28',
    deadFrom: "2026-08-05"
  },
  "fwx-dex": {
    endpoints: {
      [CHAIN.AVAX]: "https://subgraphs.fwx.finance/avac/subgraphs/name/fwx-exchange-avac",
      [CHAIN.BASE]: "https://subgraphs.fwx.finance/base/subgraphs/name/fwx-exchange-base-prod",
    },
    factoriesName: "pancakeDayDatas",
    start: '2024-06-06',
    deadFrom: '2025-05-05'
  },
  "fx-swap": {
    endpoints: {
      [CHAIN.FUNCTIONX]: "https://graph-node.functionx.io/subgraphs/name/subgraphFX2",
    },
    factoriesName: "fxswapFactories",
  },
  "hercules": {
    endpoints: {
      [CHAIN.METIS]: "https://metisapi.0xgraph.xyz/subgraphs/name/amm-subgraph-andromeda/",
    },
    start: '2024-03-11',
  },
  "hiveswap-v3": {
    endpoints: {
      [CHAIN.MAP]: "https://graph.mapprotocol.io/subgraphs/name/hiveswap/exchange-v3",
    },
    factoriesName: "factories",
    totalVolume: "totalVolumeUSD",
    start: '2024-01-30',
    // MAP chain halted at block 26852733 (2026-10-31 10:32 UTC), all RPCs down; last swap 2026-10-21, under $1k/month since July 2026
    deadFrom: '2026-10-31',
  },
  "hiveswap": {
    endpoints: {
      [CHAIN.MAP]: "https://makalu-graph.maplabs.io/subgraphs/name/map/hiveswap2",
    },
    start: '2022-07-16',
    // MAP chain halted at block 26852733 (2026-10-31 10:32 UTC), all RPCs down; last swap 2026-10-21, under $1k/month since July 2026
    deadFrom: '2026-10-31',
  },
  "levinswap": {
    endpoints: {
      [CHAIN.XDAI]: sdk.graph.modifyEndpoint('2gNP6y1kTvg6aAhus8DU8DyGS1cn5TvGD3S6VjjXCZZC'),
    },
    start: '2021-01-16',
  },
  "lif3-swap": {
    endpoints: {
      [CHAIN.TOMBCHAIN]: "https://graph-node.lif3.com/subgraphs/name/lifeswap",
    },
    deadFrom: "2026-04-20",
  },
  // "katana": {
  //   endpoints: {
  //     [CHAIN.RONIN]: "https://defillama.axiedao.org/graphql/katana",
  //   },
  //   factoriesName: "katanaFactories",
  //   totalVolume: "totalVolumeUSD",
  //   feeConfig: {
  //     totalFees: 0.003,
  //     protocolFees: 0.0005,
  //     supplySideRevenue: 0.0025,
  //     revenue: 0.0005,
  //     userFees: 0.003,
  //   },
  //   start: '2021-11-01',
  // },
  "pulsex-v2": {
    endpoints: {
      [CHAIN.PULSECHAIN]: "https://graph.pulsechain.com/subgraphs/name/pulsechain/pulsexv2",
    },
    factoriesName: "pulseXFactories",
    feeConfig: {
      totalFees: 0.0029,
      protocolFees: 0.0007 * 0.1439,
      supplySideRevenue: 0.0022,
      holdersRevenue: 0.0007 * 0.8561,
      revenue: 0.0007,
      userFees: 0.0029,
    },
    start: '2023-05-25',
  },
  "pulsex-v1": {
    endpoints: {
      [CHAIN.PULSECHAIN]: "https://graph.pulsechain.com/subgraphs/name/pulsechain/pulsex",
    },
    factoriesName: "pulseXFactories",
    totalVolume: "totalVolumeUSD",
    feeConfig: {
      totalFees: 0.0029,
      protocolFees: 0.0029 * 0.1439,
      supplySideRevenue: 0,
      holdersRevenue: 0.0029 * 0.8561,
      revenue: 0.0029,
      userFees: 0.0029,
    },
    start: '2023-05-13',
  },
  "snap-v3": {
    endpoints: {
      [CHAIN.TAC]: "https://api.goldsky.com/api/public/project_cltyhthusbmxp01s95k9l8a1u/subgraphs/cl-analytics-tac/v1.0.1/gn",
    },
    factoriesName: "factories",
    totalFeesField: "totalFeesUSD",
    // TAC chain halted at block 30689463 (2026-12-21 11:21 UTC), all RPCs down
    deadFrom: '2026-12-21',
  },
  "cypher-v2": {
    endpoints: {
      [CHAIN.ETHEREUM]: sdk.graph.modifyEndpoint('BTCmD66QoqG2f3pirgYmKWgc2LWgw4F4bEavsupxkS2h'),
    },
    totalVolume: "totalVolumeUSD",
    totalFeesField: "totalFeeUSD",
    start: '2025-11-22',
  },
  "kura-v2": {
    endpoints: {
      [CHAIN.SEI]: "https://api.goldsky.com/api/public/project_cm9ghm7cnxuaa01x5g6pfchp7/subgraphs/sei/2/gn",
    },
    factoriesName: "legacyFactories",
    totalFeesField: "totalFeeUSD",
    deadFrom: "2026-01-15",
  },
  "thena-integral": {
    endpoints: {
      [CHAIN.BSC]: sdk.graph.modifyEndpoint('BoHp9H2rGzVFPiqc56PJ1Gw7EPDaiHMcupsUuksMGp2K'),
    },
    factoriesName: "factories",
    totalVolume: "totalVolumeUSD",
    start: '2024-11-18',
  },
  "thena-v3": {
    endpoints: {
      [CHAIN.BSC]: sdk.graph.modifyEndpoint('Hnjf3ipVMCkQze3jmHp8tpSMgPmtPnXBR38iM4ix1cLt'),
    },
    factoriesName: "factories",
    totalVolume: "totalVolumeUSD",
    start: '2023-04-13',
  },
  "thena": {
    endpoints: {
      [CHAIN.BSC]: sdk.graph.modifyEndpoint('FKEt2N5VmSdEYcz7fYLPvvnyEUkReQ7rvmXzs6tiKCz1'),
    },
    factoriesName: "factories",
    totalVolume: "totalVolumeUSD",
    start: '2023-01-04',
  },
  // "vvs-finance": {  // moved to uniSubgraph common with fee adapter
  //   endpoints: {
  //     [CHAIN.CRONOS]: "https://graph.cronoslabs.com/subgraphs/name/vvs/exchange",
  //   },
  //   factoriesName: "vvsFactories",
  //   totalVolume: "totalVolumeUSD",
  //   start: '2021-09-19',
  // },
  "h2-finance-v3": {
    endpoints: {
      [CHAIN.CRONOS_ZKEVM]: "https://api.goldsky.com/api/public/project_clwrfupe2elf301wlhnd7bvva/subgraphs/h2-exchange-v3-cronos-zkevm/latest/gn",
    },
    factoriesName: "factories",
    start: '2024-08-14',
  },
  "h2-finance": {
    endpoints: {
      [CHAIN.CRONOS_ZKEVM]: "https://api.goldsky.com/api/public/project_clwrfupe2elf301wlhnd7bvva/subgraphs/h2-exchange-v2-cronos-zkevm/latest/gn",
    },
    factoriesName: "vvsFactories",
    totalVolume: "totalVolumeUSD",
    start: '2024-08-14',
  },
  "hercules-v3": {
    endpoints: {
      [CHAIN.METIS]: "https://metisapi.0xgraph.xyz/subgraphs/name/cryptoalgebra/analytics",
    },
    factoriesName: "factories",
    totalVolume: "totalVolumeUSD",
    start: '2023-11-03',
  },
  // "pangolin": {  // moved to uniSubgraph
  //   endpoints: {
  //     [CHAIN.AVAX]: sdk.graph.modifyEndpoint('CPXTDcwh6tVP88QvFWW7pdvZJsCN4hSnfMmYeF1sxCLq'),
  //   },
  //   factoriesName: "pangolinFactories",
  //   totalVolume: "totalVolumeUSD",
  //   start: '2022-01-21',
  // },
  // "pharaoh-exchange": {
  //   endpoints: {
  //     [CHAIN.AVAX]: sdk.graph.modifyEndpoint('NFHumrUD9wtBRnZnrvkQksZzKpic26uMM5RbZR56Gns'),
  //   },
  //   factoriesName: "factories",
  //   totalVolume: "totalVolumeUSD",
  //   start: '2023-12-12',
  // },
}

// Build subgraph-based adapters into SimpleAdapter format
function buildSubgraphAdapter(config: SubgraphProtocolConfig): SimpleAdapter {
  const chains = Object.keys(config.endpoints)
  const fetch = univ2Adapter2({
    endpoints: config.endpoints,
    factoriesName: config.factoriesName,
    totalVolume: config.totalVolume,
    totalFeesField: config.totalFeesField ?? undefined as any,
    feeConfig: config.feeConfig,
  })

  const adapter: SimpleAdapter = {
    version: 2,
    fetch,
    chains,
  }

  if (config.start) (adapter as any).start = config.start
  if (config.methodology) (adapter as any).methodology = config.methodology
  if (config.deadFrom) (adapter as any).deadFrom = config.deadFrom

  return adapter
}

// Build dex protocols
const protocols: Record<string, any> = {}
for (const [name, config] of Object.entries(configs)) {
  const adapter = uniV2Exports(config, optionsMap[name])
  adapter.skipBreakdownValidation = true // allow old protocols return only fees
  if (methodologyMap[name]) adapter.methodology = methodologyMap[name]
  if (Object.values(config).some(({ customLogic }) => customLogic === grossSwapFeesOnly || customLogic === burgerSwapFees)) {
    adapter.methodology = { Fees: swapFeeMethodology, ...methodologyMap[name] }
    adapter.breakdownMethodology = { Fees: { [swapFeeLabel]: swapFeeMethodology } }
  }
  if (deadFromMap[name]) adapter.deadFrom = deadFromMap[name]
  protocols[name] = adapter
}

// Build subgraph dex protocols
for (const [name, config] of Object.entries(subgraphConfigs)) {
  const adapter = buildSubgraphAdapter(config)
  if (deadFromMap[name]) adapter.deadFrom = deadFromMap[name]
  protocols[name] = adapter
}

// Build fees protocols
const feesProtocols: Record<string, any> = {}
for (const [name, config] of Object.entries(feesConfigs)) {
  const adapter = uniV2Exports(config)
  adapter.skipBreakdownValidation = true // allow old protocols return only fees
  if (feesMethodologyMap[name]) adapter.methodology = feesMethodologyMap[name]
  if (deadFromMap[name]) adapter.deadFrom = deadFromMap[name]
  feesProtocols[name] = adapter
}

protocols['bdex-v2'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['bdex-v2'].Fees },
  UserFees: { 'Trading fees': 'Equals total swap fees paid by users.' },
  Revenue: { 'Protocol fees': methodologyMap['bdex-v2'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['bdex-v2'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['bdex-v2'].SupplySideRevenue },
}

protocols['baseswap-v2'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "0.25% swap fee paid by traders on BaseSwap V2 pairs." },
  UserFees: { 'Trading fees': "0.25% swap fee paid by traders per trade." },
  Revenue: { 'Protocol fees': "32% of swap fees (0.08% of volume) going to the BaseSwap protocol." },
  ProtocolRevenue: { 'Protocol fees': "32% of swap fees (0.08% of volume) collected by the BaseSwap treasury multisig." },
  SupplySideRevenue: { 'LP fees': "68% of swap fees (0.17% of volume) kept by liquidity providers." },
  HoldersRevenue: { 'Tokenholder fees': "No fixed share of swap fees goes to BSX/xBSX holders." },
}

protocols['alienbase'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "0.16% swap fee." },
  UserFees: { 'Trading fees': "0.16% swap fee." },
  Revenue: { 'Protocol fees': "Half of swap fees, paid to esALB holders." },
  SupplySideRevenue: { 'LP fees': "Half of swap fees, kept by liquidity providers." },
  HoldersRevenue: { 'Tokenholder fees': "Half of swap fees, paid to esALB holders." },
}

protocols['potatoswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "0.25% swap fee paid by users on PotatoSwap v2 pools." },
  UserFees: { 'Trading fees': "0.25% swap fee paid by users per trade." },
  Revenue: { 'Protocol fees': "0.08% of swap volume (non-LP share) going to vePOT holders." },
  SupplySideRevenue: { 'LP fees': "0.17% of swap volume distributed to liquidity providers." },
  HoldersRevenue: { 'Tokenholder fees': "0.08% of swap volume distributed to vePOT holders." },
}

protocols['melegaswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'The 0.25% fee charged on each token swap.' },
  UserFees: { 'Trading fees': 'The full 0.25% swap fee paid by users.' },
  Revenue: { 'Protocol fees': 'Protocol-retained swap fees; zero while the factory fee recipient is disabled.' },
  ProtocolRevenue: { 'Protocol fees': 'Protocol-retained swap fees; zero while the factory fee recipient is disabled.' },
  SupplySideRevenue: { 'LP fees': 'Swap fees accruing to liquidity providers.' },
}

// RH has no referral program: Pair._update0/_update1 send MAX_REFERRAL_FEE to the treasury in dibs.
// Factory: https://robinhoodchain.blockscout.com/address/0x76c1D39C33b773ABe8fBDD6253f4D09B735b2e7b
protocols['hybra-v2'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['hybra-v2'].Fees },
  UserFees: { 'Trading fees': methodologyMap['hybra-v2'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['hybra-v2'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['hybra-v2'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['hybra-v2'].SupplySideRevenue },
}
protocols['hybra-v2'].adapter[CHAIN.ROBINHOOD].fetch = async (options: FetchOptions) => {
  const config = configs['hybra-v2'][CHAIN.ROBINHOOD]
  const volatileFee = await options.api.call({ target: config.factory, abi: 'uint256:volatileFee' })
  const stableFee = await options.api.call({ target: config.factory, abi: 'uint256:stableFee' })
  const referralFee = await options.api.call({ target: config.factory, abi: 'uint256:MAX_REFERRAL_FEE' })
  const revenueRatio = Number(referralFee) / 10000
  return getUniV2LogAdapter({
    ...config, fees: Number(volatileFee) / 10000, stableFees: Number(stableFee) / 10000,
    revenueRatio, protocolRevenueRatio: revenueRatio,
  })(options)
}

protocols['somnex-xyz'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['somnex-xyz'].Fees },
}
protocols['somnex-xyz'].adapter[CHAIN.SOMNIA].fetch = async (options: FetchOptions) =>
  getUniV2LogAdapter(configs['somnex-xyz'][CHAIN.SOMNIA])({ ...options, getLogs: getLogsSplitAtCap(options) })

protocols['reddex'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['reddex'].Fees },
  UserFees: { 'Trading fees': methodologyMap['reddex'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['reddex'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['reddex'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['reddex'].SupplySideRevenue },
  HoldersRevenue: { 'Tokenholder fees': methodologyMap['reddex'].HoldersRevenue },
}
protocols['reddex'].adapter[CHAIN.REDBELLY].fetch = async (options: FetchOptions) =>
  getUniV2LogAdapter(configs['reddex'][CHAIN.REDBELLY])({
    ...options,
    getLogs: async ({ targets, flatten = true, ...params }: any) => {
      const results = []
      for (const target of targets) results.push(await options.getLogs({ ...params, target, maxBlockRange: 80 }))
      return flatten ? results.flat() : results
    },
  })

// For RPCs that cannot serve one getLogs per pair: scan the window once by Swap topic in maxBlockRange-block chunks
// and hand each pair its own logs, in the per-target shape getUniV2LogAdapter expects.
const getLogsByTopicScan = (options: FetchOptions, maxBlockRange: number) =>
  async ({ targets, flatten = true, onlyArgs = true, ...params }: any) => {
    const logs = await options.getLogs({ ...params, noTarget: true, onlyArgs: false, maxBlockRange })
    const byPair: Record<string, any[]> = {}
    for (const log of logs) (byPair[log.address.toLowerCase()] ??= []).push(onlyArgs ? log.args : log)
    const results = targets.map((pair: string) => byPair[pair.toLowerCase()] ?? [])
    return flatten ? results.flat() : results
  }

// ENI RPCs allow about 10 eth_getLogs per 10 s per IP, shared across hosts, so one call per pool (~42 per hourly
// window) 429s. They also answer a range with only the logs of its first 2,000 blocks and no error (a 3,500-block
// hourly window lost about half its swaps). Instead, scan the window once by Swap topic in 1,800-block chunks
// (the SDK pads each with 10 blocks per side) and hand each pair its own logs. In a 4,000-block sample (2026-11-08)
// only 8 contracts emitted this Swap topic chain-wide, so the scan returns little beyond the factory's pairs.
const ENI_LOG_CHUNK_BLOCKS = 1800
protocols['daoaas-swap'].adapter[CHAIN.ENI].fetch = async (options: FetchOptions) =>
  getUniV2LogAdapter(configs['daoaas-swap'][CHAIN.ENI])({ ...options, getLogs: getLogsByTopicScan(options, ENI_LOG_CHUNK_BLOCKS) })

const ZILLIQA_LOG_CHUNK_BLOCKS = 30
protocols['plunderswap'].adapter[CHAIN.ZILLIQA].fetch = async (options: FetchOptions) =>
  getUniV2LogAdapter(configs['plunderswap'][CHAIN.ZILLIQA])({ ...options, getLogs: getLogsByTopicScan(options, ZILLIQA_LOG_CHUNK_BLOCKS) })

// QOM Chain limits eth_getLogs to 10,000 blocks. Scan the Swap topic once per 5,000-block chunk for its ~10 pairs
// instead of one query per pair, leaving headroom for SDK block padding, and keep only pairs from the QomSwap factory.
protocols['qomswap'].adapter[CHAIN.QOM_CHAIN].fetch = async (options: FetchOptions) =>
  getUniV2LogAdapter(configs['qomswap'][CHAIN.QOM_CHAIN])({ ...options, getLogs: getLogsByTopicScan(options, 5000) })

protocols['qomswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': "Trading fees paid by swappers." },
  UserFees: { 'Token Swap Fees': "Trading fees paid by swappers." },
  Revenue: { 'Protocol Fees': "Share of swap fees accrued by the protocol." },
  ProtocolRevenue: { 'Protocol Fees': "Share of swap fees accrued by the protocol." },
  HoldersRevenue: { 'Protocol Fees': "Swap fees distributed directly to token holders." },
  SupplySideRevenue: { 'LP Fees': "Share of swap fees accrued by liquidity providers." },
}

// This contract's same-transaction round trips through this pool produce no net DAI trade.
protocols['rocketswap-anubis'].adapter[CHAIN.ANUBI].fetch = async (options: FetchOptions) =>
  getUniV2LogAdapter(configs['rocketswap-anubis'][CHAIN.ANUBI])({
    ...options,
    getLogs: async ({ targets, flatten = true, ...params }: any) => {
      const grouped = await options.getLogs({ ...params, targets, flatten: false, onlyArgs: false })
      const pair = '0x32a4586797e3f561f41c0f47ca57ed08d64f3dc0'
      const account = '0x92b53785090f6fe0717ca3cf5db8f8040d3b070b'
      const cleaned = grouped.map((logs: any[], index: number) => {
        if (targets[index].toLowerCase() !== pair) return logs.map(log => log.args)
        const byTx = new Map<string, any[]>()
        logs.forEach(log => {
          if (log.args.to.toLowerCase() !== account) return
          const entries = byTx.get(log.transactionHash) || []
          entries.push(log)
          byTx.set(log.transactionHash, entries)
        })
        const excluded = new Set<any>()
        byTx.forEach(entries => {
          if (entries.length !== 2) return
          const [a, b] = entries.map(log => log.args)
          if (BigInt(a.amount0In) > BigInt(b.amount0Out) && BigInt(a.amount1Out) > 0n &&
              BigInt(a.amount1Out) === BigInt(b.amount1In) && BigInt(a.amount0Out) === 0n &&
              BigInt(a.amount1In) === 0n && BigInt(b.amount0In) === 0n && BigInt(b.amount1Out) === 0n)
            entries.forEach(log => excluded.add(log))
        })
        return logs.filter(log => !excluded.has(log)).map(log => log.args)
      })
      return flatten ? cleaned.flat() : cleaned
    },
  })

protocols['punkswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['punkswap'].Fees },
  UserFees: { 'Trading fees': methodologyMap['punkswap'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['punkswap'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['punkswap'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['punkswap'].SupplySideRevenue },
  HoldersRevenue: { 'Tokenholder fees': methodologyMap['punkswap'].HoldersRevenue },
}

protocols['swapfish'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['swapfish'].Fees },
  UserFees: { 'Trading fees': methodologyMap['swapfish'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['swapfish'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['swapfish'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['swapfish'].SupplySideRevenue },
  HoldersRevenue: { 'Tokenholder fees': methodologyMap['swapfish'].HoldersRevenue },
}

protocols['hebeswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['hebeswap'].Fees },
  UserFees: { 'Trading fees': methodologyMap['hebeswap'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['hebeswap'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['hebeswap'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['hebeswap'].SupplySideRevenue },
  HoldersRevenue: { 'Tokenholder fees': methodologyMap['hebeswap'].HoldersRevenue },
}

protocols['cubiswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['cubiswap'].Fees },
  UserFees: { 'Trading fees': methodologyMap['cubiswap'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['cubiswap'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['cubiswap'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['cubiswap'].SupplySideRevenue },
  HoldersRevenue: { 'Tokenholder fees': methodologyMap['cubiswap'].HoldersRevenue },
}

protocols['rocketswap-anubis'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['rocketswap-anubis'].Fees },
  UserFees: { 'Trading fees': methodologyMap['rocketswap-anubis'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['rocketswap-anubis'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['rocketswap-anubis'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['rocketswap-anubis'].SupplySideRevenue },
  HoldersRevenue: { 'Tokenholder fees': methodologyMap['rocketswap-anubis'].HoldersRevenue },
}

protocols['ionex-v1'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['ionex-v1'].Fees },
}

protocols['tealswap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['tealswap'].Fees },
}

protocols['defi-swap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['defi-swap'].Fees },
}

protocols['phos-swap'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'The 0.3% swap fee paid by traders on every swap.' },
  SupplySideRevenue: { 'LP fees': 'The 0.3% swap fee, kept by liquidity providers.' },
}

protocols['bitblocks-finance-v2'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': 'Trading fees paid by users on V2 swaps.' },
  UserFees: { 'Trading fees': 'The full trading fee paid by swap users.' },
  Revenue: { 'Protocol fees': 'The portion of swap fees accruing to the protocol.' },
  ProtocolRevenue: { 'Protocol fees': 'Swap fees controlled by the BitBlocks Finance protocol.' },
  SupplySideRevenue: { 'LP fees': 'The portion of swap fees accruing to liquidity providers.' },
}
protocols['bitblocks-finance-v2'].adapter[CHAIN.BSC].fetch = async (options: FetchOptions) => {
  const config = configs['bitblocks-finance-v2'][CHAIN.BSC]
  const feeTo: string = await options.api.call({ target: config.factory, abi: 'address:feeTo' })
  const revenueRatio = feeTo && feeTo.toLowerCase() !== ADDRESSES.null ? config.revenueRatio : 0
  return getUniV2LogAdapter({ ...config, revenueRatio, protocolRevenueRatio: revenueRatio })(options)
}

protocols['blotswap-v2'].breakdownMethodology = {
  Fees: { 'Token Swap Fees': methodologyMap['blotswap-v2'].Fees },
  UserFees: { 'Trading fees': methodologyMap['blotswap-v2'].UserFees },
  Revenue: { 'Protocol fees': methodologyMap['blotswap-v2'].Revenue },
  ProtocolRevenue: { 'Protocol fees': methodologyMap['blotswap-v2'].ProtocolRevenue },
  SupplySideRevenue: { 'LP fees': methodologyMap['blotswap-v2'].SupplySideRevenue },
  HoldersRevenue: { 'Tokenholder fees': methodologyMap['blotswap-v2'].HoldersRevenue },
}
protocols['blotswap-v2'].skipBreakdownValidation = false

export const { protocolList, getAdapter } = createFactoryExports(protocols)
export const fees = createFactoryExports(feesProtocols)
