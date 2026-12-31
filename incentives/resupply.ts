import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const RSUP_TOKEN = "0x419905009e4656fdc02418c7df35b1e61ed5f726";
const EMISSIONS_CONTROLLER = "0x33333333df05b0d52edd13d230461e5a0f5a4706";

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
const ZERO_TOPIC = ethers.ZeroHash;
// Emissions distribution event emitted by Resupply's EmissionsController
const CONTROLLER_EVENT_TOPIC =
  "0x5069441a73f9209e81fd679d5019c55dbf71f8fd068b7fb4992f957a67ec4d56";

const LABEL_EMISSIONS = "Emissions";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const controllerLogs = await options.getLogs({
    target: EMISSIONS_CONTROLLER,
    topics: [CONTROLLER_EVENT_TOPIC],
    onlyArgs: false,
  });
  if (!controllerLogs.length) return { dailyTokenIncentives };

  const controllerTxs = new Set(
    controllerLogs.map((l: any) => String(l.transactionHash).toLowerCase()),
  );

  const mintLogs = await options.getLogs({
    target: RSUP_TOKEN,
    eventAbi: TRANSFER_ABI,
    topics: [TRANSFER_TOPIC, ZERO_TOPIC],
    onlyArgs: false,
  });

  for (const log of mintLogs) {
    if (!controllerTxs.has(String(log.transactionHash).toLowerCase())) continue;
    const value = BigInt(log.args.value);
    if (value > 0n) {
      dailyTokenIncentives.add(RSUP_TOKEN, value, LABEL_EMISSIONS);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2025-03-13",
  methodology: {
    TokenIncentives:
      "Tracks RSUP token emissions minted on Ethereum in transactions triggered by Resupply's EmissionsController.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_EMISSIONS]:
        "RSUP minted (Transfer from the zero address) in the same transaction as an EmissionsController distribution event.",
    },
  },
};

export default adapter;
