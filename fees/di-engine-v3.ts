import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://bscscan.com/address/0x9d0974d294155947af8e4707b79e9107982d1c48#code
const target = "0x9d0974d294155947af8e4707b79e9107982d1c48";
const eventAbi = "event TaskSubmitted(bytes32 indexed orderRef, address indexed payer, bytes32 indexed attemptRef, bytes32 quoteDigest, bytes32 intentCommitment, bytes32 termsHash, uint256 feeWei, uint64 completeBy)";
const label = "Task Submission Fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const treasury = (await options.toApi.call({ target, abi: "address:treasury" })).toLowerCase();
  const logs = await options.getLogs({ target, eventAbi });
  for (const log of logs) {
    if (log.payer.toLowerCase() !== treasury) dailyFees.addGasToken(log.feeWei, label);
  }
  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const breakdown = { [label]: "BNB paid by users to submit DI Engine V3 tasks, all forwarded to the protocol treasury." };

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BSC],
  start: "2026-12-17",
  methodology: {
    Fees: "BNB paid by users to submit DI Engine V3 tasks, excluding the protocol treasury's own submissions and gas.",
    UserFees: "BNB paid by users to submit DI Engine V3 tasks.",
    Revenue: "All BNB task submission fees, kept by DI with no supply-side split.",
    ProtocolRevenue: "All BNB task submission fees, forwarded by the contract to the DI treasury.",
  },
  breakdownMethodology: {
    Fees: breakdown,
    UserFees: breakdown,
    Revenue: breakdown,
    ProtocolRevenue: breakdown,
  },
};

export default adapter;
