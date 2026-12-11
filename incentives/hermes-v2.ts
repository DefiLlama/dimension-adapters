import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const MINTER = "0x000000B473F20DEA03618d00315900eC5900dc59";
const HERMES_TOKEN = "0x45940000009600102a1c002F0097c4A500FA00aB";
const UNISWAP_V3_STAKER = "0x54De3b7b5D1993Db4B2a93C897b5272FBd60e99E";

const MINT_EVENT_ABI =
  "event Mint(uint256 indexed weekly, uint256 indexed circulatingSupply, uint256 indexed growth, uint256 daoShare)";
const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");

const LABEL_GAUGE = "Gauge Emissions";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const mintLogs = await options.getLogs({
    target: MINTER,
    eventAbi: MINT_EVENT_ABI,
  })

  for (const log of mintLogs) {
    const weekly = BigInt(log.weekly);
    if (weekly > 0n) {
      dailyTokenIncentives.add(HERMES_TOKEN, weekly, LABEL_GAUGE);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2024-10-16",
  methodology: {
    TokenIncentives:
      "Tracks HERMES gauge emissions from BaseV2Minter Mint events on Arbitrum.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_GAUGE]:
        "Weekly gauge emissions from BaseV2Minter Mint events.",
    },
  },
};

export default adapter;
