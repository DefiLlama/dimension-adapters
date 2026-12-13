import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// RATS Finance (https://rats.finance) routes BNB Chain swaps through OKX and Relay and charges one fee in BNB.
// Contract list: https://rats.finance/en/docs#safety
// Retired router, replaced on 2026-12-12: https://bscscan.com/address/0x7efDEFDBB853cC59D77efa605f7AE004C32718F4
const RETIRED_ROUTER = "0x7efDEFDBB853cC59D77efa605f7AE004C32718F4";
// Retired cross-chain receiver, merged into the current router on 2026-12-12: https://bscscan.com/address/0x1AD7D22D4a087a5Ecb0C122E2e5C249389448BE0
const RETIRED_BRIDGE_RECEIVER = "0x1AD7D22D4a087a5Ecb0C122E2e5C249389448BE0";
// Current router (swaps and cross-chain arrivals): https://bscscan.com/address/0x5aFF6048F8ab4b8418456664d1c89df785C2A247
const ROUTER = "0x5aFF6048F8ab4b8418456664d1c89df785C2A247";
// Referral contract that splits every fee: https://bscscan.com/address/0x625e3a7dAf4A5f6cc63D2b37A603265DBfCB64EC
const REFERRAL = "0x625e3a7dAf4A5f6cc63D2b37A603265DBfCB64EC";

const SWAPPED =
  "event Swapped(address indexed trader, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 feeBnb, uint256 volumeBnb)";
const BRIDGED_IN = "event BridgedIn(address indexed user, uint256 amountIn, uint256 feeBnb, uint256 amountOut)";
const BOUGHT_ON_ARRIVAL =
  "event BoughtOnArrival(address indexed user, address indexed tokenOut, uint256 amountIn, uint256 feeBnb, uint256 swapAmountIn, uint256 amountOut, uint256 leftoverBnb)";
const FEE_SPLIT =
  "event FeeSplit(address indexed trader, address level1, uint256 level1Amount, address level2, uint256 level2Amount, uint256 treasury)";
const FEE_SETTLED =
  "event FeeSettled(address indexed trader, address indexed level1, uint256 level1Amount, uint256 giveBackAmount, address level2, uint256 level2Amount, uint256 treasuryAmount)";

// DefiLlama's log indexer is missing some of the retired router's Swapped logs while it has the FeeSplit logs from the
// same transactions (e.g. 0x5a8f835ab8a938b11170e782c1f58b07cbb9b12f2e341f5bb10957b809db08dd), which makes the
// supply-side share negative. Reading the logs from RPC keeps every event of a transaction together.
const LOG_SOURCE = { skipIndexer: true };

const TREASURY_LABEL = "Treasury Share";
const INVITER_REWARDS_LABEL = "Inviter Rewards";

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const swaps = await options.getLogs({ targets: [RETIRED_ROUTER, ROUTER], eventAbi: SWAPPED, ...LOG_SOURCE });
  for (const swap of swaps) {
    dailyVolume.addGasToken(swap.volumeBnb);
    dailyFees.addGasToken(swap.feeBnb, METRIC.TRADING_FEES);
  }

  const bridgeTargets = [RETIRED_BRIDGE_RECEIVER, ROUTER];
  const bridged = await options.getLogs({ targets: bridgeTargets, eventAbi: BRIDGED_IN, onlyArgs: false, ...LOG_SOURCE });
  for (const arrival of bridged) dailyFees.addGasToken(arrival.args.feeBnb, METRIC.TRADING_FEES);

  const bought = await options.getLogs({ targets: bridgeTargets, eventAbi: BOUGHT_ON_ARRIVAL, onlyArgs: false, ...LOG_SOURCE });
  for (const arrival of bought) {
    dailyVolume.addGasToken(arrival.args.swapAmountIn);
    dailyFees.addGasToken(arrival.args.feeBnb, METRIC.TRADING_FEES);
  }

  // Swaps on both routers and arrivals on the retired receiver emit FeeSplit. Its treasury field is what is left of
  // the fee after the Level 1 (including Give Back) and Level 2 inviter shares.
  const splits = await options.getLogs({ targets: [RETIRED_ROUTER, ROUTER, RETIRED_BRIDGE_RECEIVER], eventAbi: FEE_SPLIT, ...LOG_SOURCE });
  for (const split of splits) dailyRevenue.addGasToken(split.treasury, TREASURY_LABEL);

  // Arrivals on the current router settle the fee in the referral contract without a FeeSplit. The referral call
  // happens inside the arrival transaction, so its FeeSettled shares the arrival's transaction hash.
  const bridgeArrivalTxs = new Set<string>();
  for (const arrival of [...bridged, ...bought]) {
    if (arrival.address.toLowerCase() === ROUTER.toLowerCase()) bridgeArrivalTxs.add(arrival.transactionHash.toLowerCase());
  }
  if (bridgeArrivalTxs.size > 0) {
    const settlements = await options.getLogs({ target: REFERRAL, eventAbi: FEE_SETTLED, onlyArgs: false, ...LOG_SOURCE });
    for (const settlement of settlements) {
      if (bridgeArrivalTxs.has(settlement.transactionHash.toLowerCase())) {
        dailyRevenue.addGasToken(settlement.args.treasuryAmount, TREASURY_LABEL);
      }
    }
  }

  const dailySupplySideRevenue = dailyFees.clone(1, INVITER_REWARDS_LABEL);
  dailySupplySideRevenue.subtract(dailyRevenue, INVITER_REWARDS_LABEL);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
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
    Fees: "The RATS fee (0.8%) charged in BNB on every swap and cross-chain buy. Underlying DEX, OKX and Relay fees are not included.",
    UserFees: "Users pay the full RATS fee.",
    Revenue: "The treasury's share of each fee, after inviter rewards.",
    ProtocolRevenue: "The treasury's share of each fee, after inviter rewards.",
    SupplySideRevenue: "Rewards paid to inviters: the Level 1 share (including the part Level 1 inviters give back to the traders they invited) and the Level 2 share.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "RATS fee in BNB from Swapped, BridgedIn and BoughtOnArrival events.",
    },
    Revenue: {
      [TREASURY_LABEL]: "Treasury amount from FeeSplit events, and from the referral contract's FeeSettled events for cross-chain arrivals on the current router.",
    },
    ProtocolRevenue: {
      [TREASURY_LABEL]: "Treasury amount from FeeSplit events, and from the referral contract's FeeSettled events for cross-chain arrivals on the current router.",
    },
    SupplySideRevenue: {
      [INVITER_REWARDS_LABEL]: "Fee minus the treasury share: Level 1 rewards (including Give Back) and Level 2 rewards.",
    },
  },
};

export default adapter;
