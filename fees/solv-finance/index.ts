import { Chain } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { FetchOptions, FetchV2, SimpleAdapter } from "../../adapters/types";
import { addGasTokensReceived, addTokensReceived } from "../../helpers/token";
import { Balances } from "@defillama/sdk";
import { getConfig } from "../../helpers/cache";
import BigNumber from "bignumber.js";

const feesConfig =
  "https://raw.githubusercontent.com/solv-finance/solv-protocol-defillama/main/solv-fees-v2.json";

const NAV_ABI =
  "function getSubscribeNav(bytes32 poolId_, uint256 time_) view returns (uint256 nav_, uint256 navTime_)";
const SECONDS_PER_DAY = 86400;
// Solv's NAV oracle normally posts a daily NAV per pool, but it skips days at times and posts the
// accumulated NAV later. Carrying the last accrual rate forward stops those skipped days from
// reading 0 and the catch-up day from booking the whole gap. Pools whose latest record is older
// than MAX_NAV_RATE_AGE_DAYS are treated as inactive instead of projected.
const MAX_NAV_RATE_AGE_DAYS = 14;
const MAX_PREV_NAV_LOOKBACK_DAYS = 14;

// `configKey` is Solv's key in solv-fees-v2.json when it differs from the
// DefiLlama chain name (options.chain). Without it the config lookup silently
// misses and the chain reports $0.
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
  //[CHAIN.ROOTSTOCK]: { start: "2024-09-17", configKey: "rootstock" },
  [CHAIN.AILAYER]: { start: "2024-09-17" },
  [CHAIN.SONEIUM]: { start: "2025-03-17" },
  [CHAIN.INK]: { start: "2025-03-17" },
  [CHAIN.BERACHAIN]: { start: "2025-03-17", configKey: "bera" },
  [CHAIN.HYPERLIQUID]: { start: "2025-03-17", configKey: "hyper" },
};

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
  const pools = contracts[configKey];

  const { dailyFees, dailyRevenue, dailySupplySideRevenue } = await fees(options, pools);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

async function fees(options: FetchOptions, pools: any[]) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  if (!pools || pools.length === 0)
    return { dailyFees, dailyRevenue, dailySupplySideRevenue };
  
  const shareConcretes = await concrete(pools, options);
  const fromTimestamp = options.fromTimestamp * 1000;
  const toTimestamp = options.toTimestamp * 1000;

  const [yesterdayNavs, todayNavs, poolBaseInfos, todayShareTotalValues] = await Promise.all([
    options.fromApi.multiCall({
      abi: NAV_ABI,
      calls: pools.map((pool: { navOracle: string; poolId: string }) => ({
        target: pool.navOracle,
        params: [pool.poolId, fromTimestamp],
      })),
    }),
    options.toApi.multiCall({
      abi: NAV_ABI,
      calls: pools.map((pool: { navOracle: string; poolId: string }) => ({
        target: pool.navOracle,
        params: [pool.poolId, toTimestamp],
      })),
    }),
    options.api.multiCall({
      abi: `function slotBaseInfo(uint256 slot_) view returns (tuple(address issuer, address currency, uint64 valueDate, uint64 maturity, uint64 createTime, bool transferable, bool isValid))`,
      calls: pools.map((pool: { openFundShareAddress: string; openFundShareSlot: string }) => ({
        target: shareConcretes[pool.openFundShareAddress],
        params: [pool.openFundShareSlot],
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

  const navRates = await getNavRates(options, pools, yesterdayNavs, todayNavs);
  const windowSeconds = options.toTimestamp - options.fromTimestamp + 1;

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

    const yesterdayNav = BigNumber(yesterdayNavs[i].nav_);
    const todayShares = BigNumber(todayShareTotalValues[i]);
    const todayNav = BigNumber(todayNavs[i].nav_);

    const poolBaseInfo = poolBaseInfos[i];

    const currencyDecimal = BigNumber(currencyDecimals[i]);
    const sharesDecimal = BigNumber(10).pow(18);

    if (subscriptionFee) {
      // Calculate subscription fee: daily subscription amount * (nav - 1)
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

    // fee = net value increase after on-chain deduction * today's shares / (1 - corresponding fund's revenue_ratio)
    const navRate = navRates[i];
    const navGrowth = navRate ? navRate.times(windowSeconds) : todayNav.minus(yesterdayNav);
    let fee = navGrowth.times(todayShares.div(1e18)).div(BigNumber(1).minus(revenueRatio));

    dailyFees.add(poolBaseInfo.currency, fee.toNumber(), METRIC.STAKING_REWARDS);
    dailyRevenue.add(poolBaseInfo.currency, Math.max(0, fee.times(revenueRatio).toNumber()), METRIC.STAKING_REWARDS);
    dailySupplySideRevenue.add(poolBaseInfo.currency, fee.times(BigNumber(1).minus(revenueRatio)).toNumber(), METRIC.STAKING_REWARDS);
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

// NAV per second accrued since the previous published NAV record, or null when the pool has no
// recent record to derive a rate from.
async function getNavRates(
  options: FetchOptions,
  pools: any[],
  yesterdayNavs: any[],
  todayNavs: any[],
): Promise<(BigNumber | null)[]> {
  const rates: (BigNumber | null)[] = pools.map((_, i) => {
    const todayNavTime = Number(todayNavs[i].navTime_);
    const yesterdayNavTime = Number(yesterdayNavs[i].navTime_);
    // a new NAV was published during this window: its growth accrued over the time since the record before it
    if (todayNavTime > yesterdayNavTime && yesterdayNavTime > 0)
      return BigNumber(todayNavs[i].nav_).minus(yesterdayNavs[i].nav_).div(todayNavTime - yesterdayNavTime);
    return null;
  });

  let pending = pools
    .map((_, i) => i)
    .filter((i) => {
      const todayNavTime = Number(todayNavs[i].navTime_);
      return rates[i] === null && todayNavTime > 0 && options.toTimestamp - todayNavTime <= MAX_NAV_RATE_AGE_DAYS * SECONDS_PER_DAY;
    });

  // the oracle maps a timestamp in seconds to the record stored for that day, falling back to the
  // latest record, so walk back day by day until the record before the latest one is found
  for (let daysBack = 1; daysBack <= MAX_PREV_NAV_LOOKBACK_DAYS && pending.length > 0; daysBack++) {
    const previousNavs = await options.toApi.multiCall({
      abi: NAV_ABI,
      calls: pending.map((i) => ({
        target: pools[i].navOracle,
        params: [pools[i].poolId, Number(todayNavs[i].navTime_) - daysBack * SECONDS_PER_DAY],
      })),
    });
    const stillPending: number[] = [];
    pending.forEach((i, j) => {
      const todayNavTime = Number(todayNavs[i].navTime_);
      const previousNavTime = Number(previousNavs[j].navTime_);
      if (previousNavTime > 0 && previousNavTime < todayNavTime)
        rates[i] = BigNumber(todayNavs[i].nav_).minus(previousNavs[j].nav_).div(todayNavTime - previousNavTime);
      else
        stillPending.push(i);
    });
    pending = stillPending;
  }

  return rates;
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
  Fees: 'All yields are generated from staking assets and mint/redemption fees.',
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

const adapter: SimpleAdapter = { adapter: {}, version: 2, pullHourly: true, methodology, breakdownMethodology, allowNegativeValue: true };

Object.keys(chains).forEach((chain: Chain) => {
  adapter.adapter![chain] = {
    fetch,
    start: chains[chain].start,
  };
});

export default adapter;
