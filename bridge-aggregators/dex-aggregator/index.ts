import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { LifiDiamonds, LIFI_API_CHAINS, fetchVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";

// DEX Aggregator (https://dexaggregator.io) routes cross-chain bridges through LI.FI with its registered integrator id.
// Same logic as the Jumper and NexFi bridge adapters, filtered to the DEX Aggregator integrator.
const LifiBridgeEvent = "event LiFiTransferStarted((bytes32 transactionId, string bridge, string integrator, address referrer, address sendingAssetId, address receiver, uint256 minAmount, uint256 destinationChainId, bool hasSourceSwaps, bool hasDestinationCall) bridgeData)";
const integrators = ['decentralised-exchange'];
const START = '2026-12-03'; // first completed transfer on LI.FI

const fetch: any = async (options: FetchOptions): Promise<FetchResultVolume> => {
  if (LIFI_API_CHAINS.includes(options.chain as CHAIN)) {
    const dailyVolume = await fetchVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, integrators, [], 'cross-chain');
    return { dailyBridgeVolume: dailyVolume };
  }

  const dailyVolume = options.createBalances();
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    topic: '0xcba69f43792f9f399347222505213b55af8e0b0b54b893085c2e27ecbe1644f1',
    eventAbi: LifiBridgeEvent,
    maxBlockRange: 10000,
  });

  logs.forEach((e: any) => {
    const { bridgeData: { integrator, sendingAssetId, minAmount } } = e;
    if (integrators.includes(integrator)) dailyVolume.add(sendingAssetId, minAmount);
  });

  return { dailyBridgeVolume: dailyVolume } as any;
};

const later = (a: string, b: string) => (a > b ? a : b);

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // DEX Aggregator volume is also included in the LI.FI bridge adapter
  adapter: Object.keys(LifiDiamonds).reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: {
        fetch,
        start: later(LifiDiamonds[chain].start, START),
        deadFrom: LifiDiamonds[chain].deadFrom,
      },
    };
  }, {}),
  methodology: {
    BridgeVolume: 'USD value of completed cross-chain bridge transfers routed through LI.FI with integrator decentralised-exchange (https://dexaggregator.io).',
  },
};

export default adapter;
