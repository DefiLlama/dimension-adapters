import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { fetchVolumeFromLIFIAPI, LifiDiamonds } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import { getDefaultDexTokensBlacklisted } from "../../helpers/lists";
import { nullAddress } from "../../helpers/token";
import { formatAddress } from "../../utils/utils";

// APEX DEX routes same-chain swaps through LI.FI with this integrator string.
const INTEGRATORS = ["apex-swap"];

const LifiSwapEvent = "event LiFiGenericSwapCompleted(bytes32 indexed transactionId, string integrator, string referrer, address receiver, address fromAssetId, address toAssetId, uint256 fromAmount, uint256 toAmount)";

const chainConfig: Record<string, { useApi?: boolean; start: string }> = {
  // first completed apex-swap transfer on Cronos: 2026-11-06
  [CHAIN.CRONOS]: { useApi: true, start: "2026-11-06" },
  [CHAIN.BASE]: { start: "2026-11-10" },
  [CHAIN.BSC]: { start: "2026-11-12" },
  [CHAIN.ROBINHOOD]: { start: "2026-11-12" },
  [CHAIN.ARBITRUM]: { start: "2026-11-13" },
  // Public launch of APEX Swap on these three chains: 2026-11-26.
  // No completed apex-swap transfer was found on the LI.FI analytics API
  // for Ethereum (1), Avalanche (43114), or Polygon (137) as of
  // 2026-11-30 15:14 UTC, the same source used for prior start dates.
  // Volume may be $0 until the first swap. All three already have a
  // LifiDiamonds entry (0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE)
  // and are not in LIFI_API_CHAINS, so they use the same getLogs path
  // as Base, BSC, Robinhood, and Arbitrum.
  [CHAIN.ETHEREUM]: { start: "2026-11-26" },
  [CHAIN.AVAX]: { start: "2026-11-26" },
  [CHAIN.POLYGON]: { start: "2026-11-26" },
  // Public launch of APEX Swap on these eight chains: 2026-12-14.
  // Mantle is in LIFI_API_CHAINS, so it uses the LI.FI analytics API like Cronos.
  // The others have a LifiDiamonds address and use the getLogs path.
  [CHAIN.OPTIMISM]: { start: "2026-12-14" },
  [CHAIN.SONIC]: { start: "2026-12-14" },
  [CHAIN.HYPERLIQUID]: { start: "2026-12-14" },
  [CHAIN.LINEA]: { start: "2026-12-14" },
  [CHAIN.UNICHAIN]: { start: "2026-12-14" },
  [CHAIN.SCROLL]: { start: "2026-12-14" },
  [CHAIN.MANTLE]: { useApi: true, start: "2026-12-14" },
  [CHAIN.XDAI]: { start: "2026-12-14" },
  // Solana same-chain and two-way trading went live on APEX Swap: 2026-12-17.
  // Solana is in LIFI_API_CHAINS, so it uses the LI.FI analytics API.
  [CHAIN.SOLANA]: { useApi: true, start: "2026-12-17" },
};

const fetch = async (options: FetchOptions) => {
  if (chainConfig[options.chain].useApi) {
    const dailyVolume = await fetchVolumeFromLIFIAPI(
      options.chain,
      options.startTimestamp,
      options.endTimestamp,
      INTEGRATORS,
      [],
      "same-chain",
    );
    return { dailyVolume };
  }

  const dailyVolume = options.createBalances();
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    eventAbi: LifiSwapEvent,
  });

  const blacklistedTokens = getDefaultDexTokensBlacklisted(options.chain);
  logs.forEach((log: any) => {
    if (!INTEGRATORS.includes(log.integrator)) return;
    if (blacklistedTokens.includes(formatAddress(log.fromAssetId)) || blacklistedTokens.includes(formatAddress(log.toAssetId))) return;
    if (formatAddress(log.fromAssetId) === nullAddress) dailyVolume.add(log.toAssetId, log.toAmount);
    else dailyVolume.add(log.fromAssetId, log.fromAmount);
  });

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  doublecounted: true, // lifi
  methodology: {
    Volume:
      "USD value of completed same-chain swaps routed through LI.FI with integrator apex-swap. Cronos, Mantle, and Solana: taken from the LI.FI analytics API (sending.amountUSD). Base, BSC, Robinhood, Arbitrum, Ethereum, Avalanche, Polygon, OP Mainnet, Sonic, HyperEVM, Linea, Unichain, Scroll, and Gnosis: every LiFiGenericSwapCompleted log on the LI.FI diamond carrying that integrator, counted at the input amount, or at the output amount when the input is the native coin.",
  },
};

export default adapter;
