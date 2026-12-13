import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Canonical Ethereum EUL used for pricing across all chains
const EUL_PRICE_TOKEN = "ethereum:0xd9fcd98c322942075a5c3860693e9f4f03aae07b";

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
// Claim event emitted by Euler's rEUL Merkle distributor contracts
const MERKLE_CLAIM_TOPIC = "0x5981e4d35a45c9e8c96ae51ca0f24127eaad820537621c89bbe1ba8b1712b61b";

const LABEL_REUL = "rEUL Incentives";

const chainConfig: Record<string, { merkle: string; eul: string; start: string }> = {
  [CHAIN.ETHEREUM]: {
    merkle: "0xf3e621395fc714b90da337aa9108771597b4e696",
    eul: "0xd9fcd98c322942075a5c3860693e9f4f03aae07b",
    start: "2025-06-10",
  },
  [CHAIN.OPTIMISM]: {
    merkle: "0x5ee4d837ab84285924ae746eb5622bb6774692be",
    eul: "0xa8a7c3468faa6750f1dc5fdafdce03cdea029304",
    start: "2025-06-10",
  },
  [CHAIN.BSC]: {
    merkle: "0x5e13d41913adf18bb2acae34228e8d21f3c2f2eb",
    eul: "0x2117e8b79e8e176a670c9fcf945d4348556bffad",
    start: "2025-06-10",
  },
  [CHAIN.XDAI]: {
    merkle: "0x33f3d7916615ebdeee66943ed1024d2444efd9fb",
    eul: "0x6ca7d728949528b52f9a0aebca6d68d9874a8728",
    start: "2025-06-10",
  },
  [CHAIN.UNICHAIN]: {
    merkle: "0x1b0e3da51b2517e09ae74cd31b708e46b9158e8b",
    eul: "0xe9c43e09c5fa733bcc2aeaa96063a4a60147aa09",
    start: "2025-06-10",
  },
  [CHAIN.POLYGON]: {
    merkle: "0xbfb6318123da1682b8bd963846c1e9608f5f3cda",
    eul: "0x1323a02946877e0f0c1ca99468f4429cc0f0954c",
    start: "2025-06-10",
  },
  [CHAIN.SONIC]: {
    merkle: "0x09e6cab47b7199b9d3839a2c40654f246d518a80",
    eul: "0x8e15c8d399e86d4fd7b427d42f06c60cdd9397e7",
    start: "2025-06-10",
  },
  [CHAIN.HYPERLIQUID]: {
    merkle: "0xbcebc1cebdb9704ff4332634d5662e342685af9f",
    eul: "0x24d6f84dc525ed073e2f9969d45a192c064397b8",
    start: "2025-06-10",
  },
  [CHAIN.BASE]: {
    merkle: "0xe08e1f00d388e201e48842e53fa96195568e6813",
    eul: "0xa153ad732f831a79b5575fa02e793ec4e99181b0",
    start: "2025-06-10",
  },
  [CHAIN.ARBITRUM]: {
    merkle: "0xfa31599a4928c2d57c0dd77dfca5da1e94e6d2d2",
    eul: "0x462cd9e0247b2e63831c3189ae738e5e9a5a4b64",
    start: "2025-06-10",
  },
  [CHAIN.AVAX]: {
    merkle: "0x2e3b32730b4f6b6502bdaa9122df3b026ede5391",
    eul: "0x9ceed3a7f753608372eeab300486cc7c2f38ac68",
    start: "2025-06-10",
  },
  [CHAIN.BERACHAIN]: {
    merkle: "0x56c44d2f484a61ce92fa0bcc849feb37abfeb59c",
    eul: "0xeb9b5f4eb023ae754ff59a04c9c038d58606dac6",
    start: "2025-06-10",
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();
  const { merkle, eul } = chainConfig[options.chain];

  const claimLogs = await options.getLogs({
    target: merkle,
    topics: [MERKLE_CLAIM_TOPIC],
    onlyArgs: false,
  });
  if (!claimLogs.length) return { dailyTokenIncentives };

  const claimTxs = new Set(claimLogs.map((l: any) => String(l.transactionHash).toLowerCase()));

  const transferLogs = await options.getLogs({
    target: eul,
    eventAbi: TRANSFER_ABI,
    topics: [TRANSFER_TOPIC, ethers.zeroPadValue(merkle, 32)],
    onlyArgs: false,
  });

  for (const log of transferLogs) {
    if (!claimTxs.has(String(log.transactionHash).toLowerCase())) continue;
    const value = BigInt(log.args.value);
    if (value > 0n) {
      dailyTokenIncentives.add(EUL_PRICE_TOKEN, value, LABEL_REUL, { skipChain: true });
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    TokenIncentives:
      "Tracks ongoing rEUL-to-EUL Merkle reward claims across 12 EVM chains via EUL transfers from Euler's Merkle distributor contracts.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_REUL]:
        "EUL transferred out of Euler's Merkle distributor contracts in transactions that emit a Merkle claim event.",
    },
  },
};

export default adapter;
