import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../adapters/types";
import { LifiDiamonds } from "../helpers/aggregators/lifi";
import { getDefaultDexTokensBlacklisted, getDefaultDexTokensWhitelisted } from "../helpers/lists";
import { isCoreAsset } from "../helpers/prices";
import { nullAddress } from "../helpers/token";
import { CHAIN } from "../helpers/chains";
import { formatAddress } from "../utils/utils";

const LifiSwapEvent = "event LiFiGenericSwapCompleted(bytes32 indexed transactionId, string integrator, string referrer, address receiver, address fromAssetId, address toAssetId, uint256 fromAmount, uint256 toAmount)"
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
  CHAIN.ROBINHOOD,
  CHAIN.HYPERLIQUID,
  CHAIN.MONAD,
]

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = options.createBalances();
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    topic: '0x38eee76fd911eabac79da7af16053e809be0e12c8637f156e77e1af309b99537',
    eventAbi: LifiSwapEvent,
    maxBlockRange: 10000,
  });

  const blacklistedTokens = getDefaultDexTokensBlacklisted(options.chain)
  const whitelistedTokens = await getDefaultDexTokensWhitelisted({ chain: options.chain })

  logs.forEach((log: any) => {
    if (!integrators.includes(log.integrator)) return;
    const fromAsset = formatAddress(log.fromAssetId)
    const toAsset = formatAddress(log.toAssetId)
    if (blacklistedTokens.includes(fromAsset) || blacklistedTokens.includes(toAsset)) return;

    // native-in fromAmount is caller-declared, not measured
    const fromAmountReliable = fromAsset !== nullAddress

    if (toAsset === nullAddress || isCoreAsset(options.chain, toAsset)) dailyVolume.add(toAsset, log.toAmount);
    else if (fromAmountReliable && isCoreAsset(options.chain, fromAsset)) dailyVolume.add(fromAsset, log.fromAmount);
    else if (whitelistedTokens.includes(toAsset)) dailyVolume.add(toAsset, log.toAmount);
    else if (fromAmountReliable && whitelistedTokens.includes(fromAsset)) dailyVolume.add(fromAsset, log.fromAmount);
  });

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // GROM Instant Swap volume is also included in the LI.FI swap adapter
  fetch,
  chains,
  start: START,
  methodology: {
    Volume: "Same-chain swap volume completed through GROM Instant Swap on LI.FI (integrator grom-exchange). Each swap is valued on its core-asset side, falling back to a listed token; swaps between two unlisted tokens are excluded. Other GROM routers are excluded.",
  },
};

export default adapter;
