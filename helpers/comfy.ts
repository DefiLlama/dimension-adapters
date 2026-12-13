import ADDRESSES from "./coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "./chains";
import { METRIC } from "./metrics";

// Comfy's own PancakeSwap Infinity pool manager: https://chainscan.0g.ai/address/0xaabd31f24914b48daea998e69683225e289d08b0
const POOL_MANAGER = "0xaabd31f24914b48daea998e69683225e289d08b0";
// Hook on every launchpad pool, charges the launchpad fees: https://chainscan.0g.ai/address/0x809acd73ac30b4e2d2dfd7d35b1fda850dcd4334
const LAUNCH_HOOK = "0x809acd73ac30b4e2d2dfd7d35b1fda850dcd4334";
// Splits launchpad fees between Comfy and the token creator: https://chainscan.0g.ai/address/0x500acfbb2199d35ab1aa87736665d76c56bf633e
const FEE_SPLITTER = "0x500acfbb2199d35ab1aa87736665d76c56bf633e";
// Pool manager deployment, 2026-09-28 09:46 UTC; the splitter came 13 blocks later
const START_BLOCK = 45552804;
// 0g has no coreAssets.json entry for W0G and USDC.e
const QUOTE_TOKENS = [
  ADDRESSES.null,
  "0x1f3aa82227281ca364bfb3d253b0f1af1da6473e", // USDC.e https://chainscan.0g.ai/address/0x1f3aa82227281ca364bfb3d253b0f1af1da6473e
  "0x1cd0690ff9a693f5ef2dd976660a8dafc81a109c", // W0G https://chainscan.0g.ai/address/0x1cd0690ff9a693f5ef2dd976660a8dafc81a109c
];

const EVENTS = {
  initialize: "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, address hooks, uint24 fee, bytes32 parameters, uint160 sqrtPriceX96, int24 tick)",
  swap: "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee, uint16 protocolFee)",
  poolConfigured: "event PoolConfigured(bytes32 indexed poolId, uint16 protocolBps, uint16 creatorBps)",
  chargeTaken: "event ChargeTaken(bytes32 indexed poolId, address indexed router, bool isBuy, uint256 quoteAmount, uint256 baseFee, uint256 openingFee, uint256 creatorTax, address currency)",
};

const LABELS = {
  swapFees: METRIC.SWAP_FEES,
  swapFeesToProtocol: "Swap Fees To Protocol",
  swapFeesToLps: "Swap Fees To Liquidity Providers",
  launchpadFees: "Launchpad Trading Fees",
  launchpadFeesToProtocol: "Launchpad Trading Fees To Protocol",
  launchpadFeesToCreators: "Launchpad Trading Fees To Creators",
};

export type ComfyMarket = "launchpad" | "dex";

type Pool = { quote: string; quoteIsToken0: boolean };

async function getMarketPools(options: FetchOptions, market: ComfyMarket, toBlock: number) {
  const pools = new Map<string, Pool>();
  const logs = await options.getLogs({ target: POOL_MANAGER, fromBlock: START_BLOCK, toBlock, eventAbi: EVENTS.initialize, cacheInCloud: true });
  for (const log of logs) {
    const isLaunchPool = log.hooks.toLowerCase() === LAUNCH_HOOK;
    if (isLaunchPool !== (market === "launchpad")) continue;
    const token0 = log.currency0.toLowerCase();
    const quote = QUOTE_TOKENS.find(token => token === token0 || token === log.currency1.toLowerCase());
    if (quote) pools.set(log.id.toLowerCase(), { quote, quoteIsToken0: quote === token0 });
  }
  return pools;
}

const fetchMarket = (market: ComfyMarket) => async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const toBlock = await options.getToBlock();
  const pools = toBlock < START_BLOCK ? new Map<string, Pool>() : await getMarketPools(options, market, toBlock);

  const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: EVENTS.swap });
  for (const swap of swaps) {
    const pool = pools.get(swap.id.toLowerCase());
    if (!pool) continue;
    const quoteDelta = BigInt(pool.quoteIsToken0 ? swap.amount0 : swap.amount1);
    const quoteAmount = quoteDelta < 0n ? -quoteDelta : quoteDelta;
    const fees = quoteAmount * BigInt(swap.fee) / 1_000_000n;
    const protocolFees = quoteAmount * BigInt(swap.protocolFee) / 1_000_000n;
    dailyVolume.add(pool.quote, quoteAmount);
    dailyFees.add(pool.quote, fees, LABELS.swapFees);
    dailyRevenue.add(pool.quote, protocolFees, LABELS.swapFeesToProtocol);
    dailySupplySideRevenue.add(pool.quote, fees - protocolFees, LABELS.swapFeesToLps);
  }

  if (market === "launchpad" && pools.size > 0) {
    const configured = await options.getLogs({ target: FEE_SPLITTER, fromBlock: START_BLOCK, toBlock, eventAbi: EVENTS.poolConfigured, cacheInCloud: true });
    const protocolBpsByPool = new Map<string, bigint>(configured.map((log: any) => [log.poolId.toLowerCase(), BigInt(log.protocolBps)]));

    const charges = await options.getLogs({ target: LAUNCH_HOOK, eventAbi: EVENTS.chargeTaken });
    for (const charge of charges) {
      const protocolBps = protocolBpsByPool.get(charge.poolId.toLowerCase());
      if (protocolBps === undefined) throw new Error(`Comfy pool ${charge.poolId} has no PoolConfigured event`);
      const currency = charge.currency.toLowerCase();
      const splitFees = BigInt(charge.baseFee) + BigInt(charge.openingFee);
      const fees = splitFees + BigInt(charge.creatorTax);
      const protocolFees = splitFees * protocolBps / 10_000n;
      dailyFees.add(currency, fees, LABELS.launchpadFees);
      dailyRevenue.add(currency, protocolFees, LABELS.launchpadFeesToProtocol);
      dailySupplySideRevenue.add(currency, fees - protocolFees, LABELS.launchpadFeesToCreators);
    }
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const swapFeesToProtocol = { [LABELS.swapFeesToProtocol]: "Comfy's protocol share of pool swap fees." };

const info: Record<ComfyMarket, Pick<SimpleAdapter, "methodology" | "breakdownMethodology">> = {
  launchpad: {
    methodology: {
      Volume: "Value of every buy and sell of tokens launched on Comfy, measured on the 0G or USDC.e side of the trade.",
      Fees: "Fees paid by traders of launched tokens: the launchpad fee, opening fee and creator tax on each trade, plus any pool swap fee.",
      Revenue: "Comfy's share of the launchpad and opening fees, set per token at launch, plus any pool protocol fee.",
      ProtocolRevenue: "Comfy's share of the launchpad and opening fees, set per token at launch, plus any pool protocol fee, kept by the Comfy treasury.",
      SupplySideRevenue: "Creator tax and the creator's share of the launchpad and opening fees, plus pool swap fees to liquidity providers.",
    },
    breakdownMethodology: {
      Fees: {
        [LABELS.swapFees]: "Pool swap fees paid by traders of launched tokens.",
        [LABELS.launchpadFees]: "Launchpad fee, opening fee and creator tax paid on each trade of a launched token.",
      },
      Revenue: {
        ...swapFeesToProtocol,
        [LABELS.launchpadFeesToProtocol]: "Comfy's share of the launchpad and opening fees, set per token at launch.",
      },
      ProtocolRevenue: {
        ...swapFeesToProtocol,
        [LABELS.launchpadFeesToProtocol]: "Comfy's share of the launchpad and opening fees, set per token at launch.",
      },
      SupplySideRevenue: {
        [LABELS.swapFeesToLps]: "Pool swap fees left to liquidity providers.",
        [LABELS.launchpadFeesToCreators]: "Creator tax plus the creator's share of the launchpad and opening fees.",
      },
    },
  },
  dex: {
    methodology: {
      Volume: "Value of every trade in Comfy's listed pairs, such as iAI/0G and USDZ/0G, measured on the 0G or USDC.e side.",
      Fees: "Swap fees paid by traders in Comfy's listed pairs, set per pool (0.3997% on iAI/0G).",
      Revenue: "Comfy's venue fee, the protocol share of each pool's swap fee (0.1% of trade value on iAI/0G).",
      ProtocolRevenue: "Comfy's venue fee, the protocol share of each pool's swap fee, kept by the Comfy treasury.",
      SupplySideRevenue: "Swap fees left to liquidity providers after Comfy's venue fee.",
    },
    breakdownMethodology: {
      Fees: { [LABELS.swapFees]: "Swap fees paid by traders, set per pool." },
      Revenue: swapFeesToProtocol,
      ProtocolRevenue: swapFeesToProtocol,
      SupplySideRevenue: { [LABELS.swapFeesToLps]: "Pool swap fees left to liquidity providers." },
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
    ...info[market],
  };
}
