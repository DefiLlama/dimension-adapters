import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../adapters/types";
import { LifiDiamonds } from "../helpers/aggregators/lifi";
import { getDefaultDexTokensBlacklisted, getDefaultDexTokensWhitelisted } from "../helpers/lists";
import { isCoreAsset } from "../helpers/prices";
import { nullAddress } from "../helpers/token";
import { CHAIN } from "../helpers/chains";
import { formatAddress } from "../utils/utils";

// GROM Instant Swap (https://grom.exchange) routes same-chain swaps through the LI.FI diamond
// with its own integrator id. Same logic as the Jumper / NexFi adapters, only the integrator differs.
const LifiSwapEvent = "event LiFiGenericSwapCompleted(bytes32 indexed transactionId, string integrator, string referrer, address receiver, address fromAssetId, address toAssetId, uint256 fromAmount, uint256 toAmount)"
const NATIVE = nullAddress
const integrators = ['grom-exchange']
const START = '2026-08-22'

const chains = [
  CHAIN.ETHEREUM,
  CHAIN.OPTIMISM,
  CHAIN.BSC,
  CHAIN.POLYGON,
  CHAIN.ARBITRUM,
  CHAIN.AVAX,
  CHAIN.BASE,
]

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = options.createBalances();
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    topic: '0x38eee76fd911eabac79da7af16053e809be0e12c8637f156e77e1af309b99537',
    eventAbi: LifiSwapEvent,
    maxBlockRange: 10000, // chunk the RPC-fallback range so a full day does not hit the eth_getLogs limit (seen on BSC)
  });

  const blacklistedTokens = getDefaultDexTokensBlacklisted(options.chain)
  const whitelistedTokens = await getDefaultDexTokensWhitelisted({ chain: options.chain })

  logs.forEach((log: any) => {
    if (!integrators.includes(log.integrator)) return;
    const fromAsset = formatAddress(log.fromAssetId)
    const toAsset = formatAddress(log.toAssetId)
    if (blacklistedTokens.includes(fromAsset) || blacklistedTokens.includes(toAsset)) return;

    if (whitelistedTokens.length === 0 || whitelistedTokens.includes(fromAsset) || whitelistedTokens.includes(toAsset)) {
      dailyVolume.add(log.toAssetId, log.toAmount);
      return;
    }

    if (toAsset === NATIVE || isCoreAsset(options.chain, toAsset)) {
      dailyVolume.add(log.toAssetId, log.toAmount);
    } else if (fromAsset !== NATIVE && isCoreAsset(options.chain, fromAsset)) {
      dailyVolume.add(log.fromAssetId, log.fromAmount);
    }
  });

  return { dailyVolume };
};

const later = (a: string, b: string) => (a > b ? a : b);

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // GROM Instant Swap volume is also included in the LI.FI swap adapter
  adapter: chains.reduce((acc, chain) => ({
    ...acc,
    [chain]: { fetch, start: later(LifiDiamonds[chain].start, START), deadFrom: LifiDiamonds[chain].deadFrom },
  }), {}),
  methodology: {
    Volume: "Same-chain swap volume completed through GROM Instant Swap on LI.FI (integrator grom-exchange), read from LiFiGenericSwapCompleted events. Other GROM routers are excluded.",
  },
};

export default adapter;
