import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const XAI = "0x4cb9a7ae498cedcbb5eae9f25736ae7d428c9d66";
const ESXAI = "0x4c749d097832de2fecc989ce18fdc5f1bd76700c";
const GAS_SUBSIDY_NODE = "0x94f4abc83eae00b693286b6edca09e1d76183c97";

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
const ZERO_TOPIC = ethers.ZeroHash;
// RedemptionCompleted(address,uint256) emitted by esXAI when node operators redeem esXAI for XAI
const REDEMPTION_COMPLETED_TOPIC =
  "0x7845dd5b7d075bcbcd271a1ce948b21c833ffa06e4034b3119276a79ff9a0289";

const LABEL_REDEMPTIONS = "esXAI Redemptions";
const LABEL_GAS_SUBSIDY = "Gas Subsidy Node";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const [mintLogs, redemptionLogs] = await Promise.all([
    options.getLogs({
      target: XAI,
      eventAbi: TRANSFER_ABI,
      topics: [TRANSFER_TOPIC, ZERO_TOPIC],
      onlyArgs: false,
    }),
    options.getLogs({
      target: ESXAI,
      topics: [REDEMPTION_COMPLETED_TOPIC],
      onlyArgs: false,
    }),
  ]);

  const redemptionTxs = new Set(
    redemptionLogs.map((l: any) => String(l.transactionHash).toLowerCase()),
  );

  for (const log of mintLogs) {
    const value = BigInt(log.args.value);
    if (value === 0n) continue;

    if (String(log.args.to).toLowerCase() === GAS_SUBSIDY_NODE) {
      dailyTokenIncentives.add(XAI, value, LABEL_GAS_SUBSIDY);
    }
    if (redemptionTxs.has(String(log.transactionHash).toLowerCase())) {
      dailyTokenIncentives.add(XAI, value, LABEL_REDEMPTIONS);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2024-01-09",
  methodology: {
    TokenIncentives:
      "Tracks XAI Sentry node emissions on Arbitrum: XAI minted upon esXAI redemptions (85% of node emissions) and XAI minted directly to the gas subsidy node (15%).",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_REDEMPTIONS]:
        "XAI minted in the same transaction as a RedemptionCompleted event on the esXAI contract.",
      [LABEL_GAS_SUBSIDY]:
        "XAI minted directly to the gas subsidy node address on Arbitrum.",
    },
  },
};

export default adapter;
