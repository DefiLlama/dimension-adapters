import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { getEnv } from "../../helpers/env";
import { addOneToken } from "../../helpers/prices";
import { httpGet } from "../../utils/fetchURL";
import { sleep } from "../../utils/utils";

// https://docs.de1.exchange/docs/overview/supported-chains
const URL = "https://open-api-pro.de1.exchange/v3";

// De1 429s when every chain hits getDailyVolume at once (runAdapter uses Promise.all).
const REQUEST_GAP_MS = 1500;
let requestQueue: Promise<unknown> = Promise.resolve();

const queuedHttpGet = (url: string, options?: Parameters<typeof httpGet>[1]) => {
  const result = requestQueue.then(() => httpGet(url, options));
  requestQueue = result.catch(() => undefined).then(() => sleep(REQUEST_GAP_MS));
  return result;
};

// On Polygon, De1's daily figure is checked against the swaps of its exchange router: on 2026-12-02 the API
// returned $51.5M while the router's swaps came to about $37k, the excess matching swaps of tokens with no market.
const POLYGON_ROUTER = "0x6352a56caadC4F1E25CD6c75970Fa768A3304e64";
const SWAPPED_EVENT = "event Swapped(address indexed sender, address indexed srcToken, address indexed dstToken, address dstReceiver, uint256 amount, uint256 spentAmount, uint256 returnAmount, uint256 minReturnAmount, uint256 guaranteedAmount, address referrer)";
const SIMPLE_SWAPPED_EVENT = "event SimpleSwapped(address indexed sender, address indexed srcToken, address indexed dstToken, uint256 amount, uint256 returnAmount, address referrer)";
// De1's figure ran 1.1x to 66x the router's priced swaps on every Polygon day of 2026-11-14..2026-12-13 but 2026-12-02 (about 1,400x)
const MAX_API_TO_ROUTER_RATIO = 200;
// the check applies from the first day of that comparison; earlier days keep De1's figure as before
const POLYGON_CHECK_FROM = Date.UTC(2026, 10, 14) / 1000;

const getPolygonRouterVolume = async (options: FetchOptions) => {
  const volume = options.createBalances();
  const toWrapped = (token: string) => [ADDRESSES.GAS_TOKEN_2, ADDRESSES.polygon.WMATIC_1].includes(token.toLowerCase()) ? ADDRESSES.polygon.WMATIC_2 : token;
  const swaps = await options.getLogs({ target: POLYGON_ROUTER, eventAbi: SWAPPED_EVENT });
  const simpleSwaps = await options.getLogs({ target: POLYGON_ROUTER, eventAbi: SIMPLE_SWAPPED_EVENT });
  for (const log of swaps)
    addOneToken({ chain: options.chain, balances: volume, token0: toWrapped(log.srcToken), amount0: log.spentAmount, token1: toWrapped(log.dstToken), amount1: log.returnAmount });
  for (const log of simpleSwaps)
    addOneToken({ chain: options.chain, balances: volume, token0: toWrapped(log.srcToken), amount0: log.amount, token1: toWrapped(log.dstToken), amount1: log.returnAmount });
  return volume;
};

const chainConfig: Record<string, { chainCode: string; start: string; deadFrom?: string }> = {
  [CHAIN.ETHEREUM]: { chainCode: "eth", start: "2022-01-01" },
  [CHAIN.BSC]: { chainCode: "bsc", start: "2022-01-01" },
  [CHAIN.ARBITRUM]: { chainCode: "arbitrum", start: "2022-01-01" },
  [CHAIN.BASE]: { chainCode: "base", start: "2022-01-01" },
  [CHAIN.POLYGON_ZKEVM]: { chainCode: "polygon_zkevm", start: "2022-01-01" },
  [CHAIN.HYPERLIQUID]: { chainCode: "hyperevm", start: "2022-01-01" },
  [CHAIN.POLYGON]: { chainCode: "polygon", start: "2022-01-01" },
  [CHAIN.AVAX]: { chainCode: "avax", start: "2022-01-01" },
  [CHAIN.FANTOM]: { chainCode: "fantom", start: "2022-01-01" },
  [CHAIN.OPTIMISM]: { chainCode: "optimism", start: "2022-01-01" },
  [CHAIN.ERA]: { chainCode: "zksync", start: "2022-01-01" },
  [CHAIN.OP_BNB]: { chainCode: "opbnb", start: "2022-01-01", deadFrom: "2026-11-12" },
  [CHAIN.LINEA]: { chainCode: "linea", start: "2022-01-01" },
  [CHAIN.MANTLE]: { chainCode: "mantle", start: "2022-01-01" },
  [CHAIN.MANTA]: { chainCode: "manta", start: "2022-01-01" },
  [CHAIN.TELOS]: { chainCode: "telos", start: "2022-01-01" },
  [CHAIN.SCROLL]: { chainCode: "scroll", start: "2022-01-01" },
  [CHAIN.XDAI]: { chainCode: "xdai", start: "2022-01-01" },
  [CHAIN.CRONOS]: { chainCode: "cronos", start: "2022-01-01" },
  [CHAIN.HARMONY]: { chainCode: "harmony", start: "2022-01-01" },
  [CHAIN.BLAST]: { chainCode: "blast", start: "2022-01-01" },
  [CHAIN.MODE]: { chainCode: "mode", start: "2022-01-01", deadFrom: "2026-11-12" },
  [CHAIN.ROOTSTOCK]: { chainCode: "rootstock", start: "2022-01-01" },
  [CHAIN.SEI]: { chainCode: "sei", start: "2022-01-01" },
  [CHAIN.GRAVITY]: { chainCode: "gravity", start: "2022-01-01" },
  [CHAIN.KAVA]: { chainCode: "kava", start: "2022-01-01", deadFrom: "2026-11-12" },
  [CHAIN.METIS]: { chainCode: "metis", start: "2022-01-01" },
  [CHAIN.CELO]: { chainCode: "celo", start: "2022-01-01" },
  [CHAIN.MOONRIVER]: { chainCode: "moonriver", start: "2022-01-01" },
  [CHAIN.AURORA]: { chainCode: "aurora", start: "2022-01-01", deadFrom: "2026-11-12" },
  [CHAIN.APECHAIN]: { chainCode: "ape", start: "2022-01-01", deadFrom: "2026-11-12" },
  [CHAIN.SONIC]: { chainCode: "sonic", start: "2022-01-01" },
  [CHAIN.BERACHAIN]: { chainCode: "bera", start: "2022-01-01" },
  [CHAIN.UNICHAIN]: { chainCode: "uni", start: "2022-01-01" },
  [CHAIN.FLARE]: { chainCode: "flare", start: "2022-01-01" },
  [CHAIN.SWELLCHAIN]: { chainCode: "swell", start: "2022-01-01" },
  [CHAIN.MONAD]: { chainCode: "monad", start: "2025-05-17" },
  [CHAIN.SOLANA]: { chainCode: "solana", start: "2025-05-17", deadFrom: "2026-11-12" },
  //not listed on De1 Swap API: https://docs.de1.exchange/docs/overview/supported-chains
  [CHAIN.APTOS]: { chainCode: "aptos", start: "2025-05-17", deadFrom: "2026-11-18" },
  [CHAIN.SUI]: { chainCode: "sui", start: "2025-05-17", deadFrom: "2026-11-12" },
  [CHAIN.NEAR]: { chainCode: "near", start: "2025-05-17", deadFrom: "2026-11-18" },
  [CHAIN.STARKNET]: { chainCode: "starknet", start: "2025-05-17", deadFrom: "2026-11-12" },
  [CHAIN.ROBINHOOD]: { chainCode: "robinhood", start: "2026-05-17" },
  [CHAIN.PLASMA]: { chainCode: "plasma", start: "2026-01-01" },
  [CHAIN.PLUME]: { chainCode: "plume", start: "2026-01-01" },
  [CHAIN.INJECTIVE]: { chainCode: "injective", start: "2026-02-20" },
  [CHAIN.TAC]: { chainCode: "tac", start: "2026-01-01", deadFrom: "2026-11-12" },
  [CHAIN.ONTOLOGY_EVM]: { chainCode: "ont", start: "2026-01-01", deadFrom: "2026-11-18" },
  [CHAIN.ARC]: { chainCode: "arc", start: "2026-09-17" },
  [CHAIN.ELYSIUM]: { chainCode: "elysium", start: "2026-11-01" },
};

const fetch = async (options: FetchOptions) => {
  const { chainCode } = chainConfig[options.chain];

  const apiKey = getEnv("DE1_API_KEY");
  if (!apiKey) throw new Error("DE1_API_KEY is not set");

  const res = await queuedHttpGet(
    `${URL}/${chainCode}/getDailyVolume?timestamp=${options.startOfDay}`,
    { headers: { apikey: apiKey } },
  );

  const dailyVolume = res?.data?.dailyVolume;
  if (dailyVolume == null) throw new Error(`OpenOcean API missing dailyVolume for ${options.chain}`);

  if (options.chain === CHAIN.POLYGON && options.startOfDay >= POLYGON_CHECK_FROM) {
    // book the router's own swaps when the API figure is below them or far above them
    const routerVolume = await getPolygonRouterVolume(options);
    const routerUsd = await routerVolume.getUSDValue();
    if (dailyVolume < routerUsd || (routerUsd > 0 && dailyVolume > MAX_API_TO_ROUTER_RATIO * routerUsd))
      return { dailyVolume: routerVolume };
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  adapter: chainConfig,
};

export default adapter;
