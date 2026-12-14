import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Contracts: https://rats.finance/en/docs#safety
const RETIRED_BRIDGE_RECEIVER = "0x1AD7D22D4a087a5Ecb0C122E2e5C249389448BE0"; // retired 2026-12-12
const ROUTER = "0x5aFF6048F8ab4b8418456664d1c89df785C2A247"; // swaps and, since 2026-12-12, cross-chain arrivals
const REFERRAL = "0x625e3a7dAf4A5f6cc63D2b37A603265DBfCB64EC"; // splits the current router's fees

const BRIDGED_IN = "event BridgedIn(address indexed user, uint256 amountIn, uint256 feeBnb, uint256 amountOut)";
const BOUGHT_ON_ARRIVAL =
  "event BoughtOnArrival(address indexed user, address indexed tokenOut, uint256 amountIn, uint256 feeBnb, uint256 swapAmountIn, uint256 amountOut, uint256 leftoverBnb)";
const FEE_SPLIT =
  "event FeeSplit(address indexed trader, address level1, uint256 level1Amount, address level2, uint256 level2Amount, uint256 treasury)";
const FEE_SETTLED =
  "event FeeSettled(address indexed trader, address indexed level1, uint256 level1Amount, uint256 giveBackAmount, address level2, uint256 level2Amount, uint256 treasuryAmount)";

const FEES_LABEL = "Bridge Fees";
const TREASURY_LABEL = "Bridge Fees To Treasury";
const INVITERS_LABEL = "Bridge Fees To Inviters";

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const addFee = (inviters: bigint, treasury: bigint) => {
    dailyFees.addGasToken(inviters + treasury, FEES_LABEL);
    dailySupplySideRevenue.addGasToken(inviters, INVITERS_LABEL);
    dailyRevenue.addGasToken(treasury, TREASURY_LABEL);
  };

  const splits = await options.getLogs({ target: RETIRED_BRIDGE_RECEIVER, eventAbi: FEE_SPLIT });
  splits.forEach((split) => addFee(split.level1Amount + split.level2Amount, split.treasury));

  // The referral contract settles the current router's swap and arrival fees alike, so keep the arrival transactions
  const bridged = await options.getLogs({ target: ROUTER, eventAbi: BRIDGED_IN, onlyArgs: false });
  const bought = await options.getLogs({ target: ROUTER, eventAbi: BOUGHT_ON_ARRIVAL, onlyArgs: false });
  const arrivalTxs = new Set([...bridged, ...bought].map((arrival) => arrival.transactionHash));

  const settlements = await options.getLogs({ target: REFERRAL, eventAbi: FEE_SETTLED, onlyArgs: false });
  settlements
    .filter((settlement) => arrivalTxs.has(settlement.transactionHash))
    .forEach(({ args }) => addFee(args.level1Amount + args.giveBackAmount + args.level2Amount, args.treasuryAmount));

  return {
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
  methodology: {
    Fees: "The RATS fee users pay in BNB when a cross-chain transfer or cross-chain buy arrives on BNB Chain. Relay's bridge fees are not included.",
    UserFees: "The RATS fee users pay in BNB on cross-chain transfers and buys into BNB Chain.",
    Revenue: "The treasury's share of the RATS fee on cross-chain arrivals, after inviter rewards.",
    ProtocolRevenue: "The treasury's share of the RATS fee on cross-chain arrivals, after inviter rewards.",
    SupplySideRevenue: "The share of the RATS fee on cross-chain arrivals paid to Level 1 and Level 2 inviters, including the part Level 1 inviters give back to the traders they invited.",
  },
  breakdownMethodology: {
    Fees: {
      [FEES_LABEL]: "The RATS fee users pay in BNB on cross-chain arrivals.",
    },
    Revenue: {
      [TREASURY_LABEL]: "The treasury's share of the RATS fee on cross-chain arrivals.",
    },
    ProtocolRevenue: {
      [TREASURY_LABEL]: "The treasury's share of the RATS fee on cross-chain arrivals.",
    },
    SupplySideRevenue: {
      [INVITERS_LABEL]: "Level 1 and Level 2 inviter rewards on cross-chain arrivals, including the Level 1 give back to invited traders.",
    },
  },
};

export default adapter;
