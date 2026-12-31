import { FetchOptions, SimpleAdapter } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import ADDRESSES from '../../helpers/coreAssets.json';
import { addTokensReceived } from '../../helpers/token';
import { METRIC } from '../../helpers/metrics';

const totalFee = 9.5;
const strategistFee = 0.5;
const callFee = 0.01;
const revenueFee = totalFee - strategistFee - callFee;
const holderShare = 36;
const protocolShare = 64;

const beefyRevenueBridgeAddress = '0x02ae4716b9d5d48db1445814b0ede39f5c28264b'; // on L2s
const beefyFeeBatch = '0x65f2145693bE3E75B8cfB2E318A3a74D057e6c7B'; // on ethereum

// across SpokePool event (bytes32 fields since across v3.5)
const acrossFilledRelayEvent = 'event FilledRelay(bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 repaymentChainId, uint256 indexed originChainId, uint256 indexed depositId, uint32 fillDeadline, uint32 exclusivityDeadline, bytes32 exclusiveRelayer, bytes32 indexed relayer, bytes32 depositor, bytes32 recipient, bytes32 messageHash, (bytes32 updatedRecipient, bytes32 updatedMessageHash, uint256 updatedOutputAmount, uint8 fillType) relayExecutionInfo)';

type AcrossFillsConfig = {
  spokePool: string;
  originChainIds: number[];
}

type ChainConfigType = {
  start: string;
  contract: string;
  stables: string[];
  excludeFrom?: string[];
  excludeTxs?: string[];
  excludeAcrossFills?: AcrossFillsConfig;
}

type ERC20TransferLogResult = {
  from: string;
  from_address?: string;
  to: string;
  value: bigint;
  transactionHash?: string;
}

function makeErc20BlacklistFromFilter(blacklistedFromAddresses: string[], blacklistedTxs = new Set<string>()): (log: ERC20TransferLogResult) => boolean {
  const blacklistedFromAddressSet = new Set(blacklistedFromAddresses.map((address: string) => address.toLowerCase()));
  return (log: ERC20TransferLogResult) => {
    const from = log?.from?.toLowerCase() || log?.from_address?.toLowerCase();
    return !blacklistedFromAddressSet.has(from || '') && !blacklistedTxs.has(String(log?.transactionHash).toLowerCase());
  };
}

// Across fills are paid by whichever relayer takes the deposit, so they cannot be excluded by sender.
// Match the SpokePool's FilledRelay events instead and exclude the transfers in those transactions.
async function getAcrossFillTxs(options: FetchOptions, { spokePool, originChainIds }: AcrossFillsConfig, recipient: string): Promise<Set<string>> {
  const origins = new Set(originChainIds.map(String));
  const fills = await options.getLogs({ target: spokePool, eventAbi: acrossFilledRelayEvent, onlyArgs: false });
  return new Set(fills
    .filter((log: any) => origins.has(log.args.originChainId.toString()) && `0x${log.args.recipient.slice(-40)}`.toLowerCase() === recipient.toLowerCase())
    .map((log: any) => log.transactionHash.toLowerCase()));
}

/**
 * Each contract collects fees in WNATIVE, then swaps to a stablecoin, which is bridged (possibly via other chains) to Ethereum.
 * Rather than tracking all the WNATIVE transfers, we track the incoming stablecoin transfers to the contract address from the swap transactions.
 * To ensure bridged funds are not double-counted, we try to exclude transfers/swaps originating from other chains.
 * we can comment out real, scroll, fantom, zkevm, kava, canto etc. after backfill
 */
const chainConfig: Partial<Record<CHAIN, ChainConfigType>> = {
  [CHAIN.ROBINHOOD]: {
    // swaps to USDG and bridges it to the arbitrum revenue bridge via across (excluded there by excludeAcrossFills)
    start: '2026-07-13',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.robinhood.USDG],
    excludeFrom: [
      '0xD29C85F15DF544bA632C9E25829fd29d767d7978', // across SpokePool (https://docs.across.to/reference/contract-addresses), refunds of expired deposits (already counted when swapped)
    ],
  },
  [CHAIN.MONAD]: {
    start: '2025-11-25',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.monad.USDT],
  },
  [CHAIN.PLASMA]: {
    start: '2025-09-27',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.plasma.USDT0],
  },
  [CHAIN.HYPERLIQUID]: {
    start: '2025-06-05',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.hyperliquid.USDT0],
  },
  // [CHAIN.SAGA]: {
  //   start: '2025-04-16',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [ADDRESSES.saga.USDC],
  // },
  // [CHAIN.REAL]: {
  //   start: '2024-07-17',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [ADDRESSES.real.USDC],
  // },
  // [CHAIN.ROOTSTOCK]: {
  //   start: '2024-09-30',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [
  //     '0xAf368c91793CB22739386DFCbBb2F1A9e4bCBeBf', // USDT
  //   ],
  // },
  // [CHAIN.FRAXTAL]: {
  //   start: '2024-03-27',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [
  //     ADDRESSES.fraxtal.FRAX, // frxUSD
  //   ]
  // },
  [CHAIN.SCROLL]: {
    start: '2024-10-16',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.scroll.USDC],
  },
  [CHAIN.FANTOM]: {
    start: '2023-08-23',
    contract: beefyRevenueBridgeAddress,
    stables: [
      '0x1B6382DBDEa11d97f24495C9A90b7c88469134a4', // axlUSDC
    ],
  },
  // [CHAIN.POLYGON_ZKEVM]: {
  //   start: '2023-08-23',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [ADDRESSES.polygon_zkevm.USDC],
  // },
  // [CHAIN.KAVA]: {
  //   start: '2023-08-23',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [
  //     ADDRESSES.celo.axlUSDC, // axlUSDC
  //   ],
  // },
  // [CHAIN.CANTO]: {
  //   start: '2023-08-23',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [ADDRESSES.canto.USDC],
  // },
  // [CHAIN.SEI]: {
  //   start: '2024-08-01',
  //   contract: beefyRevenueBridgeAddress,
  //   stables: [ADDRESSES.sei.USDC],
  // },
  [CHAIN.OPTIMISM]: {
    start: '2023-08-25',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.optimism.USDC_CIRCLE],
  },
  [CHAIN.CRONOS]: {
    start: '2023-08-23',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.cronos.USDC],
  },
  [CHAIN.BSC]: {
    start: '2023-08-25',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.bsc.USDT],
    excludeFrom: [
      '0x138eb30f73bc423c6455c53df6d89cb01d9ebc63', // stargate USDT pool (result of bridges from: rootstock)
    ]
  },
  [CHAIN.XDAI]: {
    start: '2023-08-23',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.xdai.USDC],
  },
  [CHAIN.SONIC]: {
    start: '2024-12-17',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.sonic.USDC_e],
  },
  [CHAIN.METIS]: {
    start: '2023-08-23',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.metis.m_USDC],
  },
  [CHAIN.MOONBEAM]: {
    start: '2024-06-14',
    contract: beefyRevenueBridgeAddress,
    stables: [
      '0xCa01a1D0993565291051daFF390892518ACfAD3A', // axlUSDC
    ]
  },
  [CHAIN.MANTLE]: {
    start: '2024-01-05',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.mantle.USDC],
  },
  [CHAIN.BASE]: {
    start: '2023-08-23',
    contract: beefyRevenueBridgeAddress,
    stables: [
      ADDRESSES.base.USDbC,
      ADDRESSES.base.USDC, // switch tx 0xdceede703d8bb52c9f7d22fc4238b2ff114af9d33090d7e988f8be87d2e16f7f
    ],
  },
  [CHAIN.MODE]: {
    start: '2023-08-23',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.mode.USDC],
    excludeFrom: [
      '0x3bAD7AD0728f9917d1Bf08af5782dCbD516cDd96', // across SpokePool on mode, refunds of expired deposits (already counted when first received)
    ],
  },
  [CHAIN.AVAX]: {
    start: '2023-08-23',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.avax.USDC],
  },
  [CHAIN.LINEA]: {
    start: '2023-12-07',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.linea.USDC],
  },
  [CHAIN.BERACHAIN]: {
    start: '2025-02-06',
    contract: beefyRevenueBridgeAddress,
    stables: [ADDRESSES.berachain.USDC]
  },
  [CHAIN.POLYGON]: {
    /**
     * polygon
     * exclude:
     *   from cronos via synapse
     *   from metis via synapse
     *   from canto via synapse
     *   from fantom via axelar (axlUSDC was received to BeefySwapper 0xc0d1)
     *   from moonbeam via axelar (axlUSDC was received to BeefySwapper 0xc0d1)
     *   from kava via axelar (axlUSDC was received to BeefySwapper 0xc0d1)
    */
    start: '2023-09-06',
    contract: beefyRevenueBridgeAddress,
    stables: [
      ADDRESSES.polygon.USDC,
    ],
    excludeFrom: [
      '0x8f5bbb2bb8c2ee94639e55d5f41de9b4839c1280', // synapse bridge (already counted, result of bridges from: cronos, metis, canto)
      '0xc0d173e3486f7c3d57e8a38a003500fd27e7d055', // BeefySwapper, used to swap axlUSDC to USDC
      '0x4fed5491693007f0cd49f4614ffc38ab6a04b619', // BeefyDeployer, historical manual swaps of nUSD (Synapse USD)
      '0x161d61e30284a33ab1ed227bedcac6014877b3de', // BeefyDev, historical manual swaps of nUSD (Synapse USD)
      // '0xDd27227Dba7Ea8F5869466A10A8E36Bb2D709b35', // BeefySwapper, used to swap WNATIVE to USDC
      // '0xA374094527e1673A86dE625aa59517c5dE346d32', // Uniswap V3 WNATIVE/USDC pool, previously used to swap WNATIVE to USDC
    ],
  },
  [CHAIN.ARBITRUM]: {
    /**
     * arbitrum
     * exclude:
     *   from optimism via stargate 0xe8CDF27AcD73a434D661C84887215F7598e7d0d3
     *   from sonic via stargate 0xe8CDF27AcD73a434D661C84887215F7598e7d0d3
     *   from sei via stargate 0xe8CDF27AcD73a434D661C84887215F7598e7d0d3
     *   from berachain via stargate 0xe8CDF27AcD73a434D661C84887215F7598e7d0d3
     *   from scroll via stargate 0xe8CDF27AcD73a434D661C84887215F7598e7d0d3
     *   from bsc via stargate
     *   from polygon via stargate
     *   from mantle via stargate
     *   from base via stargate
     *   from mode via across (relayer 0x07aE, plus five older fills by other relayers in excludeTxs)
     *   from robinhood via across (any relayer, matched by FilledRelay originChainId)
     *   from real via real
     *   from avax via circle
     */
    start: '2023-09-06',
    contract: beefyRevenueBridgeAddress,
    stables: [
      // ADDRESSES.arbitrum.USDT, // never received
      ADDRESSES.arbitrum.USDC_CIRCLE, // switch tx 0x6ac6034749c5da8f8395239148fe351ed22ff64539b51703973e288398bac4ee
    ],
    excludeFrom: [
      // '0xC6962004f452bE9203591991D15f6b388e09E8D0', // Uniswap V3 WETH/USDC Pool, used to swap WNATIVE to USDC
      ADDRESSES.null, // Minting via Circle bridge (already counted, result of bridges from: avax)
      '0x5f98f630009E0E090965fb42DDe95F5A2d495445', // BeefySwapper, used to swap USDC.e to USDC
      '0xe8CDF27AcD73a434D661C84887215F7598e7d0d3', // stargate USDC pool (already counted, result of bridges from: optimism/sonic/sei/berachain/scroll)
      '0x892785f33CdeE22A30AEF750F285E18c18040c3e', // stargate USDC.e pool (already counted, result of bridges from: bsc/polygon/mantle?)
      '0x07aE8551Be970cB1cCa11Dd7a11F47Ae82e70E67', // across (already counted, result of bridges from: mode)
      '0xBAa850bc2eCC6A4F356445f4A853281A42bD2fBb', // real bridge (already counted, result of bridges from: real)
    ],
    // across fills of mode deposits by relayers other than 0x07aE, emitted as FilledV3Relay before across v3.5 (already counted, result of bridges from: mode)
    excludeTxs: [
      '0x0b94534f0a9a0451d7722befd3ae72a574f46d79fa488a4423f2b827fad0332d', // 2024-07-15
      '0xe22f2613e339cf560c416d83f223dcb6267e2c96ebbf90fc79d055fe9f67c1b7', // 2024-08-19
      '0x0b984dbd29006f1cbf2ab789cfe2ee74dd6e34a9ef85ea79ab097d46210240ec', // 2024-11-11
      '0x0ebf29d9d54bf0796c6f50591375ece5c3f3d4259f73636122c1a9533f423833', // 2024-12-09
      '0x9b301fb129c7e9b07bac5bd86f416aa1e22ab3ed499066368790ff18d6d5f2d1', // 2025-01-03
    ],
    excludeAcrossFills: {
      spokePool: '0xe35e9842fceaCA96570B734083f4a58e8F7C5f2A', // across SpokePool on arbitrum (https://docs.across.to/reference/contract-addresses)
      originChainIds: [4663], // robinhood (already counted, result of bridges from: robinhood)
    },
  },
  [CHAIN.ETHEREUM]: {
    /**
     * ethereum
     * usually only swaps weth->usdc once per week
     * only swaps the protocol share of the weth, not the holder share
     * exclude:
     *   from gnosis via gnosis
     *   from fraxtal via stargate
     *   from zkevm via zkevm
     *   from arbitrum via circle
     *   from linea via linea
     */
    start: '2024-07-11',
    contract: beefyFeeBatch,
    stables: [ADDRESSES.ethereum.USDC],
    excludeFrom: [
      // '0x0000830DF56616D58976A12D19d283B40e25BEEF', // BeefySwapper, used to swap WNATIVE to USDC
      ADDRESSES.null, // Minting via Circle bridge (already counted, result of bridges from: arbitrum)
      '0x4fED5491693007f0CD49f4614FFC38Ab6A04B619', // BeefyDeployer, manual swaps of frxUSD to USDC, (already counted, result of bridges from: fraxtal)
      '0x340014C66D49f50c48E6eF0D02aB630F246F1921', // BeefySwapperTreasury, FRAX to USDC swaps (already counted, result of bridges from: fraxtal)
      '0x88ad09518695c6c3712AC10a214bE5109a655671', // Gnosis bridge, (already counted, result of bridges from: gnosis)
      '0x504A330327A089d8364C4ab3811Ee26976d388ce', // L1USDCBridge (already counted, result of bridges from: linea)
    ],
  },
}

const fetch = async (options: FetchOptions) => {
  const { chain } = options;
  const config = chainConfig[chain as CHAIN];
  if (!config) {
    throw new Error(`No config for chain ${chain}`);
  }

  const { excludeFrom, excludeTxs = [], contract, stables, excludeAcrossFills } = config;

  const excludedTxs = excludeAcrossFills ? await getAcrossFillTxs(options, excludeAcrossFills, contract) : new Set<string>();
  excludeTxs.forEach((tx) => excludedTxs.add(tx.toLowerCase()));
  const logFilter = makeErc20BlacklistFromFilter(excludeFrom ?? [], excludedTxs);
  let dailyRevenue = await addTokensReceived({
    options,
    target: contract,
    tokens: stables,
    logFilter
  });

  // Ethereum feeBatch only swaps the protocol share of the weth to usdc, not the holder share
  if (chain === CHAIN.ETHEREUM) {
    // Scale it up from the protocol share to the total revenue
    dailyRevenue = dailyRevenue.clone(100 / protocolShare);
  }

  // scale revenue up to include strategist and call fees
  const dailyFees = dailyRevenue.clone(totalFee / revenueFee, METRIC.PERFORMANCE_FEES);
  const dailyProtocolRevenue = dailyRevenue.clone(protocolShare / 100, METRIC.PROTOCOL_FEES);
  const dailyHoldersRevenue = dailyRevenue.clone(holderShare / 100, METRIC.STAKING_REWARDS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue
  };
};

const methodology = {
  Fees: `${totalFee}% of each harvest is charged as a performance fee`,
  Revenue: `All fees except for ${strategistFee}% to strategist and variable harvest() call fee are revenue`,
  HoldersRevenue: `${holderShare}% of revenue is distributed to holders who stake`,
  ProtocolRevenue: `${protocolShare}% of revenue is distributed to the treasury`,
};

const breakdownMethodology = {
  Fees: {
    [METRIC.PERFORMANCE_FEES]: `${totalFee}% performance fee charged on vault harvest yields, paid by vault depositors when yields are compounded`,
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: `${protocolShare}% of revenue allocated to protocol treasury after deducting strategist and harvester fees`,
  },
  HoldersRevenue: {
    [METRIC.STAKING_REWARDS]: `${holderShare}% of revenue distributed to BIFI token stakers`,
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
