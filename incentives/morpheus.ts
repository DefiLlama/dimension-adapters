import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const MOR_ARBITRUM = "0x092baadb7def4c3981454dd9c0a0d7ff07bcfc86";
// 4% Protection Fund wallet (non-incentive reserve)
const PROTECTION_FUND = "0xb19b3b7b23fa14f6a5fcfd1b9a03a4105e242169";

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
const ZERO_TOPIC = ethers.ZeroHash;

// LayerZero OFT bridge-in event emitted on MOR in the same tx as cross-chain bridge mints
const OFT_RECEIVED_ABI =
  "event OFTReceived(bytes32 indexed guid, uint32 srcEid, address indexed toAddress, uint256 amountReceivedLD)";

const LABEL_EMISSIONS = "MOR Emissions";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const [mintLogs, oftReceivedLogs] = await Promise.all([
    options.getLogs({
      target: MOR_ARBITRUM,
      eventAbi: TRANSFER_ABI,
      topics: [TRANSFER_TOPIC, ZERO_TOPIC],
      onlyArgs: false,
    }),
    options.getLogs({
      target: MOR_ARBITRUM,
      eventAbi: OFT_RECEIVED_ABI,
      onlyArgs: false,
    }),
  ]);

  const bridgeTxHashes = new Set<string>(
    oftReceivedLogs.map((log: any) => String(log.transactionHash).toLowerCase()),
  );

  for (const log of mintLogs) {
    const txHash = String(log.transactionHash).toLowerCase();
    if (bridgeTxHashes.has(txHash)) continue;
    if (String(log.args.to).toLowerCase() === PROTECTION_FUND) continue;

    const value = BigInt(log.args.value);
    if (value > 0n) {
      dailyTokenIncentives.add(MOR_ARBITRUM, value, LABEL_EMISSIONS);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2024-05-06",
  methodology: {
    TokenIncentives:
      "Tracks newly minted MOR token emissions on Arbitrum (Transfer from 0x0), excluding LayerZero OFT bridge-in mints and the 4% Protection Fund.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_EMISSIONS]:
        "MOR tokens minted from the zero address on Arbitrum, excluding cross-chain LayerZero OFTReceived bridge mints and Protection Fund mints.",
    },
  },
};

export default adapter;
