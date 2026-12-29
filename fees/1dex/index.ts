import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { httpGet } from "../../utils/fetchURL";

const HISTORY_NODES = ["https://eos.eosusa.io", "https://eos.hyperion.eosrio.io"];
const PAGE_SIZE = 1000;

const COINGECKO_IDS: Record<string, string> = {
  A: "vaulta",
  EOS: "vaulta",
  BTC: "bitcoin",
  USDT: "tether",
  USDC: "usd-coin",
};

const TRADING_FEES_TO_1DEX = "Trading Fees To 1DEX";
const SWAP_FEES_TO_LPS = "Token Swap Fees To LPs";

const toIso = (ms: number) => new Date(ms).toISOString();

const queryActions = (node: string, params: Record<string, string | number>) =>
  httpGet(`${node}/v2/history/get_actions`, { params });

async function findSyncedNode({ startTimestamp, endTimestamp }: FetchOptions) {
  for (const node of HISTORY_NODES) {
    try {
      const { actions, last_indexed_block_time } = await queryActions(node, {
        "act.account": "eosio",
        "act.name": "onblock",
        after: toIso(startTimestamp * 1000),
        before: toIso((startTimestamp + 60) * 1000),
        limit: 1,
      });
      if (actions.length && Date.parse(`${last_indexed_block_time}Z`) >= endTimestamp * 1000) return node;
    } catch {
      console.error(`${node} is unavailable`);
    }
  }
  throw new Error("No Vaulta history node covers the requested window");
}

async function getEvents(node: string, contract: string, action: string, { startTimestamp, endTimestamp }: FetchOptions) {
  const events: any[] = [];
  let page: any[];
  do {
    const { actions } = await queryActions(node, {
      "act.account": contract,
      "act.name": action,
      after: toIso(startTimestamp * 1000),
      before: toIso(endTimestamp * 1000 - 1),
      sort: "asc",
      limit: PAGE_SIZE,
      skip: events.length,
    });
    page = actions;
    events.push(...page.map(({ act }) => act.data.ev));
  } while (page.length === PAGE_SIZE);
  return events;
}

const parseAsset = (asset: string) => {
  const [amount, symbol] = asset.split(" ");
  return { amount: Number(amount), symbol };
};

// Tokens without a price feed (XSAT, V) are valued through the other side of the same trade
function addFee(balances: Balances, fee: string, tradeSides: string[], label: string) {
  const { amount, symbol } = parseAsset(fee);
  if (!amount) return;
  if (COINGECKO_IDS[symbol]) {
    balances.addCGToken(COINGECKO_IDS[symbol], amount, label);
    return;
  }
  const sides = tradeSides.map(parseAsset);
  const feeSide = sides.find((side) => side.symbol === symbol)!;
  const otherSide = sides.find((side) => side.symbol !== symbol)!;
  if (COINGECKO_IDS[otherSide.symbol])
    balances.addCGToken(COINGECKO_IDS[otherSide.symbol], (amount * otherSide.amount) / feeSide.amount, label);
}

async function fetch(options: FetchOptions) {
  const node = await findSyncedNode(options);
  const [fills, swaps, routerOrders] = await Promise.all([
    getEvents(node, "event.velox", "emitfilled", options),
    getEvents(node, "swap.1dex", "logswap2", options),
    getEvents(node, "router.1dex", "logputorder2", options),
  ]);

  const tradingFees = options.createBalances();
  const swapFees = options.createBalances();

  for (const { base_quantity, quote_quantity, taker_fee, maker_fee } of fills)
    for (const fee of [taker_fee.base_fee, taker_fee.app_fee, maker_fee.base_fee, maker_fee.app_fee])
      addFee(tradingFees, fee, [base_quantity, quote_quantity], METRIC.TRADING_FEES);

  const swapSides: Record<string, string[]> = {};
  for (const { pool, order_id, quantity_in, quantity_out, fee } of swaps) {
    swapSides[`${pool.id}-${order_id}`] = [quantity_in, quantity_out];
    addFee(swapFees, fee, [quantity_in, quantity_out], METRIC.SWAP_FEES);
  }

  for (const { pool_id, swap_order_id, amm_taker_fee } of routerOrders)
    addFee(tradingFees, amm_taker_fee, swapSides[`${pool_id}-${swap_order_id}`], METRIC.TRADING_FEES);

  const dailyFees = options.createBalances();
  dailyFees.addBalances(tradingFees);
  dailyFees.addBalances(swapFees);
  const dailyRevenue = tradingFees.clone(1, TRADING_FEES_TO_1DEX);
  const dailySupplySideRevenue = swapFees.clone(1, SWAP_FEES_TO_LPS);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
}

const methodology = {
  Fees: "Fees paid by traders on the 1DEX order book and AMM pools.",
  Revenue: "Order book fees and the router fee on AMM swaps, both kept by 1DEX.",
  ProtocolRevenue: "Order book fees and the router fee on AMM swaps, both kept by 1DEX.",
  SupplySideRevenue: "AMM pool fees, which stay in the pools for liquidity providers.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Maker and taker fees on order book fills, plus the router's taker fee on orders filled by the AMM.",
    [METRIC.SWAP_FEES]: "Pool fee charged on every AMM swap.",
  },
  Revenue: {
    [TRADING_FEES_TO_1DEX]: "Order book and router fees kept by 1DEX.",
  },
  ProtocolRevenue: {
    [TRADING_FEES_TO_1DEX]: "Order book and router fees kept by 1DEX.",
  },
  SupplySideRevenue: {
    [SWAP_FEES_TO_LPS]: "AMM pool fees left in the pools for liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.EOS],
  fetch,
  start: "2026-03-24", // earliest full day on the history node
  methodology,
  breakdownMethodology,
};

export default adapter;
