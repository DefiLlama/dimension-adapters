import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const LIMIT_ORDER_MANAGER = "0xBD001eA4c71435b357AC67B52D4ffc6A05b2D529";

// event OrderExecuted(uint256 orderId, address owner, uint256 amountOut, uint256 feeCollected)
const OrderExecuted =
  "event OrderExecuted(uint256 orderId, address owner, uint256 amountOut, uint256 feeCollected)";

// tokenOut is not part of OrderExecuted, so read the order for each execution.
const OrderInfo =
  "function orders(uint256 orderId) view returns (address owner, address tokenIn, address tokenOut, uint256 amountIn, int24 tickLower, int24 tickUpper, uint256 tokenId, bool executed, uint256 createdAt)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();

  const logs: any[] = await options.getLogs({
    target: LIMIT_ORDER_MANAGER,
    eventAbi: OrderExecuted,
  });

  if (logs.length === 0) {
    return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue };
  }

  const orders: any[] = await options.api.multiCall({
    abi: OrderInfo,
    target: LIMIT_ORDER_MANAGER,
    calls: logs.map((log) => log.orderId),
    permitFailure: true,
  });

  logs.forEach((log, index) => {
    const order = orders[index];
    if (!order || !order.tokenOut) return;

    const amountOut = BigInt(log.amountOut);
    const feeCollected = BigInt(log.feeCollected);
    if (amountOut <= 0n) return;

    dailyVolume.add(order.tokenOut, amountOut);
    if (feeCollected > 0n) {
      dailyFees.add(order.tokenOut, feeCollected, METRIC.TRADING_FEES);
      dailyRevenue.add(
        order.tokenOut,
        feeCollected,
        "Trading Fees To Treasury",
      );
      dailyProtocolRevenue.add(
        order.tokenOut,
        feeCollected,
        "Trading Fees To Treasury",
      );
    }
  });

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
  };
};

const methodology = {
  Volume:
    "Volume of limit orders executed through Blueberry Matrix on Algebra V4.",
  Fees: "0.1% fee charged on each executed limit order.",
  Revenue: "100% of trading fees retained by protocol treasury.",
  ProtocolRevenue: "100% of trading fees allocated to protocol treasury.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "0.1% fee on each limit order execution.",
  },
  Revenue: {
    "Trading Fees To Treasury": "100% of trading fees kept by protocol.",
  },
  ProtocolRevenue: {
    "Trading Fees To Treasury": "100% of trading fees allocated to treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // limit orders are filled by swaps in Voltage V4 pools, already counted in voltage-v4
  doublecounted: true,
  fetch,
  chains: [CHAIN.FUSE],
  start: "2026-11-24",
  methodology,
  breakdownMethodology,
};

export default adapter;
