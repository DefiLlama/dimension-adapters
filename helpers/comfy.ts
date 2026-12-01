import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "./chains";
import { getDefaultDexTokensBlacklisted } from "./lists";
import { isCoreAsset } from "./prices";

// Comfy (comfy.fun) runs its own PancakeSwap Infinity deployment on 0G, listed as two products:
// - Comfy Launchpad: one pool per launched token, each using Comfy's launch hook, which takes an extra trading charge.
// - Comfy DEX: listed pairs such as iAI/0G and USDZ/0G, every pool without the launch hook.
const deployment = {
  // Production Infinity manager. https://chainscan.0g.ai/address/0xaabd31f24914b48daea998e69683225e289d08b0
  manager: "0xaabd31f24914b48daea998e69683225e289d08b0",
  // Production launch hook. https://chainscan.0g.ai/address/0x809acd73ac30b4e2d2dfd7d35b1fda850dcd4334
  launchHook: "0x809acd73ac30b4e2d2dfd7d35b1fda850dcd4334",
  // Launch fee splitter. https://chainscan.0g.ai/address/0x500acfbb2199d35ab1aa87736665d76c56bf633e
  splitter: "0x500acfbb2199d35ab1aa87736665d76c56bf633e",
  // Manager creation. https://chainscan.0g.ai/tx/0xc8108c1b02fedd0ac718533ce80b0f7979d0f1dc996c61b90c992eb5c4cc6d74
  managerStartBlock: 45552804,
  // Splitter creation. https://chainscan.0g.ai/tx/0x61ed07ba7b09b683bdec439e088f54b4109bf115ae631331d25cde644ac3842f
  splitterStartBlock: 45552817,
  quoteCurrencies: [
    // Native 0G uses CurrencyLibrary.NATIVE. https://github.com/pancakeswap/infinity-core/blob/d0e879334da8ea789a895d864dbe34259ea9fb65/src/types/Currency.sol
    "0x0000000000000000000000000000000000000000",
    // USDC.e. https://chainscan.0g.ai/address/0x1f3aa82227281ca364bfb3d253b0f1af1da6473e
    "0x1f3aa82227281ca364bfb3d253b0f1af1da6473e",
    // W0G. https://chainscan.0g.ai/address/0x1cd0690ff9a693f5ef2dd976660a8dafc81a109c
    "0x1cd0690ff9a693f5ef2dd976660a8dafc81a109c",
  ],
};

const events = {
  initialize: "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, address hooks, uint24 fee, bytes32 parameters, uint160 sqrtPriceX96, int24 tick)",
  swap: "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee, uint16 protocolFee)",
  configured: "event PoolConfigured(bytes32 indexed poolId, uint16 protocolBps, uint16 creatorBps)",
  charge: "event ChargeTaken(bytes32 indexed poolId, address indexed router, bool isBuy, uint256 quoteAmount, uint256 baseFee, uint256 openingFee, uint256 creatorTax, address currency)",
};

export type ComfyMarket = "launchpad" | "dex";

type Pool = { currency0: string; currency1: string; volumeCurrency: string; excluded: boolean };
type Swap = { id: string; amount0: bigint; amount1: bigint; fee: bigint; protocolFee: bigint };
type Charge = { poolId: string; currency: string; isBuy: boolean; baseFee: bigint; openingFee: bigint; creatorTax: bigint };

const fetchMarket = (market: ComfyMarket) => async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const toBlock = await options.getToBlock();
  const blacklist = new Set(getDefaultDexTokensBlacklisted(options.chain));
  // Pools of this market, keyed by lowercase pool id.
  const pools = new Map<string, Pool>();

  if (toBlock >= deployment.managerStartBlock) {
    const initialized = await options.getLogs({
      target: deployment.manager, fromBlock: deployment.managerStartBlock, toBlock,
      eventAbi: events.initialize, cacheInCloud: true,
    });
    for (const log of initialized) {
      const isLaunchPool = log.hooks.toLowerCase() === deployment.launchHook;
      if (isLaunchPool !== (market === "launchpad")) continue;
      const currency0 = log.currency0.toLowerCase();
      const currency1 = log.currency1.toLowerCase();
      const volumeCurrency = deployment.quoteCurrencies.find(currency => currency === currency0 || currency === currency1)
        ?? (isCoreAsset(options.chain, currency0) ? currency0 : currency1);
      pools.set(log.id.toLowerCase(), {
        currency0, currency1, volumeCurrency,
        excluded: blacklist.has(currency0) || blacklist.has(currency1),
      });
    }

    const swaps: Swap[] = await options.getLogs({ target: deployment.manager, eventAbi: events.swap });
    for (const swap of swaps) {
      const pool = pools.get(swap.id.toLowerCase());
      if (!pool || pool.excluded) continue;
      const amount0 = BigInt(swap.amount0);
      const amount1 = BigInt(swap.amount1);
      const volume = pool.volumeCurrency === pool.currency0 ? amount0 : amount1;
      dailyVolume.add(pool.volumeCurrency, volume < 0n ? -volume : volume);
      const input = amount0 < 0n ? -amount0 : -amount1;
      const inputCurrency = amount0 < 0n ? pool.currency0 : pool.currency1;
      // Swap reports rates, not the exact fee rounded at each crossed tick. Protocol fees are included in fee.
      // Rates use millionths. https://github.com/pancakeswap/infinity-core/blob/d0e879334da8ea789a895d864dbe34259ea9fb65/src/libraries/ProtocolFeeLibrary.sol
      const fees = input * BigInt(swap.fee) / 1_000_000n;
      const protocolFees = input * BigInt(swap.protocolFee) / 1_000_000n;
      dailyFees.add(inputCurrency, fees, "Trading Fees");
      dailyRevenue.add(inputCurrency, protocolFees, "Trading Fees To Protocol");
      dailySupplySideRevenue.add(inputCurrency, fees - protocolFees, "Trading Fees To Liquidity Providers");
    }

    // Only launch pools pay the launch hook's charge.
    if (market === "launchpad" && toBlock >= deployment.splitterStartBlock) {
      const protocolShares = new Map<string, bigint>();
      const configured = await options.getLogs({
        target: deployment.splitter, fromBlock: deployment.splitterStartBlock, toBlock,
        eventAbi: events.configured, cacheInCloud: true,
      });
      for (const log of configured) protocolShares.set(log.poolId.toLowerCase(), BigInt(log.protocolBps));

      const charges: Charge[] = await options.getLogs({ target: deployment.launchHook, eventAbi: events.charge });
      for (const charge of charges) {
        const pool = pools.get(charge.poolId.toLowerCase());
        if (!pool) throw new Error(`Comfy charge for pool ${charge.poolId} has no launch pool`);
        if (pool.excluded) continue;
        const currency = charge.currency.toLowerCase();
        if (currency !== pool.currency0 && currency !== pool.currency1)
          throw new Error(`Comfy charge does not match pool ${charge.poolId}`);
        const protocolBps = protocolShares.get(charge.poolId.toLowerCase());
        if (protocolBps === undefined) throw new Error(`Comfy pool ${charge.poolId} is missing its PoolConfigured event`);
        const baseFee = BigInt(charge.baseFee);
        const openingFee = BigInt(charge.openingFee);
        const creatorTax = BigInt(charge.creatorTax);
        const fees = baseFee + openingFee + creatorTax;
        // The splitter rounds aggregated pending fees at sweep time. This estimates entitlement on each trade date.
        // PoolConfigured.protocolBps uses basis points, where 10,000 is 100%.
        const protocolFees = (baseFee + openingFee) * protocolBps / 10_000n;
        dailyFees.add(currency, fees, "Trading Fees");
        dailyRevenue.add(currency, protocolFees, "Trading Fees To Protocol");
        dailySupplySideRevenue.add(currency, fees - protocolFees, "Trading Fees To Creators");
        // Buy input reaches the core after the hook charge. Sell quote output is already gross of that charge.
        if (charge.isBuy && currency === pool.volumeCurrency) dailyVolume.add(currency, fees);
      }
    }
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const treasuryMethodology = {
  "Trading Fees To Protocol": "Comfy's share of trading fees, accrued at trade time using on-chain rates and pool settings, subject to rounding.",
};

const methodology: Record<ComfyMarket, { methodology: SimpleAdapter["methodology"]; supplySide: Record<string, string> }> = {
  launchpad: {
    methodology: {
      Volume: "One quote-currency side of each swap in a Comfy launch pool, including the launch hook's charge deducted before buy input reaches the pool.",
      Fees: "Pool swap fees, estimated from each swap's input and emitted rate, plus the launch hook's trading charge.",
      Revenue: "Comfy's share of pool fees and of the launch hook's charge, accrued at trade time using on-chain rates and pool settings, subject to rounding.",
      ProtocolRevenue: "Comfy's treasury share of pool fees and of the launch hook's charge, accrued at trade time, subject to rounding.",
      SupplySideRevenue: "Pool fees to liquidity providers, and the launch hook's charge to token creators.",
    },
    supplySide: {
      "Trading Fees To Liquidity Providers": "Pool trading fees allocated to liquidity providers after the protocol share.",
      "Trading Fees To Creators": "Launch hook charges allocated to creators, including allocations funded from their share.",
    },
  },
  dex: {
    methodology: {
      Volume: "One quote-currency side of each swap in Comfy's listed pairs.",
      Fees: "Pool swap fees, estimated from each swap's input and emitted rate. Includes Comfy's venue fee, which is the Infinity protocol fee.",
      Revenue: "Comfy's venue fee: the Infinity protocol fee, paid to Comfy's treasury.",
      ProtocolRevenue: "Comfy's venue fee: the Infinity protocol fee, paid to Comfy's treasury.",
      SupplySideRevenue: "Pool fees to liquidity providers after the venue fee.",
    },
    supplySide: {
      "Trading Fees To Liquidity Providers": "Pool trading fees allocated to liquidity providers after the protocol share.",
    },
  },
};

export function comfyAdapter(market: ComfyMarket): SimpleAdapter {
  return {
    version: 2,
    pullHourly: true,
    chains: [CHAIN.OG],
    start: "2026-09-28",
    fetch: fetchMarket(market),
    methodology: methodology[market].methodology,
    breakdownMethodology: {
      Fees: {
        "Trading Fees": "Trading fees paid by users, with pool fees estimated from each swap's input and emitted rate.",
      },
      Revenue: treasuryMethodology,
      ProtocolRevenue: treasuryMethodology,
      SupplySideRevenue: methodology[market].supplySide,
    },
  };
}
