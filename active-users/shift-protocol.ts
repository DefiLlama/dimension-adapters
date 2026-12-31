import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const events = {
  v1: [
    "event Deposited(address indexed user, uint256 amount)",
    "event WithdrawRequested(address indexed user, uint256 shareAmount)",
  ],
  v2: [
    "event DepositRequest(address indexed controller, address indexed owner, uint256 indexed requestId, address sender, uint256 assets)",
    "event RedeemRequest(address indexed controller, address indexed owner, uint256 indexed requestId, address sender, uint256 shares)",
    "event FastRedeemRequest(address indexed controller, address indexed owner, uint256 indexed requestId, address sender, uint256 shares)",
  ],
};

// Bound Arc log reads to fit the public mainnet RPC's request range.
const ARC_LOG_RANGE = 10_000;
const hibaUsd = "0x7174f0bD02664BebDB6Aa79a99fAF949570A10bd"; // Arbitrum hibaUSD vault
const hibaUsdCutoff = Date.parse("2026-12-29") / 1000;

// Same vaults and start dates as fees/shift-protocol, including legacy vaults.
const chainConfig: Record<string, { start: string; v1?: string[]; v2?: string[] }> = {
  [CHAIN.BASE]: {
    start: "2025-09-18",
    v1: [
      "0xaf69Bf9ea9E0166498c0502aF5B5945980Ed1E0E", // ltPARA
      "0x4cE3ec1b7B4FFb33A0B70c64a0560A3F341AA2E1", // extUSD v1
    ],
  },
  [CHAIN.ARBITRUM]: {
    start: "2026-02-20",
    v1: [
      "0x956bdd9C18B786b082fd50C52722d254f0CB6964", // ltLLP
      "0x6d7C897cD8B402690C07e7263C9f59B3777ae3c2", // vGRVT
    ],
  },
  [CHAIN.ETHEREUM]: {
    start: "2026-07-20",
    v2: [
      "0xF4761cC51DC4532b064b7E0Bf0883bcA3F84375e", // shiftEUR
      "0x5F70E536190C15E5959DbFeF2F2632E540da74CD", // risexUSDC
    ],
  },
  [CHAIN.ARC]: {
    start: "2026-12-04",
    v2: ["0x8e05816FfA5a3Db090464cE5d95De608E48c3F7C"], // extUSD v2
  },
};

const fetch = async (options: FetchOptions) => {
  const config = chainConfig[options.chain];
  const maxBlockRange = options.chain === CHAIN.ARC ? ARC_LOG_RANGE : undefined;
  const trackHibaUsd = options.chain === CHAIN.ARBITRUM && options.startTimestamp < hibaUsdCutoff;
  const crossesHibaUsdCutoff = trackHibaUsd && options.endTimestamp > hibaUsdCutoff;
  const hibaUsdToBlock = crossesHibaUsdCutoff
    ? await options.getBlock(hibaUsdCutoff - 1, options.chain, {})
    : undefined;
  if (crossesHibaUsdCutoff && !Number.isInteger(hibaUsdToBlock))
    throw new Error("shift-protocol: could not resolve the hibaUSD cutoff block");

  const queries = (["v1", "v2"] as const).flatMap((version) => {
    const vaults = config[version];
    if (!vaults?.length) return [];
    const targets = version === "v1" && trackHibaUsd && !crossesHibaUsdCutoff ? [...vaults, hibaUsd] : vaults;
    return events[version].map((eventAbi) => options.getLogs({ targets, eventAbi, onlyArgs: false, maxBlockRange }));
  });
  if (crossesHibaUsdCutoff) {
    for (const eventAbi of events.v1)
      queries.push(options.getLogs({ target: hibaUsd, eventAbi, onlyArgs: false, toBlock: hibaUsdToBlock }));
  }

  const users = new Set<string>();
  const transactions = new Set<string>();

  for (const log of (await Promise.all(queries)).flat()) {
    users.add((log.args.owner ?? log.args.user).toLowerCase());
    transactions.add(log.transactionHash.toLowerCase());
  }

  return { dailyActiveUsers: users.size, dailyTransactionsCount: transactions.size };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  adapter: chainConfig,
  methodology: {
    ActiveUsers: "Distinct vault owners per chain and UTC day who deposit or request a withdrawal. Uses funded deposits and withdrawal requests for v1, and deposit, redeem and fast-redeem requests for v2. Excludes later settlement and claims. hibaUSD activity is included before December 29, 2026 UTC.",
    TransactionsCount: "Distinct transaction hashes on each chain containing at least one of the counted vault events.",
  },
};

export default adapter;
