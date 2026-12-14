import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Contracts: https://rats.finance/en/docs#safety
const RETIRED_ROUTER = "0x7efDEFDBB853cC59D77efa605f7AE004C32718F4"; // retired 2026-12-12
const RETIRED_BRIDGE_RECEIVER = "0x1AD7D22D4a087a5Ecb0C122E2e5C249389448BE0"; // retired 2026-12-12
const ROUTER = "0x5aFF6048F8ab4b8418456664d1c89df785C2A247";

const SWAPPED =
  "event Swapped(address indexed trader, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 feeBnb, uint256 volumeBnb)";
const BOUGHT_ON_ARRIVAL =
  "event BoughtOnArrival(address indexed user, address indexed tokenOut, uint256 amountIn, uint256 feeBnb, uint256 swapAmountIn, uint256 amountOut, uint256 leftoverBnb)";
const FEE_SPLIT =
  "event FeeSplit(address indexed trader, address level1, uint256 level1Amount, address level2, uint256 level2Amount, uint256 treasury)";

const TREASURY_LABEL = "Trading Fees To Treasury";
const INVITERS_LABEL = "Trading Fees To Inviters";

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const swaps = await options.getLogs({ targets: [RETIRED_ROUTER, ROUTER], eventAbi: SWAPPED });
  swaps.forEach((swap) => {
    dailyVolume.addGasToken(swap.volumeBnb);
    dailyFees.addGasToken(swap.feeBnb, METRIC.TRADING_FEES);
  });

  const arrivals = await options.getLogs({ targets: [RETIRED_BRIDGE_RECEIVER, ROUTER], eventAbi: BOUGHT_ON_ARRIVAL });
  arrivals.forEach((arrival) => dailyVolume.addGasToken(arrival.swapAmountIn));

  // The routers emit FeeSplit for swaps only; cross-chain arrival fees are in fees/rats-finance-bridge.ts
  const splits = await options.getLogs({ targets: [RETIRED_ROUTER, ROUTER], eventAbi: FEE_SPLIT });
  splits.forEach((split) => {
    dailySupplySideRevenue.addGasToken(split.level1Amount + split.level2Amount, INVITERS_LABEL);
    dailyRevenue.addGasToken(split.treasury, TREASURY_LABEL);
  });

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.BSC],
  start: "2026-12-09",
  fetch,
  doublecounted: true, // trades settle on the OKX and Relay routes and on the DEX pools behind them
  methodology: {
    Volume: "BNB value of every swap through the RATS routers, plus the BNB swapped into a token when a cross-chain buy arrives on BNB Chain.",
    Fees: "The RATS fee (0.8%) users pay in BNB on every swap. Underlying DEX, OKX and Relay fees are not included, and fees on cross-chain arrivals are tracked under RATS Finance Bridge.",
    UserFees: "The RATS fee (0.8%) users pay in BNB on every swap.",
    Revenue: "The treasury's share of the RATS swap fee, after inviter rewards.",
    ProtocolRevenue: "The treasury's share of the RATS swap fee, after inviter rewards.",
    SupplySideRevenue: "The share of the RATS swap fee paid to Level 1 and Level 2 inviters, including the part Level 1 inviters give back to the traders they invited.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "The RATS fee users pay in BNB on swaps.",
    },
    Revenue: {
      [TREASURY_LABEL]: "The treasury's share of the RATS swap fee.",
    },
    ProtocolRevenue: {
      [TREASURY_LABEL]: "The treasury's share of the RATS swap fee.",
    },
    SupplySideRevenue: {
      [INVITERS_LABEL]: "Level 1 and Level 2 inviter rewards, including the Level 1 give back to invited traders.",
    },
  },
};

export default adapter;
