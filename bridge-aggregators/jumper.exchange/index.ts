import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { LifiDiamonds, JUMPER_GETLOGS_CHAINS, JUMPER_INTEGRATORS, fetchIntegratorVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";

const LifiBridgeEvent = "event LiFiTransferStarted((bytes32 transactionId, string bridge, string integrator, address referrer, address sendingAssetId, address receiver, uint256 minAmount, uint256 destinationChainId, bool hasSourceSwaps, bool hasDestinationCall) bridgeData)"

// Cross-chain transfers routed through LI.FI by Jumper's integrator tags. Every chain is read from the LI.FI analytics
// API (sending.amountUSD), which replaces on-chain getLogs whose public-RPC fallback dropped whole chains; the chains
// LI.FI no longer serves (JUMPER_GETLOGS_CHAINS) keep their getLogs read below.
const fetch: any = async (options: FetchOptions): Promise<FetchResultVolume> => {
  if (!JUMPER_GETLOGS_CHAINS.includes(options.chain)) {
    const dailyVolume = await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, JUMPER_INTEGRATORS, 'cross-chain');
    return {
      dailyBridgeVolume: dailyVolume
    };
  }
  const dailyVolume = options.createBalances();
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    topic: '0xcba69f43792f9f399347222505213b55af8e0b0b54b893085c2e27ecbe1644f1',
    eventAbi: LifiBridgeEvent,
    maxBlockRange: 10000, // chunk the RPC-fallback range so chains not on the indexer (e.g. cronos) don't blow the eth_getLogs limit over a full day
  });

  logs.forEach((e: any) => {
    const { bridgeData: { integrator, sendingAssetId, minAmount } } = e;
    if (JUMPER_INTEGRATORS.includes(integrator)) {
      dailyVolume.add(sendingAssetId, minAmount);
    }
  });

  return { dailyBridgeVolume: dailyVolume } as any;
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // Jumper volume is also included in the LI.FI bridge adapter
  adapter: Object.keys(LifiDiamonds).reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: { fetch, start: LifiDiamonds[chain].start, deadFrom: LifiDiamonds[chain].deadFrom, }
    }
  }, {})
};

export default adapter;
