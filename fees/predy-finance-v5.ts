import * as sdk from "@defillama/sdk";
import { gql, request } from "graphql-request";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const CONTROLLER = "0x06a61e55d4d4659b1a23c0f20aedfc013c489829";
const GET_ASSET_ABI = "function getAsset(uint256 _id) view returns ((uint256 id, uint256 pairGroupId, (address token, address supplyTokenAddress, (uint256 totalCompoundDeposited, uint256 totalNormalDeposited, uint256 totalNormalBorrowed, uint256 assetScaler, uint256 assetGrowth, uint256 debtGrowth) tokenStatus, (uint256 baseRate, uint256 kinkRate, uint256 slope1, uint256 slope2) irmParams) stablePool, (address token, address supplyTokenAddress, (uint256 totalCompoundDeposited, uint256 totalNormalDeposited, uint256 totalNormalBorrowed, uint256 assetScaler, uint256 assetGrowth, uint256 debtGrowth) tokenStatus, (uint256 baseRate, uint256 kinkRate, uint256 slope1, uint256 slope2) irmParams) underlyingPool, (uint256 riskRatio, int24 rangeSize, int24 rebalanceThreshold) riskParams, (address uniswapPool, int24 tickLower, int24 tickUpper, uint64 numRebalance, uint256 totalAmount, uint256 borrowedAmount, uint256 lastRebalanceTotalSquartAmount, uint256 lastFee0Growth, uint256 lastFee1Growth, uint256 borrowPremium0Growth, uint256 borrowPremium1Growth, uint256 fee0Growth, uint256 fee1Growth, (int256 positionAmount, uint256 lastFeeGrowth) rebalancePositionUnderlying, (int256 positionAmount, uint256 lastFeeGrowth) rebalancePositionStable, int256 rebalanceFeeGrowthUnderlying, int256 rebalanceFeeGrowthStable) sqrtAssetStatus, bool isMarginZero, bool isIsolatedMode, uint256 lastUpdateTimestamp))";
const SUBGRAPH = sdk.graph.modifyEndpoint("GxfTCbMfhaBSJaXHj88Ja1iVG9CXwGWhVQsQ8YA7oLdo");

const latestPairQuery = gql`{ pairEntities(first: 1, orderBy: createdAt, orderDirection: desc) { id } }`;
const feeDailyQuery = gql`query ($id: ID!) { feeDaily(id: $id) { borrowStableFee borrowUnderlyingFee borrowSqrtFee0 borrowSqrtFee1 } }`;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  const { pairEntities } = await request(SUBGRAPH, latestPairQuery);
  if (!pairEntities[0]?.id) throw new Error("Predy V5: no pairs found");
  const pairIds = Array.from({ length: Number(pairEntities[0].id) }, (_, i) => i + 1);
  const pairs = await options.api.multiCall({ abi: GET_ASSET_ABI, target: CONTROLLER, calls: pairIds });

  for (const [index, pair] of pairs.entries()) {
    const { feeDaily } = await request(SUBGRAPH, feeDailyQuery, { id: `${CONTROLLER}-${pairIds[index]}-${options.dateString}` });
    if (!feeDaily) continue;

    const stable = pair.stablePool.token;
    const underlying = pair.underlyingPool.token;
    const [token0, token1] = pair.isMarginZero ? [stable, underlying] : [underlying, stable];
    dailyFees.add(stable, feeDaily.borrowStableFee);
    dailyFees.add(underlying, feeDaily.borrowUnderlyingFee);
    dailyFees.add(token0, feeDaily.borrowSqrtFee0);
    dailyFees.add(token1, feeDaily.borrowSqrtFee1);
  }

  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2023-07-04",
  methodology: {
    Fees: "Fees paid by users who borrow tokens or Uniswap liquidity on Predy V5, booked when a position is updated.",
  },
};

export default adapter;
