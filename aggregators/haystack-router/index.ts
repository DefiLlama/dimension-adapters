import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import {
  addAsset,
  getAppCalls,
  getPaymentsTo,
  IndexerTxn,
  RouterSwap,
  ROUTER_V4_ADDRESS,
  ROUTER_V4_APP_ID,
  routerSwapsIn,
} from "../../helpers/haystack";

// The minimum balance an asset opt-in costs the router
const ASSET_MIN_BALANCE = 100_000n;

// The input a swap spent: the input transfer less what came back of it. For an ALGO input, the event's refund is all
// ALGO returned, the funding payment's included, and the route's ALGO also paid the minimum balance of the assets it
// opted into and AlgoFi pool call fees, which aren't swap input either (the Haystack crawler's v4AmountIn).
function amountSpent(swap: RouterSwap, call: IndexerTxn, funding: bigint): bigint {
  if (swap.assetIn !== 0) return swap.refunded > swap.amountIn ? 0n : swap.amountIn - swap.refunded;
  let costs = 0n;
  for (const inner of call['inner-txns'] || []) {
    costs += BigInt(inner.fee || 0);
    const axfer = inner['asset-transfer-transaction'];
    if (axfer && inner.sender === ROUTER_V4_ADDRESS && axfer.receiver === ROUTER_V4_ADDRESS && !axfer.amount && !axfer['close-to'])
      costs += ASSET_MIN_BALANCE;
  }
  const spent = swap.amountIn + funding;
  if (swap.refunded + costs > spent) return swap.amountIn;
  const net = spent - swap.refunded - costs;
  return net < swap.amountIn ? net : swap.amountIn;
}

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const dailyVolume = options.createBalances();

  // An ALGO input may come with a funding payment to the router from the same sender, directly before the input
  // transfer (which comes directly before the route call)
  const fundings = new Map<string, IndexerTxn>();
  for (const payment of await getPaymentsTo(ROUTER_V4_ADDRESS, startTimestamp, endTimestamp)) {
    if (payment.group) fundings.set(`${payment.group}:${payment['intra-round-offset']}`, payment);
  }
  const fundingFor = (call: IndexerTxn, swap: RouterSwap): bigint => {
    if (!call.group || call['intra-round-offset'] === undefined) return 0n;
    const payment = fundings.get(`${call.group}:${call['intra-round-offset'] - 2}`);
    const pay = payment?.['payment-transaction'];
    if (!payment || !pay || payment.sender !== swap.sender || pay['close-remainder-to']) return 0n;
    return BigInt(pay.amount);
  };

  for await (const root of getAppCalls(ROUTER_V4_APP_ID, startTimestamp, endTimestamp)) {
    for (const { call, swap } of routerSwapsIn(root)) {
      // a route called from another app's call has its own inner group, which the indexer root doesn't show
      const funding = call === root ? fundingFor(call, swap) : 0n;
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
  // v4 took all router traffic from 2026-11-06; until then ORDER_ROUTER v3 (app 3172554435), which logs no event,
  // carried part or all of it
  start: '2026-11-06',
  methodology: {
    Volume: "Input spent by every swap through the Haystack Router (ORDER_ROUTER v4, app 3757715482), from each route call's Swap event, by every client of the router.",
  },
};

export default adapter;
