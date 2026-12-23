import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// MERIDIAN V3 Factory on Ink Mainnet (https://meridianx.fun)
// Source: https://github.com/meridianxfun/meridian-protocol/blob/main/contracts/src/MeridianV3Factory.sol
const MERIDIAN_V3_FACTORY = "0x7c504193ce1aC4Ae4C54187CB7ce526c135c88bc";

// On-chain fee split in MeridianV3Factory.collectFees (lines 351-352):
// 20% (2_000 / 10_000) of anchorFees goes to protocol treasury, 80% goes to token creator / fee splits.

const FEES_COLLECTED_EVENT =
  "event FeesCollected(address indexed token, uint256 anchorFees, uint256 tokenFeesBurned)";

const TOKEN_INDEX_ABI = "function tokenIndexPlusOne(address) view returns (uint256)";
const ALL_TOKENS_ABI =
  "function allTokens(uint256) view returns (address token, address pool, address anchorToken, address creator, string name, string symbol, string imageURI, string description, string socials, uint256 createdAt, uint256 totalSupply, uint16 tradeFeeBps, uint8 feeMode, bool antiSnipe, uint256 lpTokenId, int24 initTick)";

const LABELS = {
  FEES: "LP Trading Fees",
  PROTOCOL_REVENUE: "LP Trading Fees To Treasury",
  SUPPLY_SIDE: "LP Trading Fees To Creators",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const logs = await options.getLogs({
    target: MERIDIAN_V3_FACTORY,
    eventAbi: FEES_COLLECTED_EVENT,
  });

  if (logs.length === 0) {
    return {
      dailyFees,
      dailyRevenue,
      dailyProtocolRevenue,
      dailySupplySideRevenue,
    };
  }

  const uniqueTokens = [...new Set(logs.map((l: any) => l.token.toLowerCase()))];

  const indices: string[] = await options.api.multiCall({
    abi: TOKEN_INDEX_ABI,
    target: MERIDIAN_V3_FACTORY,
    calls: uniqueTokens,
  });

  const validPairs: { token: string; index: number }[] = [];
  for (let i = 0; i < uniqueTokens.length; i++) {
    const idxPlusOne = Number(indices[i]);
    if (idxPlusOne > 0) {
      validPairs.push({ token: uniqueTokens[i], index: idxPlusOne - 1 });
    }
  }

  const tokenInfos = await options.api.multiCall({
    abi: ALL_TOKENS_ABI,
    target: MERIDIAN_V3_FACTORY,
    calls: validPairs.map((p) => p.index),
  });

  const tokenToAnchor: Record<string, string> = {};
  for (let i = 0; i < validPairs.length; i++) {
    if (tokenInfos[i]?.anchorToken) {
      tokenToAnchor[validPairs[i].token] = tokenInfos[i].anchorToken;
    }
  }

  for (const log of logs) {
    const anchorFees = BigInt(log.anchorFees);
    if (anchorFees === 0n) continue;

    const anchorToken = tokenToAnchor[log.token.toLowerCase()];
    if (!anchorToken) continue;

    const treasuryCut = (anchorFees * 2000n) / 10000n;
    const creatorCut = anchorFees - treasuryCut;

    dailyFees.add(anchorToken, anchorFees, LABELS.FEES);
    dailyRevenue.add(anchorToken, treasuryCut, LABELS.PROTOCOL_REVENUE);
    dailyProtocolRevenue.add(anchorToken, treasuryCut, LABELS.PROTOCOL_REVENUE);
    dailySupplySideRevenue.add(anchorToken, creatorCut, LABELS.SUPPLY_SIDE);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Quote-token (WETH, USDC, xStocks) Uniswap V3 LP fees collected by MeridianV3Factory from permanently locked launchpad pools on Ink Mainnet.",
  Revenue: "20% of collected quote-token LP fees routed to the MERIDIAN protocol treasury.",
  ProtocolRevenue: "20% of collected quote-token LP fees routed to the MERIDIAN protocol treasury.",
  SupplySideRevenue: "80% of collected quote-token LP fees distributed to token creators and configured fee-split recipients.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.FEES]: "100% of quote-token Uniswap V3 LP fees collected via MeridianV3Factory.collectFees.",
  },
  Revenue: {
    [LABELS.PROTOCOL_REVENUE]: "20% protocol treasury share of collected quote-token LP fees.",
  },
  ProtocolRevenue: {
    [LABELS.PROTOCOL_REVENUE]: "20% protocol treasury share of collected quote-token LP fees.",
  },
  SupplySideRevenue: {
    [LABELS.SUPPLY_SIDE]: "80% creator and fee-split recipient share of collected quote-token LP fees.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-17",
  methodology,
  breakdownMethodology,
};

export default adapter;
