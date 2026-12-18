import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://bscscan.com/address/0x9d0974d294155947af8e4707b79e9107982d1c48#code
const target = "0x9d0974d294155947af8e4707b79e9107982d1c48";
const eventAbi = "event TaskSubmitted(bytes32 indexed orderRef, address indexed payer, bytes32 indexed attemptRef, bytes32 quoteDigest, bytes32 intentCommitment, bytes32 termsHash, uint256 feeWei, uint64 completeBy)";
const launch = Date.parse("2026-12-17T08:00:00Z") / 1000;
const firstBlock = 139837482; // First BSC block at the launch timestamp.

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  if (options.endTimestamp > launch) {
    const fromBlock = options.startTimestamp <= launch ? firstBlock : await options.getFromBlock();
    if (!Number.isSafeInteger(fromBlock) || fromBlock < firstBlock) throw new Error("Invalid BSC window start");
    // TaskEntryV3 sets treasury once at deployment as an immutable address.
    const treasury = await options.toApi.call({ target, abi: "address:treasury" });
    if (typeof treasury !== "string" || !/^0x[0-9a-f]{40}$/i.test(treasury) || /^0x0{40}$/i.test(treasury))
      throw new Error("Invalid DI Engine treasury");
    const recipient = treasury.toLowerCase();
    const logs = await options.getLogs({ target, eventAbi, fromBlock });
    let total = 0n;
    for (const log of logs) {
      const fee = BigInt(log.feeWei);
      if (log.payer.toLowerCase() === recipient || fee === 0n) continue;
      total += fee;
    }
    if (total > 0n) dailyFees.addGasToken(total, label);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
    dailySupplySideRevenue: 0,
    dailyHoldersRevenue: 0,
  };
};

const label = "Task submission fees";
const breakdown = { [label]: "Native BNB paid for DI Engine V3 task submissions, excluding treasury self-payments." };

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BSC],
  start: "2026-12-17",
  methodology: {
    Fees: "BNB paid to submit tasks to DI Engine V3, excluding treasury self-payments, gas and report anchoring.",
    UserFees: "BNB fees paid by DI Engine V3 users other than the protocol treasury.",
    Revenue: "DI Engine retains all external task submission fees without a supply-side split.",
    ProtocolRevenue: "The protocol treasury receives all BNB paid by external users for DI Engine V3 tasks.",
  },
  breakdownMethodology: {
    Fees: breakdown,
    UserFees: breakdown,
    Revenue: breakdown,
    ProtocolRevenue: breakdown,
  },
};

export default adapter;
