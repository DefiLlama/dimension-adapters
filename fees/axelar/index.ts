import ADDRESSES from '../../helpers/coreAssets.json'
import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { ethers } from "ethers";

const GAS_SERVICE = "0x2d5d7d31F671F86C782533cc367F14109a082712";

const iface = new ethers.Interface([
  "event GasPaidForContractCall(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, address gasToken, uint256 gasFeeAmount, address refundAddress)",
  "event GasPaidForContractCallWithToken(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, string symbol, uint256 amount, address gasToken, uint256 gasFeeAmount, address refundAddress)",
  "event NativeGasPaidForContractCall(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, uint256 gasFeeAmount, address refundAddress)",
  "event NativeGasPaidForContractCallWithToken(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, string symbol, uint256 amount, uint256 gasFeeAmount, address refundAddress)",
  "event GasPaidForExpressCall(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, address gasToken, uint256 gasFeeAmount, address refundAddress)",
  "event GasPaidForExpressCallWithToken(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, string symbol, uint256 amount, address gasToken, uint256 gasFeeAmount, address refundAddress)",
  "event NativeGasPaidForExpressCall(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, uint256 gasFeeAmount, address refundAddress)",
  "event NativeGasPaidForExpressCallWithToken(address indexed sourceAddress, string destinationChain, string destinationAddress, bytes32 indexed payloadHash, string symbol, uint256 amount, uint256 gasFeeAmount, address refundAddress)",
  "event GasAdded(bytes32 indexed txHash, uint256 indexed logIndex, address gasToken, uint256 gasFeeAmount, address refundAddress)",
  "event NativeGasAdded(bytes32 indexed txHash, uint256 indexed logIndex, uint256 gasFeeAmount, address refundAddress)",
  "event ExpressGasAdded(bytes32 indexed txHash, uint256 indexed logIndex, address gasToken, uint256 gasFeeAmount, address refundAddress)",
  "event NativeExpressGasAdded(bytes32 indexed txHash, uint256 indexed logIndex, uint256 gasFeeAmount, address refundAddress)",
  "event Refunded(bytes32 indexed txHash, uint256 indexed logIndex, address receiver, address token, uint256 amount)",
]);

const EVENT_TOPICS = iface.fragments.map((fragment) => (fragment as ethers.EventFragment).topicHash);

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const logs = await options.getLogs({ target: GAS_SERVICE, topics: [EVENT_TOPICS] as any, onlyArgs: false });

  for (const log of logs) {
    const event = iface.parseLog(log);
    if (!event) continue;
    if (event.name === "Refunded") dailyFees.subtractToken(event.args.token, event.args.amount, METRIC.TRANSACTION_GAS_FEES);
    else dailyFees.add(event.args.gasToken ?? ADDRESSES.null, event.args.gasFeeAmount, METRIC.TRANSACTION_GAS_FEES);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: options.createBalances(),
    dailyProtocolRevenue: options.createBalances(),
  };
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  // a refund lands up to ~1h after its payment, so an hour with a refund and few payments nets negative
  allowNegativeValue: true,
  fetch,
  adapter: {
    [CHAIN.ETHEREUM]: { start: "2022-02-01" },
    [CHAIN.ARBITRUM]: { start: "2022-04-10" },
    [CHAIN.OPTIMISM]: { start: "2022-05-20" },
    [CHAIN.POLYGON]: { start: "2022-03-15" },
    [CHAIN.AVAX]: { start: "2022-03-15" },
    [CHAIN.BSC]: { start: "2022-03-15" },
    [CHAIN.BASE]: { start: "2023-07-15" },
    [CHAIN.FANTOM]: { start: "2022-03-15" },
    [CHAIN.LINEA]: { start: "2023-07-15" },
    [CHAIN.CELO]: { start: "2022-03-15" },
    [CHAIN.MANTLE]: { start: "2023-07-15" },
    [CHAIN.BLAST]: { start: "2024-02-20" },
    [CHAIN.MODE]: { start: "2024-01-20" },
    [CHAIN.SCROLL]: { start: "2023-10-10" },
  },
  methodology: {
    Fees: "Gas users prepay to the Axelar Gas Service for cross-chain contract calls and express calls, minus the unused gas refunded to them.",
    UserFees: "Gas users prepay to the Axelar Gas Service for cross-chain contract calls and express calls, minus the unused gas refunded to them.",
    Revenue: "Axelar doesn't collect any fee.",
    ProtocolRevenue: "Axelar doesn't collect any fee.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas users prepay to the Axelar Gas Service for cross-chain contract calls and express calls, minus the unused gas refunded to them.",
    },
    UserFees: {
      [METRIC.TRANSACTION_GAS_FEES]: "Gas users prepay to the Axelar Gas Service for cross-chain contract calls and express calls, minus the unused gas refunded to them.",
    },
  },
};

export default adapter;
