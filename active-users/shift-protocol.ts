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

// Matches the Shift fees adapter's vault addresses and chain start dates, including legacy vaults.
// https://github.com/DefiLlama/dimension-adapters/blob/master/fees/shift-protocol/index.ts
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
      "0x7174f0bD02664BebDB6Aa79a99fAF949570A10bd", // hibaUSD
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
  const queries = (["v1", "v2"] as const).flatMap((version) => {
    const targets = config[version];
    if (!targets?.length) return [];
    return events[version].map((eventAbi) => options.getLogs({ targets, eventAbi, onlyArgs: false, maxBlockRange }));
  });
  const users = new Set<string>();
  const transactions = new Set<string>();

  for (const log of (await Promise.all(queries)).flat()) {
    const owner = log.args?.owner ?? log.args?.user;
    if (!owner || !log.transactionHash)
      throw new Error(`shift-protocol: missing event owner or transaction hash on ${options.chain}`);

    users.add(owner.toLowerCase());
    transactions.add(log.transactionHash.toLowerCase());
  }

  return { dailyActiveUsers: users.size, dailyTransactionsCount: transactions.size };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // Daily unique addresses cannot be summed from hourly windows.
  fetch,
  adapter: chainConfig,
  methodology: {
    ActiveUsers: "Distinct vault owners per chain and UTC day who deposit or request a withdrawal. Uses funded deposits and withdrawal requests for v1, and deposit, redeem and fast-redeem requests for v2. Excludes later settlement and claims.",
    TransactionsCount: "Distinct transaction hashes on each chain containing at least one of the counted vault events.",
  },
};

export default adapter;
