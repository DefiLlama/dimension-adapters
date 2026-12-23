import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://etherscan.io/address/0x6eaFEe1056998319aD8453Dad199B109e616FE2F
const DCA_ONCHAIN = "0x6eaFEe1056998319aD8453Dad199B109e616FE2F";

const EXECUTED = "event Executed(uint256 indexed id, address indexed executor, uint256 amountIn, uint256 amountOut)";
const FEE_ACCRUED = "event FeeAccrued(uint256 indexed id, address indexed token, uint256 amount)";

const BUY_FEES = "Recurring Buy Fees";
const BUY_FEES_TO_TREASURY = "Recurring Buy Fees To Treasury";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const buys = await options.getLogs({ target: DCA_ONCHAIN, eventAbi: EXECUTED });
  const fees = await options.getLogs({ target: DCA_ONCHAIN, eventAbi: FEE_ACCRUED });

  // Executed does not carry the sell token, and a cancelled strategy is deleted from storage. FeeAccrued is
  // emitted in the same transaction as every buy, for the same strategy, and names the token.
  const sellTokens = new Map<string, string>();
  for (const { id, token, amount } of fees) {
    sellTokens.set(id.toString(), token);
    dailyFees.add(token, amount, BUY_FEES);
    dailyRevenue.add(token, amount, BUY_FEES_TO_TREASURY);
  }

  for (const { id, amountIn } of buys) {
    const token = sellTokens.get(id.toString());
    // The fee rounds to zero, and no FeeAccrued is emitted, only below 667 base units ($0.0007 of USDC).
    if (token) dailyVolume.add(token, amountIn);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const FEE_SOURCE = "Protocol fee on each recurring buy, set per strategy at creation (0.15% in the app).";
const FEE_DESTINATION = "All of the protocol fee, claimable only by the protocol's fee recipient.";

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-12-08",
  methodology: {
    Volume: "Sell-token amount of every executed recurring buy, protocol fee included.",
    Fees: FEE_SOURCE,
    UserFees: FEE_SOURCE,
    Revenue: FEE_DESTINATION,
    ProtocolRevenue: FEE_DESTINATION,
  },
  breakdownMethodology: {
    Fees: { [BUY_FEES]: FEE_SOURCE },
    UserFees: { [BUY_FEES]: FEE_SOURCE },
    Revenue: { [BUY_FEES_TO_TREASURY]: FEE_DESTINATION },
    ProtocolRevenue: { [BUY_FEES_TO_TREASURY]: FEE_DESTINATION },
  },
};

export default adapter;
