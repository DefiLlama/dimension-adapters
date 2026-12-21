import { Chain } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { FetchOptions, FetchV2, SimpleAdapter } from "../../adapters/types";
import { addGasTokensReceived, addTokensReceived } from "../../helpers/token";
import { Balances } from "@defillama/sdk";
import { getConfig } from "../../helpers/cache";
import BigNumber from "bignumber.js";

export const feesConfig =
  "https://raw.githubusercontent.com/solv-finance/solv-protocol-defillama/main/solv-fees-v2.json";

// `configKey` = Solv's chain key in solv-fees-v2.json when it differs from options.chain
const chains: { [chain: Chain]: { start: string; configKey?: string } } = {
  [CHAIN.ETHEREUM]: { start: "2024-09-17" },
  [CHAIN.BSC]: { start: "2024-09-17" },
  [CHAIN.ARBITRUM]: { start: "2024-09-17" },
  [CHAIN.MANTLE]: { start: "2024-09-17" },
  [CHAIN.MERLIN]: { start: "2024-09-17" },
  [CHAIN.CORE]: { start: "2024-09-17" },
  [CHAIN.SCROLL]: { start: "2024-09-17" },
  [CHAIN.SOLANA]: { start: "2024-09-17" },
  [CHAIN.AVAX]: { start: "2024-09-17" },
  [CHAIN.BOB]: { start: "2024-09-17" },
  [CHAIN.BASE]: { start: "2024-09-17" },
  [CHAIN.LINEA]: { start: "2024-09-17" },
  //[CHAIN.ROOTSTOCK]: { start: "2024-09-17", configKey: "rootstock" }, // disabled: bad RPC
  [CHAIN.AILAYER]: { start: "2024-09-17" },
  [CHAIN.SONEIUM]: { start: "2025-03-17" },
  [CHAIN.INK]: { start: "2025-03-17" },
  [CHAIN.BERACHAIN]: { start: "2025-03-17", configKey: "bera" },
  [CHAIN.HYPERLIQUID]: { start: "2025-03-17", configKey: "hyper" },
};

// Strategy pools on Solv's BSC market missing from solv-fees-v2.json (STRK is in https://github.com/solv-finance/solv-protocol-defillama/blob/main/solv-strategies.json); slots and createTime (XLM: value date) from the market's poolInfos
// Solv publishes no revenue ratio for them, so their NAV growth is booked as supply side only
const extraPools: { [chain: Chain]: any[] } = {
  [CHAIN.BSC]: [
    { name: "SolvBTC.STRK-BSC-SolvBTC", poolId: "0xc00e76915c5091b4ec0d8aeb9626cffa73f20cfe666d5c7108c41e9a34e91532", openFundShareSlot: "96769443930056329511588541192307341956720182465136209356917630248954824803563", createTime: 1759974130 },
    { name: "SolvBTC.HYBRID-BSC-SolvBTC", poolId: "0x84c98d5afd1404a78bd067985d1c93aea8d5b182ad5be0a7a367fbe747a3de33", openFundShareSlot: "30375782390740978689712613186241583978489152945338097906550289280081931612631", createTime: 1764124158 },
    { name: "SolvBTC.XLM-BSC-SolvBTC", poolId: "0x72726a564007cf5ea203606c493e9ff8b904941b0e83d4a32d34f3f06a59f4fd", openFundShareSlot: "89314730281011064186120193863851455611911928225607995435563033365215537088758", createTime: 1766016000 },
  ].map((pool) => ({
    ...pool,
    marketAddress: "0xaE050694c137aD777611286C316E5FDda58242F3",
    openFundShareAddress: "0xb816018e5d421e8b809a4dc01af179d86056ebdf",
    navOracle: "0x9c491539aec346aafeb0bee9a1e9d9c02ab50889",
    revenueRatio: "0",
  })),
};

// funds whose TVL is on the Solv Basis Trading listing: fees/solv-basis-trading counts them, this adapter skips them
export const basisTradingPoolIds = new Set([
  "0x4d4a6c1ec2386c5149c520a3c278dec0044bdac5798cfbb63ce224227b9899c5", // SolvBTC Trading Strategy Vault, BSC
  "0x08fc00105d8daadd85946ab00e1d3e2f20b04008a00fbe6e0fac7c956cd5846f", // SolvBTC.JUP, BSC
]);

// Solv's oracle holds 1.1398 for SolvBTC.JUP's 2024-11-24 NAV, between 1.0129 (2024-11-22) and 1.0308 (2024-11-26); use the 2024-11-22 NAV for it
const navCorrections: { [poolIdAndNavTime: string]: string } = {
  "0x08fc00105d8daadd85946ab00e1d3e2f20b04008a00fbe6e0fac7c956cd5846f-1732406400": "1012900000000000000",
};
const navOf = (poolId: string, record: any) => BigNumber(navCorrections[`${poolId.toLowerCase()}-${record.navTime_}`] ?? record.nav_);

const fetch: FetchV2 = async (options) => {
  const contracts: {
    [chain: Chain]: Array<{
      name: string;
      marketAddress: string;
      poolId: string;
      openFundShareAddress: string;
      navOracle: string;
      openFundShareSlot: string;
      revenueRatio: string;
      receivedFee?: {
        address: string[];
        token: string[];
        deployedAt: number;
      };
      subscriptionFee: boolean;
      redemptionFee?: {
        address: string[];
        token: string[];
      } | boolean;
      gasTokens?: string[];
    }>;
  } = await getConfig('solv-fi/fees', feesConfig);

  const configKey = chains[options.chain]?.configKey ?? options.chain;
  const listedPools = contracts[configKey] ?? [];
  const listedPoolIds = new Set(listedPools.map((pool) => pool.poolId.toLowerCase()));
  const newPools = (extraPools[options.chain] ?? []).filter((pool) => pool.createTime <= options.fromTimestamp && !listedPoolIds.has(pool.poolId));
  const pools = [...listedPools, ...newPools].filter((pool) => !basisTradingPoolIds.has(pool.poolId.toLowerCase()));

  const { dailyFees, dailyRevenue, dailySupplySideRevenue } = await fees(options, pools);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

export async function fees(options: FetchOptions, configPools: any[], yieldLabel: string = METRIC.STAKING_REWARDS) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  if (!configPools || configPools.length === 0)
    return { dailyFees, dailyRevenue, dailySupplySideRevenue };

  const shareConcretes = await concrete(configPools, options);
  const slotBaseInfos = await options.api.multiCall({
    abi: `function slotBaseInfo(uint256 slot_) view returns (tuple(address issuer, address currency, uint64 valueDate, uint64 maturity, uint64 createTime, bool transferable, bool isValid))`,
    calls: configPools.map((pool: { openFundShareAddress: string; openFundShareSlot: string }) => ({
      target: shareConcretes[pool.openFundShareAddress],
      params: [pool.openFundShareSlot],
    })),
  });
  // a fund's slot reads createTime 0 until the fund is created; count a fund from the first window that starts after its creation
  const isLive = (info: any) => Number(info.createTime) > 0 && Number(info.createTime) <= options.fromTimestamp;
  const pools = configPools.filter((_, i) => isLive(slotBaseInfos[i]));
  const poolBaseInfos = slotBaseInfos.filter(isLive);

  const fromTimestamp = options.fromTimestamp * 1000;
  const toTimestamp = options.toTimestamp * 1000;

  const [yesterdayNavs, todayNavs, todayShareTotalValues] = await Promise.all([
    options.fromApi.multiCall({
      abi: "function getSubscribeNav(bytes32 poolId_, uint256 time_) view returns (uint256 nav_, uint256 navTime_)",
      calls: pools.map((pool: { navOracle: string; poolId: string }) => ({
        target: pool.navOracle,
        params: [pool.poolId, fromTimestamp],
      })),
    }),
    options.toApi.multiCall({
      abi: "function getSubscribeNav(bytes32 poolId_, uint256 time_) view returns (uint256 nav_, uint256 navTime_)",
      calls: pools.map((pool: { navOracle: string; poolId: string }) => ({
        target: pool.navOracle,
        params: [pool.poolId, toTimestamp],
      })),
    }),
    options.toApi.multiCall({
      abi: "function slotTotalValue(uint256) view returns (uint256)",
      calls: pools.map((pool: { openFundShareAddress: string; openFundShareSlot: string }) => ({
        target: shareConcretes[pool.openFundShareAddress],
        params: [pool.openFundShareSlot],
      })),
    })
  ]);

  const currencyAddresses = poolBaseInfos.map((poolBaseInfo: any) => poolBaseInfo.currency);

  const currencyDecimals = await options.api.multiCall({
    abi: "function decimals() view returns (uint8)",
    calls: currencyAddresses.map((currency: string) => ({
      target: currency,
    })),
  });

  let redemptionFees: { [key: string]: { address: string, token: string } } = {};
  for (let i = 0; i < pools.length; i++) {
    const pool = pools[i];
    const revenueRatio = BigNumber(pool.revenueRatio);
    const subscriptionFee = pool.subscriptionFee;
    const redemptionFee = pool.redemptionFee;
    const receivedFee = pool.receivedFee;
    const receivedFeeGasTokens = pool.receivedFeeGasTokens;

    const yesterdayNav = navOf(pool.poolId, yesterdayNavs[i]);
    const todayShares = BigNumber(todayShareTotalValues[i]);
    const todayNav = navOf(pool.poolId, todayNavs[i]);

    const poolBaseInfo = poolBaseInfos[i];

    const currencyDecimal = BigNumber(currencyDecimals[i]);
    const sharesDecimal = BigNumber(10).pow(18);

    if (subscriptionFee) {
      const subscriptionAmount = await subscriptionFees(options, pool.marketAddress, pool.poolId);
      const subscriptionFeeAmount = BigNumber(subscriptionAmount).times(todayNav.minus(BigNumber(10).pow(currencyDecimal)));
      dailyRevenue.add(poolBaseInfo.currency, subscriptionFeeAmount.div(sharesDecimal).toNumber(), METRIC.MINT_REDEEM_FEES);
      dailyFees.add(poolBaseInfo.currency, subscriptionFeeAmount.div(sharesDecimal).toNumber(), METRIC.MINT_REDEEM_FEES);
    }

    if (redemptionFee) {
      for (const address of redemptionFee.address) {
        for (const token of redemptionFee.token) {
          redemptionFees[`${address.toLowerCase()}-${token.toLowerCase()}`] = {
            address: address,
            token: token,
          };
        }
      }
    }

    if (receivedFee) {
      const receivedFees = await received(options, receivedFee);
      dailyFees.addBalances(receivedFees, METRIC.MINT_REDEEM_FEES);
      dailyRevenue.addBalances(receivedFees, METRIC.MINT_REDEEM_FEES);
    }

    if (receivedFeeGasTokens) {
      const nativeTokenFees = await gasTokensReceived(options, receivedFeeGasTokens);
      dailyFees.addBalances(nativeTokenFees, METRIC.MINT_REDEEM_FEES);
      dailyRevenue.addBalances(nativeTokenFees, METRIC.MINT_REDEEM_FEES);
    }

    // depositors' yield = NAV change * today's shares; a gain is grossed up by the fund's revenue ratio, a loss stays with the depositors
    const supplySideYield = todayNav.minus(yesterdayNav).times(todayShares.div(1e18));
    const fee = supplySideYield.gt(0) ? supplySideYield.div(BigNumber(1).minus(revenueRatio)) : supplySideYield;

    dailyFees.add(poolBaseInfo.currency, fee.toNumber(), yieldLabel);
    dailyRevenue.add(poolBaseInfo.currency, fee.minus(supplySideYield).toNumber(), yieldLabel);
    dailySupplySideRevenue.add(poolBaseInfo.currency, supplySideYield.toNumber(), yieldLabel);
  }

  if (Object.keys(redemptionFees).length > 0) {
    const redemptionFeeAddresses = Object.values(redemptionFees).map(fee => fee.address);
    const redemptionFeeTokens = Object.values(redemptionFees).map(fee => fee.token);

    const redemptionFeeAmount = await received(options, {
      address: redemptionFeeAddresses,
      token: redemptionFeeTokens
    });
    dailyFees.addBalances(redemptionFeeAmount, METRIC.MINT_REDEEM_FEES);
    dailyRevenue.addBalances(redemptionFeeAmount, METRIC.MINT_REDEEM_FEES);
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue };
}

async function received(
  options: FetchOptions,
  contracts: any
): Promise<Balances> {
  return addTokensReceived({
    options,
    targets: contracts.address,
    tokens: contracts.token,
  });
}

async function subscriptionFees(
  options: FetchOptions,
  marketAddress: string,
  poolId: string,
): Promise<number> {
  const fromBlock = await options.getFromBlock();
  const toBlock = await options.getToBlock();

  const subscribeLogs = await options.getLogs({
    target: marketAddress,
    topics: [
      "0xc51cca244fc8e01ee10b07c39991abc0fcb99dd8650fa53b0797d3e8446451f6", // Subscribe
      poolId,
    ],
    fromBlock,
    toBlock,
  })

  let subscribeTotal = BigNumber(0);
  for (const log of subscribeLogs) {
    const subscribeAmount = parseSubscribeEvent(log.data);
    subscribeTotal = subscribeTotal.plus(subscribeAmount);
  }

  return subscribeTotal.toNumber();
}

function parseSubscribeEvent(data: string): BigNumber {
  const hexData = data.slice(2);

  if (hexData.length >= 192) {
    const valueHex = hexData.slice(64, 96);
    return BigNumber(`0x${valueHex}`);
  }

  return BigNumber(0);
}

async function concrete(pools: any[], options: FetchOptions): Promise<any> {
  var contracts: any[] = [];
  var only: any = {};
  for (var i = 0; i < pools.length; i++) {
    if (!only[pools[i].openFundShareAddress]) {
      contracts.push(pools[i]);
      only[pools[i].openFundShareAddress] = true;
    }
  }

  const concreteLists = await options.api.multiCall({
    calls: contracts.map((contract) => contract.openFundShareAddress),
    abi: "address:concrete",
  });

  let concretes: any = {};
  for (var k = 0; k < concreteLists.length; k++) {
    concretes[contracts[k].openFundShareAddress] = concreteLists[k];
  }

  return concretes;
}

async function gasTokensReceived(
  options: FetchOptions,
  multisigAddress: any
): Promise<Balances> {
  const multisigs = multisigAddress;
  return addGasTokensReceived({ multisigs, options })
}

const methodology = {
  Fees: "All yields are generated from staking assets and mint/redemption fees. A drop in a fund's NAV counts as a loss of its depositors, with no revenue.",
  Revenue: 'Protocol share of staking rewards plus all mint/redemption fees collected by Solv Protocol.',
  ProtocolRevenue: 'Protocol share of staking rewards plus all mint/redemption fees collected by Solv Protocol.',
  SupplySideRevenue: 'Staking rewards distributed to depositors.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: 'All yields are generated from staking assets.',
    [METRIC.MINT_REDEEM_FEES]: 'All mint/redemption fees.',
  },
  Revenue: {
    [METRIC.STAKING_REWARDS]: 'Protocol share of staking rewards.',
    [METRIC.MINT_REDEEM_FEES]: 'Mint/Redemption fees collected by Solv Protocol.',
  },
  ProtocolRevenue: {
    [METRIC.STAKING_REWARDS]: 'Protocol share of staking rewards.',
    [METRIC.MINT_REDEEM_FEES]: 'Mint/Redemption fees collected by Solv Protocol.',
  },
  SupplySideRevenue: {
    [METRIC.STAKING_REWARDS]: 'Staking rewards distributed to depositors.',
  },
}

const adapter: SimpleAdapter = {
  adapter: {},
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  allowNegativeValue: true, // a pool's NAV can fall between oracle posts
};

Object.keys(chains).forEach((chain: Chain) => {
  adapter.adapter![chain] = {
    fetch,
    start: chains[chain].start,
  };
});

export default adapter;
