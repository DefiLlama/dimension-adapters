import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// WooPPV2 pools: 0x5520… is the current WooRouterV2 (0x4c4AF8DBc524681930a27b2F1Af5bcC8062E6fB7) wooPool(), 0xEd9e… the one before it
const pools = ['0xEd9e3f98bBed560e66B89AaC922E29D4596A9642', '0x5520385bFcf07Ec87C4c53A7d8d65595Dff69FA4'];
const wooSwapEvent = 'event WooSwap(address indexed fromToken, address indexed toToken, uint256 fromAmount, uint256 toAmount, address from, address indexed to, address rebateTo, uint256 swapVol, uint256 swapFee)';

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const quoteTokens = await options.api.multiCall({ abi: 'address:quoteToken', calls: pools, permitFailure: true });
  const logsByPool = await options.getLogs({ targets: pools, eventAbi: wooSwapEvent, flatten: false });
  logsByPool.forEach((logs: any[], i: number) => {
    logs.forEach((log) => dailyVolume.add(quoteTokens[i], log.swapVol));
  });
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.AVAX]: { start: '2022-02-19' },
    [CHAIN.BSC]: { start: '2021-10-26' },
    [CHAIN.POLYGON]: { start: '2022-06-24' },
    [CHAIN.ARBITRUM]: { start: '2022-11-04' },
    [CHAIN.OPTIMISM]: { start: '2022-11-23' },
    [CHAIN.BASE]: { start: '2023-08-15' },
    [CHAIN.HYPERLIQUID]: { start: '2025-07-01' },
    [CHAIN.MONAD]: { start: '2025-11-27' },
    [CHAIN.ROBINHOOD]: { start: '2026-08-17' },
    [CHAIN.XLAYER]: { start: '2026-11-19' },
    // Discontinued chains commented out in place to preserve history:
    // [CHAIN.SOLANA]: { start: '2025-02-26' }, // no volume on api.woofi.com/stat since 2026-04-20, and that daily api can't run in this hourly adapter
    // [CHAIN.FANTOM]: { start: '2022-03-24' }, // Discontinued support
    // [CHAIN.ERA]: { start: '2023-04-27' }, // Discontinued support
    // [CHAIN.POLYGON_ZKEVM]: { start: '2023-06-28' }, // Discontinued support
    // [CHAIN.LINEA]: { start: '2023-08-23' }, // Discontinued support
    // [CHAIN.MANTLE]: { start: '2023-10-05' }, // Discontinued support
    // [CHAIN.SONIC]: { start: '2024-12-25' }, // Discontinued support
    // [CHAIN.BERACHAIN]: { start: '2025-02-06' }, // Discontinued support
  },
  methodology: {
    Volume: 'Sum of swapVol from WooSwap events on the WOOFi WooPPV2 pools, valued in each pool\'s quote stablecoin.',
  },
};

export default adapter;
