import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import {
  addAsset,
  getAppCalls,
  getPaymentsTo,
  RouterSwap,
  ROUTER_V4_ADDRESS,
  ROUTER_V4_APP_ID,
  routerSwapsIn,
} from "../../helpers/haystack";

// The minimum balance an asset opt-in costs the router
const ASSET_MIN_BALANCE = 100_000;

// The input a swap spent: the input transfer less what came back of it. For an ALGO input, the event's refund is all
// ALGO returned, the funding payment's included, and the route's ALGO also paid the minimum balance of the assets it
// opted into and AlgoFi pool call fees, which aren't swap input either (the Haystack crawler's v4AmountIn).
function amountSpent(swap: RouterSwap, call: any, funding: number): number {
  if (swap.assetIn !== 0) return Math.max(swap.amountIn - swap.refunded, 0);
  let costs = 0;
  for (const inner of call['inner-txns'] || []) {
    costs += inner.fee || 0;
    const axfer = inner['asset-transfer-transaction'];
    if (axfer && inner.sender === ROUTER_V4_ADDRESS && axfer.receiver === ROUTER_V4_ADDRESS && !axfer.amount && !axfer['close-to'])
      costs += ASSET_MIN_BALANCE;
  }
  const spent = swap.amountIn + funding;
  if (swap.refunded + costs > spent) return swap.amountIn;
  return Math.min(spent - swap.refunded - costs, swap.amountIn);
}

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const dailyVolume = options.createBalances();

  // An ALGO input may come with a funding payment to the router from the same sender, directly before the input
  // transfer (which comes directly before the route call)
  const fundings = new Map<string, any>();
  for (const payment of await getPaymentsTo(ROUTER_V4_ADDRESS, startTimestamp, endTimestamp)) {
    if (payment.group) fundings.set(`${payment.group}:${payment['intra-round-offset']}`, payment);
  }
  const fundingFor = (call: any, swap: RouterSwap) => {
    if (!call.group || call['intra-round-offset'] === undefined) return 0;
    const payment = fundings.get(`${call.group}:${call['intra-round-offset'] - 2}`);
    if (!payment || payment.sender !== swap.sender || payment['payment-transaction']['close-remainder-to']) return 0;
    return payment['payment-transaction'].amount;
  };

  for await (const root of getAppCalls(ROUTER_V4_APP_ID, startTimestamp, endTimestamp)) {
    for (const { call, swap } of routerSwapsIn(root)) {
      // a route called from another app's call has its own inner group, which the indexer root doesn't show
      const funding = call === root ? fundingFor(call, swap) : 0;
      const amount = amountSpent(swap, call, funding);
      addAsset(dailyVolume, swap.assetIn, amount);
    }
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ALGORAND],
  start: '2026-10-28',
  methodology: {
    Volume: "Input spent by every swap through the Haystack Router (ORDER_ROUTER v4, app 3757715482), from each route call's Swap event, by every client of the router.",
  },
};

export default adapter;
