import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const BLACK_TOKEN = "0xcd94a87696fac69edae3a70fe5725307ae1c43f6";
const GAUGE_MANAGER = "0x59aa177312ff6bdf39c8af6f46dae217bf76cbf6";
// Avalanche C-Chain block before Blackhole GaugeManager deployment (mid-2025)
const GAUGE_MANAGER_START_BLOCK = 60_000_000;

// GaugeCreated(address indexed gauge, address creator, address internal_bribe, address indexed external_bribe, address indexed pool)
const GAUGE_CREATED_TOPIC =
  "0xa4d97e9e7c65249b4cd01acb82add613adea98af32daf092366982f0a0d4e453";
// Harvest(address indexed from, uint256 reward) — emitted by gauges when BLACK rewards are claimed
const HARVEST_EVENT_ABI = "event Harvest(address indexed from, uint256 reward)";

const LABEL_GAUGE = "LP Gauge Rewards";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const gaugeLogs = await options.getLogs({
    target: GAUGE_MANAGER,
    topics: [GAUGE_CREATED_TOPIC],
    fromBlock: GAUGE_MANAGER_START_BLOCK,
    onlyArgs: false,
    cacheInCloud: true,
  });

  const gauges = Array.from(
    new Set(
      gaugeLogs
        .filter((l: any) => l.topics?.[1])
        .map((l: any) => ethers.getAddress(`0x${String(l.topics[1]).slice(-40)}`)),
    ),
  );
  if (!gauges.length) return { dailyTokenIncentives };

  const harvestLogs = await options.getLogs({
    targets: gauges,
    eventAbi: HARVEST_EVENT_ABI,
  });

  for (const log of harvestLogs) {
    const reward = BigInt(log.reward);
    if (reward > 0n) {
      dailyTokenIncentives.add(BLACK_TOKEN, reward, LABEL_GAUGE);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.AVAX],
  methodology: {
    TokenIncentives:
      "Tracks BLACK farming rewards claimed by LPs from all Blackhole gauges on Avalanche.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_GAUGE]:
        "BLACK claimed from Blackhole gauges discovered via GaugeManager GaugeCreated events and tracked via gauge Harvest events.",
    },
  },
};

export default adapter;
