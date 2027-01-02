import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { assertComplete, programEventsSql, u64 } from "../helpers/alliumSolanaEvents";

const SOLANA_PROGRAM = "LimitQGBbcHeGJZd3FbQEejiCRuk1rfvwhbv8XCtAoN";
// Anchor event discriminators of Bought and Sold, from the program IDL
const BOUGHT = "C138D7189C4C2A68";
const SOLD = "CDCBD2CA600BC00A";

// legacy factory (deployed at block 82866696) and self-launch factory (block 94541788)
const ROBINHOOD_FACTORIES = ["0xfe69f2fc2d52d970a0880cef66ee7ddf79dfefc0", "0xEF51dB657C3224887458d06516A0083036B51c24"];
const ROBINHOOD_FROM_BLOCK = 82866696;

// https://basescan.org/address/0x09c9fb02d857889ce750d89b8d094688a1b48ea3
const BASE_FACTORY = "0x09c9fb02d857889ce750d89b8d094688a1b48ea3";

const LAUNCHED_EVENT = "event Launched(address indexed creator, address indexed token, address indexed curve)";
const BOUGHT_EVENT = "event Bought(address indexed buyer, uint256 ethIn, uint256 tokensOut, uint256 platformFee, uint256 creatorFee)";
const SOLD_EVENT = "event Sold(address indexed seller, uint256 tokensIn, uint256 ethOut, uint256 platformFee, uint256 creatorFee)";
const FEES_ACCRUED_EVENT = "event FeesAccrued(bytes32 indexed poolId, address indexed currency, address indexed platformRecipient, address creator, uint256 grossAmount, uint256 platformFee, uint256 creatorFee)";

const CURVE_LABELS = {
  fees: "Bonding Curve Trade Fees",
  protocol: "Bonding Curve Trade Fees to Protocol",
  creators: "Bonding Curve Trade Fees to Creators",
};
const HOOK_LABELS = {
  fees: "Post-Graduation Hook Fees",
  protocol: "Post-Graduation Hook Fees to Protocol",
  creators: "Post-Graduation Hook Fees to Creators",
};

function createMetrics(options: FetchOptions, token: string) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const addFees = (platformFee: any, creatorFee: any, labels = CURVE_LABELS) => {
    dailyFees.add(token, platformFee, labels.fees);
    dailyFees.add(token, creatorFee, labels.fees);
    dailyRevenue.add(token, platformFee, labels.protocol);
    dailySupplySideRevenue.add(token, creatorFee, labels.creators);
  };

  const result = () => ({
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  });

  return { dailyVolume, addFees, result };
}

const fetchSolana = async (options: FetchOptions) => {
  const [row] = await queryAllium(`${programEventsSql(SOLANA_PROGRAM, options)},
  trades AS (
    -- sol_in u64 @72 (Bought, fees included) | sol_out u64 @80 (Sold, fees already taken) |
    -- platform_fee u64 @88 | creator_fee u64 @96 | rewards_fee u64 @104
    SELECT IFF(STARTSWITH(data, '${BOUGHT}'), ${u64("data", 72)}, ${u64("data", 80)} + ${u64("data", 88)} + ${u64("data", 96)} + ${u64("data", 104)}) AS volume,
      ${u64("data", 88)} AS platform_fee,
      ${u64("data", 96)} + ${u64("data", 104)} AS creator_fee
    FROM program_events
    WHERE STARTSWITH(data, '${BOUGHT}') OR STARTSWITH(data, '${SOLD}')
  )
  SELECT checks.*,
    (SELECT COALESCE(SUM(volume), 0) FROM trades)::VARCHAR AS volume,
    (SELECT COALESCE(SUM(platform_fee), 0) FROM trades)::VARCHAR AS platform_fees,
    (SELECT COALESCE(SUM(creator_fee), 0) FROM trades)::VARCHAR AS creator_fees
  FROM checks`);
  assertComplete(row, "limitless-launchpad", options);

  const { dailyVolume, addFees, result } = createMetrics(options, ADDRESSES.solana.SOL);
  dailyVolume.add(ADDRESSES.solana.SOL, row.volume);
  addFees(row.platform_fees, row.creator_fees);
  return result();
};

// The factory appends tokens and sets curveForToken in the launch transaction.
// Use the window-end registry, including same-hour launches, without rescanning millions of Base blocks.
async function getBaseCurves(api: FetchOptions["api"]): Promise<string[]> {
  const count = Number(await api.call({ target: BASE_FACTORY, abi: "uint256:launchCount" }));
  if (count === 0) return [];
  const tokens = await api.multiCall({
    target: BASE_FACTORY,
    abi: "function tokens(uint256) view returns (address)",
    calls: Array.from({ length: count }, (_, i) => i),
  });
  return api.multiCall({
    target: BASE_FACTORY,
    abi: "function curveForToken(address) view returns (address)",
    calls: tokens,
  });
}

async function getCurves(options: FetchOptions): Promise<string[]> {
  if (options.chain === CHAIN.BASE) return getBaseCurves(options.api);
  const logs = await options.getLogs({ targets: ROBINHOOD_FACTORIES, fromBlock: ROBINHOOD_FROM_BLOCK, eventAbi: LAUNCHED_EVENT, cacheInCloud: true });
  return logs.map((log: any) => log.curve);
}

// graduated curves move to a Uniswap v4 pool whose hook splits the swap fee between the protocol and the creator
async function getHookFeeLogs(options: FetchOptions, curves: string[]) {
  const graduated = await options.api.multiCall({ abi: "function graduated() view returns (bool)", calls: curves });
  const poolKeys = await options.api.multiCall({
    abi: "function graduationPoolKey() view returns (address,address,uint24,int24,address)",
    calls: curves.filter((_, i) => graduated[i]),
  });
  const hooks = [...new Set(poolKeys.map((key: any) => key[4]))].filter((hook) => hook !== ADDRESSES.null);
  if (!hooks.length) return [];
  return options.getLogs({ targets: hooks, eventAbi: FEES_ACCRUED_EVENT });
}

const fetchEvm = async (options: FetchOptions) => {
  const { dailyVolume, addFees, result } = createMetrics(options, ADDRESSES.null);
  const curves = await getCurves(options);
  if (!curves.length) return result();

  const buys = await options.getLogs({ targets: curves, eventAbi: BOUGHT_EVENT });
  for (const log of buys) {
    dailyVolume.addGasToken(log.ethIn);
    addFees(log.platformFee, log.creatorFee);
  }

  const sells = await options.getLogs({ targets: curves, eventAbi: SOLD_EVENT });
  for (const log of sells) {
    // ethOut is what the seller received, fees already taken
    dailyVolume.addGasToken(log.ethOut);
    dailyVolume.addGasToken(log.platformFee);
    dailyVolume.addGasToken(log.creatorFee);
    addFees(log.platformFee, log.creatorFee);
  }

  for (const log of await getHookFeeLogs(options, curves)) {
    // launched-token fee legs have no price, only native ETH legs are counted
    if (log.currency !== ADDRESSES.null) continue;
    addFees(log.platformFee, log.creatorFee, HOOK_LABELS);
  }

  return result();
};

// Standard Base curve split: https://limitless.buzz/base/terms. The events give the actual amounts.
const methodology = {
  Volume:
    "Buys and sells on Limitless Launchpad bonding curves, in SOL on Solana and ETH on Robinhood Chain and Base, fees included. Trading in the DEX pools tokens move to after graduation is excluded.",
  Fees:
    "Trading fees paid by traders on Limitless Launchpad bonding curves (1.25% on Solana, 1% on Robinhood Chain and Base), plus the ETH fees the launchpad's Uniswap v4 hook takes on graduated pools on Robinhood Chain and Base.",
  UserFees:
    "Trading fees paid by traders on Limitless Launchpad bonding curves and on graduated pools on Robinhood Chain and Base through the launchpad's hook.",
  Revenue:
    "The protocol treasury's share of bonding-curve trading fees (0.75% of trades on Solana, 0.20% on Robinhood Chain and Base) and of the ETH hook fees on graduated pools on Robinhood Chain and Base.",
  ProtocolRevenue:
    "The protocol treasury's share of bonding-curve trading fees (0.75% of trades on Solana, 0.20% on Robinhood Chain and Base) and of the ETH hook fees on graduated pools on Robinhood Chain and Base.",
  SupplySideRevenue:
    "The token creators' share of bonding-curve trading fees (0.50% of trades on Solana plus any rewards fee, 0.80% on Robinhood Chain and Base) and of the ETH hook fees on graduated pools on Robinhood Chain and Base.",
};

const breakdownMethodology = {
  Fees: {
    [CURVE_LABELS.fees]: "Trading fees charged on Limitless Launchpad bonding-curve buys and sells.",
    [HOOK_LABELS.fees]: "ETH fees taken by the Limitless Launchpad Uniswap v4 hook on graduated pools on Robinhood Chain and Base.",
  },
  UserFees: {
    [CURVE_LABELS.fees]: "Trading fees paid by traders on Limitless Launchpad bonding-curve buys and sells.",
    [HOOK_LABELS.fees]: "ETH fees paid by traders through the Limitless Launchpad Uniswap v4 hook on graduated pools on Robinhood Chain and Base.",
  },
  Revenue: {
    [CURVE_LABELS.protocol]: "Protocol treasury share of bonding-curve trading fees.",
    [HOOK_LABELS.protocol]: "Protocol treasury share of the ETH hook fees on graduated pools on Robinhood Chain and Base.",
  },
  ProtocolRevenue: {
    [CURVE_LABELS.protocol]: "Protocol treasury share of bonding-curve trading fees.",
    [HOOK_LABELS.protocol]: "Protocol treasury share of the ETH hook fees on graduated pools on Robinhood Chain and Base.",
  },
  SupplySideRevenue: {
    [CURVE_LABELS.creators]: "Token creator share of bonding-curve trading fees, plus the rewards fee on Solana.",
    [HOOK_LABELS.creators]: "Token creator share of the ETH hook fees on graduated pools on Robinhood Chain and Base.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: "2026-11-17" },
    [CHAIN.ROBINHOOD]: { fetch: fetchEvm, start: "2026-11-17" },
    // First launch and buy: https://basescan.org/tx/0x4421df4401c1996c80a0110f1f9ebaf96cf93b7835dd4912785900d4af02326d
    [CHAIN.BASE]: { fetch: fetchEvm, start: "2026-12-16" },
  },
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology,
};

export default adapter;
