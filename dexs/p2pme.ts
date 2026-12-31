import { CHAIN } from "../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { getP2pmeOrders, P2PME_BUY } from "../helpers/p2pme";

// p2p.me: a peer-to-peer fiat<->crypto on/off-ramp + payments app on Base and
// Polygon. We report on-ramp volume: the USDC delivered to buyers on completed
// buy orders (orderType 0). On a buy the protocol releases USDC from escrow to the
// buyer in the same transaction, so the value is verifiable 1:1 on chain.
//
// Sell (off-ramp) and pay orders are excluded. Their fiat legs settle off chain
// (the OrderCompleted event moves no USDC), and an on-chain trace of the contract
// confirms the USDC they involve is escrow plumbing: over a 7-day sample 100% of
// USDC inflow is deposits (no order event), and of the USDC outflow buys are ~85%
// while the rest is refunds back to depositors (~10%) plus a ~4% fee/referral tail.
// Counting sells/deposits as volume would double count the same coins that already
// leave as buys. This single-sided, on-chain-settled convention matches the merged
// zkp2p adapter (dexs/zkp2p.ts), the sibling P2P ramp.

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  for (const { orderType, amount } of await getP2pmeOrders(options))
    if (orderType === P2PME_BUY) dailyVolume.addUSDValue(amount);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.POLYGON]: { start: "2023-07-01" },
    [CHAIN.BASE]: { start: "2024-09-01" },
  },
  methodology: {
    Volume:
      "On-ramp volume: the USDC delivered to buyers on completed p2p.me buy orders (orderType 0), summed from the OrderCompleted events. On a buy the protocol releases USDC from escrow to the buyer in the same transaction, so the value is verifiable 1:1 on chain. Off-ramp (sell) and payment orders are excluded because their fiat legs settle off chain and the on-chain USDC they involve is escrow funding already captured on the buy side, so counting them would double count. Single-sided on-chain-settled convention, matching the merged zkp2p adapter. Covers Polygon (BrokerFactory, retired 2024) and Base (OrderProcessor then OrderFlowFacet).",
  },
};

export default adapter;
