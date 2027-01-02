import { id as topicHash, zeroPadValue } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://etherscan.io/address/0x6eaFEe1056998319aD8453Dad199B109e616FE2F
const DCA_ONCHAIN = "0x6eaFEe1056998319aD8453Dad199B109e616FE2F";
// The keeper the DCA Onchain team runs, listed as "Keeper account" in https://dcaonchain.com/docs/deployment.html
const KEEPER = "0x9722413c25B374bDcBf2dF136a2791E9d53c27bb";

const EXECUTED = "event Executed(uint256 indexed id, address indexed executor, uint256 amountIn, uint256 amountOut)";
const FEE_ACCRUED = "event FeeAccrued(uint256 indexed id, address indexed token, uint256 amount)";
const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";

const BUY_FEES = "Recurring Buy Fees";
const BUY_FEES_TO_TREASURY = "Recurring Buy Fees To Treasury";
const KEEPER_MARGIN = "Keeper Margin";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const buys = await options.getLogs({ target: DCA_ONCHAIN, eventAbi: EXECUTED, onlyArgs: false });
  const fees = await options.getLogs({ target: DCA_ONCHAIN, eventAbi: FEE_ACCRUED, onlyArgs: false });

  // Executed does not carry the sell token, and a cancelled strategy is deleted from storage. FeeAccrued is
  // emitted in the same transaction as every buy, for the same strategy, and names the token.
  const buyFees = new Map<string, { token: string; amount: bigint }>();
  const buyKey = (log: any) => `${log.transactionHash}-${log.args.id}`.toLowerCase();
  for (const log of fees) {
    const { token, amount } = log.args;
    buyFees.set(buyKey(log), { token, amount: BigInt(amount) });
    dailyFees.add(token, amount, BUY_FEES);
    dailyRevenue.add(token, amount, BUY_FEES_TO_TREASURY);
  }

  // Sell token the keeper has left after its swaps, summed per transaction and token so batched buys work too.
  const margins = new Map<string, { token: string; amount: bigint }>();
  const marginKey = (log: any, token: string) => `${log.transactionHash}-${token}`.toLowerCase();
  for (const log of buys) {
    const fee = buyFees.get(buyKey(log));
    // The fee rounds to zero, and no FeeAccrued is emitted, only below 667 base units ($0.0007 of USDC).
    if (!fee) continue;
    const { executor, amountIn } = log.args;
    dailyVolume.add(fee.token, amountIn);
    if (executor.toLowerCase() !== KEEPER.toLowerCase()) continue;
    const key = marginKey(log, fee.token);
    const received = (margins.get(key)?.amount ?? 0n) + BigInt(amountIn) - fee.amount;
    margins.set(key, { token: fee.token, amount: received });
  }

  for (const token of new Set([...margins.values()].map((margin) => margin.token))) {
    const sent = await options.getLogs({
      target: token,
      eventAbi: TRANSFER,
      topics: [topicHash("Transfer(address,address,uint256)"), zeroPadValue(KEEPER, 32)],
      onlyArgs: false,
    });
    for (const log of sent) {
      const margin = margins.get(marginKey(log, token));
      if (margin) margin.amount -= BigInt(log.args.value);
    }
  }

  for (const { token, amount } of margins.values()) {
    dailyFees.add(token, amount, KEEPER_MARGIN);
    dailyRevenue.add(token, amount, KEEPER_MARGIN);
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
const MARGIN_SOURCE = "Part of the user's payment that the team-run keeper keeps after making the swap, before gas costs. Margins of other keepers are not included.";

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.ETHEREUM]: { start: "2026-12-08" },
    [CHAIN.BASE]: { start: "2026-12-28" },
    [CHAIN.ARBITRUM]: { start: "2026-12-31" },
  },
  methodology: {
    Volume: "Sell-token amount of every executed recurring buy, protocol fee included.",
    Fees: `${FEE_SOURCE} Plus the keeper margin: ${MARGIN_SOURCE}`,
    UserFees: `${FEE_SOURCE} Plus the keeper margin: ${MARGIN_SOURCE}`,
    Revenue: `${FEE_DESTINATION} Plus the keeper margin: ${MARGIN_SOURCE}`,
    ProtocolRevenue: `${FEE_DESTINATION} Plus the keeper margin: ${MARGIN_SOURCE}`,
  },
  breakdownMethodology: {
    Fees: { [BUY_FEES]: FEE_SOURCE, [KEEPER_MARGIN]: MARGIN_SOURCE },
    UserFees: { [BUY_FEES]: FEE_SOURCE, [KEEPER_MARGIN]: MARGIN_SOURCE },
    Revenue: { [BUY_FEES_TO_TREASURY]: FEE_DESTINATION, [KEEPER_MARGIN]: MARGIN_SOURCE },
    ProtocolRevenue: { [BUY_FEES_TO_TREASURY]: FEE_DESTINATION, [KEEPER_MARGIN]: MARGIN_SOURCE },
  },
};

export default adapter;
