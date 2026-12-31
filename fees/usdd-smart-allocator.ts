import { FetchOptions, SimpleAdapter } from "../adapters/types";
import AaveAbis from "../helpers/aave/abi";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// operatorAddress in https://openapi.usdd.io/api/v1/smart-allocator/detail-overview, the same holders as the TVL listing
const OPERATORS = [
  '0xD00e0079B8CAB524F3fa20EA879a7736E512a5Fc',
  '0x7a33e07FAF9EFDd97E538C31D4b655c0D993Bc2F',
];

const ABI = {
  scaledBalanceOf: 'function scaledBalanceOf(address) view returns (uint256)',
  convertToAssets: 'function convertToAssets(uint256) view returns (uint256)',
};
const RAY = 10n ** 27n;

const AAVE_YIELD = 'Aave Yields';
const SKY_YIELD = 'Sky Savings Yields';
const SPARK_YIELD = 'Spark Savings Yields';
const MORPHO_YIELD = 'Morpho Yields';

type ChainConfig = {
  start: string;
  aavePool: string;
  aTokens: { aToken: string; asset: string }[];
  vaults: { vault: string; asset: string; label: string; fromBlock?: number }[];
};

const { USDC, USDT, USDS, sUSDS } = ADDRESSES.ethereum;

// the operators' yield-bearing positions in the TVL listing (projects/usdd-smart-allocator in DefiLlama-Adapters); fromBlock is the vault's deploy block
const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.ETHEREUM]: {
    start: '2025-06-22',
    aavePool: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
    aTokens: [
      { aToken: '0x98C23E9d8f34FEFb1B7BD6a91B7FF122F4e16F5c', asset: USDC }, // aEthUSDC
      { aToken: '0x23878914EFE38d27C4D67Ab83ed1b93A74D4086a', asset: USDT }, // aEthUSDT
    ],
    vaults: [
      { vault: sUSDS, asset: USDS, label: SKY_YIELD },
      { vault: '0xBc65ad17c5C0a2A4D159fa5a503f4992c7B545FE', asset: USDC, label: SPARK_YIELD }, // sUSDC
      { vault: '0x28B3a8fb53B741A8Fd78c0fb9A6B2393d896a43d', asset: USDC, label: SPARK_YIELD, fromBlock: 23484422 }, // spUSDC
      { vault: '0xe2e7a17dFf93280dec073C995595155283e3C372', asset: USDT, label: SPARK_YIELD, fromBlock: 23484439 }, // spUSDT
      { vault: '0xBEEF01735c132Ada46AA9aA4c54623cAA92A64CB', asset: USDC, label: MORPHO_YIELD }, // steakUSDC
      { vault: '0xbEef047a543E45807105E51A8BBEFCc5950fcfBa', asset: USDT, label: MORPHO_YIELD }, // steakUSDT
      { vault: '0xdd0f28e19C1780eb6396170735D45153D261490d', asset: USDC, label: MORPHO_YIELD }, // gtUSDC
      { vault: '0x23f5E9c35820f4baB695Ac1F19c203cC3f8e1e11', asset: USDT, label: MORPHO_YIELD, fromBlock: 24568955 }, // skyMoneyUsdtSavings
    ],
  },
  [CHAIN.PLASMA]: {
    start: '2026-01-09',
    aavePool: '0x925a2A7214Ed92428B5b1B090F80b25700095e12',
    aTokens: [{ aToken: '0x5D72a9d9A9510Cd8cBdBA12aC62593A58930a948', asset: ADDRESSES.plasma.USDT0 }], // aPlaUSDT0
    vaults: [],
  },
};

const fetch = async ({ chain, createBalances, fromApi, toApi, getFromBlock }: FetchOptions) => {
  const dailyFees = createBalances();
  const { aavePool, aTokens, vaults } = chainConfig[chain];
  const startBlock = await getFromBlock();

  // the closing balance is priced at the start and at the end of the window, so a deposit or a withdrawal is not counted as yield
  const aavePositions = aTokens.flatMap((token) => OPERATORS.map((operator) => ({ ...token, operator })));
  const scaledBalances = await toApi.multiCall({ abi: ABI.scaledBalanceOf, calls: aavePositions.map(({ aToken, operator }) => ({ target: aToken, params: operator })) });
  const incomeCalls = aavePositions.map(({ asset }) => ({ target: aavePool, params: asset }));
  const incomesBefore = await fromApi.multiCall({ abi: AaveAbis.getReserveNormalizedIncome, calls: incomeCalls });
  const incomesAfter = await toApi.multiCall({ abi: AaveAbis.getReserveNormalizedIncome, calls: incomeCalls });
  aavePositions.forEach(({ asset }, i) => {
    dailyFees.add(asset, BigInt(scaledBalances[i]) * (BigInt(incomesAfter[i]) - BigInt(incomesBefore[i])) / RAY, AAVE_YIELD);
  });

  // fromApi reads the block before startBlock, so a vault counts only if it was deployed earlier
  const vaultPositions = vaults.filter(({ fromBlock = 0 }) => fromBlock < startBlock).flatMap((vault) => OPERATORS.map((operator) => ({ ...vault, operator })));
  const shares = await toApi.multiCall({ abi: 'erc20:balanceOf', calls: vaultPositions.map(({ vault, operator }) => ({ target: vault, params: operator })) });
  const assetCalls = vaultPositions.map(({ vault }, i) => ({ target: vault, params: shares[i] }));
  const assetsBefore = await fromApi.multiCall({ abi: ABI.convertToAssets, calls: assetCalls });
  const assetsAfter = await toApi.multiCall({ abi: ABI.convertToAssets, calls: assetCalls });
  vaultPositions.forEach(({ asset, label }, i) => {
    dailyFees.add(asset, BigInt(assetsAfter[i]) - BigInt(assetsBefore[i]), label);
  });

  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // gross fees only: the docs promise the yield to users, a risk reserve and the treasury, but no public source shows the split
  skipBreakdownValidation: true,
  // the same yield is supply side in fees/aave-v3, fees/makerdao, fees/spark-liquidity-layer and fees/morpho
  doublecounted: true,
  // a Morpho vault's share price can fall on bad debt; that loss is counted, not clamped
  allowNegativeValue: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Fees: "Yield earned by the stablecoin reserve the USDD Smart Allocator invests in Aave, Sky, Spark and Morpho on Ethereum and Plasma. The USDT it supplies to JustLend on Tron and the reward tokens it receives are not counted, and interest it pays on Aave loans is not subtracted.",
  },
  breakdownMethodology: {
    Fees: {
      [AAVE_YIELD]: "Interest on the USDC and USDT supplied to Aave.",
      [SKY_YIELD]: "Sky Savings Rate earned on sUSDS.",
      [SPARK_YIELD]: "Yield on the USDC and USDT deposited in the Spark savings vaults.",
      [MORPHO_YIELD]: "Yield on the USDC and USDT deposited in Morpho vaults.",
    },
  },
};

export default adapter;
