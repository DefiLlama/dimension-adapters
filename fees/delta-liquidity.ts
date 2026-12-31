import { ChainApi } from "@defillama/sdk";
import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

type ChainConfig = {
  managers: string[];
  v3Npm: string;
  v4Posm: string;
  start: string;
};

// Ladder managers v1-v9, from DefiLlama-Adapters/projects/delta-liquidity (CONFIG.managers)
const ROBINHOOD_MANAGERS = [
  "0x64680254BF644BBdDe394b95129895c13317FeD4",
  "0xC5941433114BB47a9733CB31a0A3A3dBfF45B418",
  "0x5cA6214227D1195c4b7b4B96847b8966c688295D",
  "0xAC6a35D097bB230EB9966dDd8E5970055a622D98",
  "0x077AF3f17C0ef7Bb04A9882e1955e9C23D2F9e91",
  "0xf321ED71750C3E627a0f435C8950429f231E3497",
  "0x56Bf0F5B26d888b989a9A20eC2164F0CA560836c",
  "0xbCb96b15dC2246D242c879316c86e25e846ad5FB",
  "0x83551A233f6D7b3cb4dEFBF55AbFD887C6811ce4",
];

// Other chains' ladder managers are from the same DefiLlama-Adapters config; v3Npm/v4Posm are the managers' v3Npm()/v4Posm()
const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.ROBINHOOD]: {
    managers: ROBINHOOD_MANAGERS,
    v3Npm: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3",
    v4Posm: "0x58daec3116aae6D93017bAAea7749052E8a04fA7",
    start: "2026-08-07",
  },
  [CHAIN.BSC]: {
    managers: [
      "0x17425c9E2e4F2Ef88736E9Df578C169153444dA4",
      "0xc774edbEaf3e190b8fE9B9EBC753b58408949430",
    ],
    v3Npm: "0x7b8A01B39D58278b5DE7e48c8449c9f4F5170613",
    v4Posm: "0x7A4a5c919aE2541AeD11041A1AEeE68f1287f95b",
    start: "2026-10-23",
  },
  [CHAIN.ARC]: {
    managers: ["0xc6f0e707574fce5da8b125edd9529dbaf985e62a"],
    v3Npm: "0x39654A85A4C05127f5Fd6ED22CAeC077A0fB1377",
    v4Posm: "0x6049c9a0e26405C0985f9E3685C87d0aE917f82B",
    start: "2026-09-16",
  },
  [CHAIN.ELYSIUM]: {
    managers: [
      "0xbCd49002eF5167086459a3046c37ffEC830283dE",
      "0xb82F12DBc567596Ac144C1AE5B5cAbd8559840da",
    ],
    v3Npm: "0xF025e0Fe9E331A0eF05c2ad3C4E9C64b625cda6f",
    v4Posm: "0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518",
    start: "2026-11-10",
  },
};

// treasury() of Robinhood managers v1-v8 and of the Arc manager (Arc fees are bridged to it); swaps its income to ETH, buys DELTA and burns it
const BUYBACK_TREASURY = "0x266311a44e70363b3d168bcb38cf38cbf2ccc51f";

const V3 = 1;
const V4 = 2;

const FEES_COLLECTED_ABI = "event FeesCollected(address indexed owner, uint8 version, uint256 tokenId, uint256 userAmt0, uint256 userAmt1, uint256 fee0, uint256 fee1)";
const V3_POSITIONS_ABI = "function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)";
const V4_POOL_AND_POSITION_ABI = "function getPoolAndPositionInfo(uint256 tokenId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, uint256 info)";

const LP_FEES = "Managed LP Fees";
const LP_FEES_TO_LPS = "Managed LP Fees To LPs";
const LP_FEES_TO_PROTOCOL = "Managed LP Fees To Protocol";

const positionKey = (version: number, tokenId: bigint) => `${version}-${tokenId}`;

// Positions are often burned in the collect tx, so each one is read one block before its first collect.
const getPositionTokens = async (chain: string, { v3Npm, v4Posm }: ChainConfig, feeLogs: any[]) => {
  const firstLogByPosition = new Map<string, any>();
  for (const log of feeLogs) {
    const key = positionKey(Number(log.args.version), log.args.tokenId);
    const seen = firstLogByPosition.get(key);
    if (!seen || log.blockNumber < seen.blockNumber) firstLogByPosition.set(key, log);
  }
  const firstLogs = [...firstLogByPosition.values()];
  const tokens = new Map<string, string[]>();

  for (const block of [...new Set(firstLogs.map((log) => log.blockNumber))]) {
    const api = new ChainApi({ chain, block: block - 1 });
    const args = firstLogs.filter((log) => log.blockNumber === block).map((log) => log.args);
    const v3Ids = args.filter((a) => Number(a.version) === V3).map((a) => a.tokenId);
    const v4Ids = args.filter((a) => Number(a.version) === V4).map((a) => a.tokenId);

    if (v3Ids.length) {
      const positions = await api.multiCall({ target: v3Npm, abi: V3_POSITIONS_ABI, calls: v3Ids.map(String) });
      v3Ids.forEach((id, i) => tokens.set(positionKey(V3, id), [positions[i].token0, positions[i].token1]));
    }
    if (v4Ids.length) {
      const positions = await api.multiCall({ target: v4Posm, abi: V4_POOL_AND_POSITION_ABI, calls: v4Ids.map(String) });
      v4Ids.forEach((id, i) => {
        const { currency0, currency1 } = positions[i].poolKey;
        if (currency1 === ADDRESSES.null) throw new Error(`delta-liquidity: no V4 pool for tokenId ${id} at block ${block - 1}`);
        tokens.set(positionKey(V4, id), [currency0, currency1]);
      });
    }
  }
  return tokens;
};

const fetch = async (options: FetchOptions) => {
  const config = chainConfig[options.chain];
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const rawFeeLogs = await options.getLogs({ targets: config.managers, eventAbi: FEES_COLLECTED_ABI, onlyArgs: false });
  const feeLogs = rawFeeLogs.filter(({ args }) => {
    const total = args.userAmt0 + args.fee0 + args.userAmt1 + args.fee1;
    return total > 0n;
  });
  const positionTokens = await getPositionTokens(options.chain, config, feeLogs);

  const managersWithFees = [...new Set(feeLogs.map((log) => log.address.toLowerCase()))];
  const treasuries = await options.api.multiCall({ abi: "address:treasury", calls: managersWithFees });
  const fundsBuybacks = new Set(
    managersWithFees.filter((_, i) => treasuries[i].toLowerCase() === BUYBACK_TREASURY)
  );

  for (const { address, args } of feeLogs) {
    const tokens = positionTokens.get(positionKey(Number(args.version), args.tokenId));
    if (!tokens) throw new Error(`delta-liquidity: unknown position version ${args.version} tokenId ${args.tokenId}`);
    const toHolders = fundsBuybacks.has(address.toLowerCase());

    [[tokens[0], args.userAmt0, args.fee0], [tokens[1], args.userAmt1, args.fee1]].forEach(([token, userAmt, fee]) => {
      dailyFees.add(token, userAmt + fee, LP_FEES);
      dailySupplySideRevenue.add(token, userAmt, LP_FEES_TO_LPS);
      dailyRevenue.add(token, fee, LP_FEES_TO_PROTOCOL);
      if (toHolders) dailyHoldersRevenue.add(token, fee, METRIC.TOKEN_BUY_BACK);
      else dailyProtocolRevenue.add(token, fee, LP_FEES_TO_PROTOCOL);
    });
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "Uniswap V3/V4 LP fees earned by positions run through Delta's ladder managers, before Delta's cut. Excludes the 1% fee on range-order settlement proceeds. Tokens without a DefiLlama price are skipped.",
  Revenue: "Delta's cut of the LP fees: 1% on Robinhood managers v1-v7, 7.5% on Robinhood managers v8-v9 and on the BSC, Arc and Elysium managers.",
  SupplySideRevenue: "LP fees paid out to the position owners after Delta's cut.",
  HoldersRevenue: "Delta's cut of the LP fees from managers whose treasury spends it buying back and burning DELTA: Robinhood managers v1-v8 and the Arc manager, whose fees are bridged to that treasury.",
  ProtocolRevenue: "Delta's cut of the LP fees from managers paying a treasury that does not buy back DELTA: Robinhood manager v9 and the BSC and Elysium managers.",
};

const breakdownMethodology = {
  Fees: {
    [LP_FEES]: "LP fees earned by managed Uniswap V3/V4 positions, before Delta's cut.",
  },
  Revenue: {
    [LP_FEES_TO_PROTOCOL]: "Delta's cut of the LP fees.",
  },
  SupplySideRevenue: {
    [LP_FEES_TO_LPS]: "LP fees paid out to the position owners.",
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: "Delta's cut of the LP fees sent to the treasury that buys back and burns DELTA.",
  },
  ProtocolRevenue: {
    [LP_FEES_TO_PROTOCOL]: "Delta's cut of the LP fees sent to a treasury that does not buy back DELTA.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // Uniswap V3/V4 already counts these LP fees
  doublecounted: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
