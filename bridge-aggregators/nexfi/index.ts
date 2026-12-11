import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { LifiDiamonds, LIFI_API_CHAINS, fetchVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";

// NexFi (https://nexfiapp.com) compares bridge routes from LI.FI and Relay (Across is switched off) and lets the user pick one.
// Counted: LI.FI bridges with NexFi's integrator id "swap-and-bridge" (same logic as bridge-aggregators/jumper.exchange),
// including Bitcoin, Solana and Sui, which are read from LI.FI's analytics API.
// Not counted: Relay bridges. NexFi requests them without a referrer (Relay needs an API key for that) and, during its
// free beta, without an app fee, so nothing on-chain or in Relay's public requests API names NexFi.
// Same-chain swaps (LI.FI, KyberSwap, CoW Swap) are in aggregators/nexfi.
const LifiBridgeEvent = "event LiFiTransferStarted((bytes32 transactionId, string bridge, string integrator, address referrer, address sendingAssetId, address receiver, uint256 minAmount, uint256 destinationChainId, bool hasSourceSwaps, bool hasDestinationCall) bridgeData)"
const integrators = ['swap-and-bridge']
const START = '2026-10-18' // first NexFi transfer on LI.FI

const fetch: any = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = options.createBalances();
  if (LIFI_API_CHAINS.includes(options.chain as CHAIN)) {
    // LI.FI analytics API, already in USD
    dailyVolume.addUSDValue(await fetchVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, integrators, [], 'cross-chain'), 'LI.FI');
    return { dailyBridgeVolume: dailyVolume } as any;
  }
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    topic: '0xcba69f43792f9f399347222505213b55af8e0b0b54b893085c2e27ecbe1644f1',
    eventAbi: LifiBridgeEvent,
    maxBlockRange: 10000,
  });

  logs.forEach((e: any) => {
    const { bridgeData: { integrator, sendingAssetId, minAmount } } = e;
    if (integrators.includes(integrator)) dailyVolume.add(sendingAssetId, minAmount, 'LI.FI');
  });

  return { dailyBridgeVolume: dailyVolume } as any;
};

const later = (a: string, b: string) => (a > b ? a : b);

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // NexFi volume is also included in the LI.FI bridge adapter
  adapter: Object.keys(LifiDiamonds).reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: { fetch, start: later(LifiDiamonds[chain].start, START), deadFrom: LifiDiamonds[chain].deadFrom, }
    }
  }, {}),
  methodology: {
    BridgeVolume: 'Value sent from each chain in cross-chain transfers made on NexFi and routed through LI.FI (integrator id "swap-and-bridge"). Relay bridges are excluded because they carry no NexFi identifier.',
  },
  breakdownMethodology: {
    BridgeVolume: {
      'LI.FI': 'Cross-chain transfers started through the LI.FI diamond (or LI.FI analytics API on non-EVM and API-routed chains) with the NexFi integrator id "swap-and-bridge".',
    },
  },
};

export default adapter;
