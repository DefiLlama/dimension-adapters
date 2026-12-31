import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { httpGet } from "../../utils/fetchURL";

// JustHoot (https://justhoot.fun) launches meme tokens on NEAR. Every token opens straight into its own
// RHEA DCL pool (dclv2.ref-labs.near, 1% fee tier): there is no bonding curve, so all trading volume is
// RHEA's and this adapter tracks fees only. The token contract owns its locked liquidity, collects the
// pool's LP fees (the 1% minus RHEA's 20% protocol cut) plus the token's optional transfer tax, and pays
// the platform its weighted share: 80% of the fee tier, i.e. 0.8% of every trade (PLATFORM_LP_SHARE_BPS in
// contracts/meme-token/src/fee_split.rs; fee table at https://justhoot.fun/docs#fees).
//
// Each launcher keeps an on-chain ledger of that income: `get_platform_fee_balances` returns, per quote
// token, `earned` = every platform fee it ever received (receive_platform_fee in
// contracts/meme-launcher/src/platform_fees.rs, credited only by a token the launcher launched, or by the
// owner's sweep of fees sent by plain transfer). Fees in a window are the growth of that counter between the
// window's first and last block, read from an archival node.
const LAUNCHERS = [
  "launchpad.justhoot.near", // v1, launched 2026-09-27, fee ledger since 2026-10-09 ~15:00 UTC
  "v2-launchpad.justhoot.near", // v2, deployed 2026-10-19 ~06:00 UTC
];

// v2-launchpad.justhoot.near did not exist before this block (first block that knows it, 2026-10-19 06:00 UTC):
// before it the launcher had earned nothing.
const V2_FIRST_BLOCK = 220618273;

// The free FastNEAR archival RPC: the default NEAR endpoints keep only ~5 epochs of state, too little to refill
// past days.
const ARCHIVAL_RPC = "https://archival-rpc.mainnet.fastnear.com";

// How the platform shares out what it earns (https://justhoot.fun/docs#revenue-split), in basis points.
// The split job's first payout was at 2026-10-23 11:54 UTC (https://api.justhoot.fun/api/platform-fees,
// totals.since). Before it the owner withdrew the fees by hand under the old rule: 80% buy back & burn
// $HOOT, 20% team.
const SPLIT_START = Date.UTC(2026, 9, 23, 11, 54, 30) / 1000;
const SPLIT = {
  hootBuyBack: 5_000n, // buys $HOOT on the market and burns it
  flywheel: 1_500n, // buys back and burns the top 3 launched tokens by market cap, every hour
  hootHolders: 1_500n, // paid to $HOOT holders in NEAR, pro rata
  team: 2_000n,
};
const OLD_SPLIT = { hootBuyBack: 8_000n, flywheel: 0n, hootHolders: 0n, team: 2_000n };

const LABELS = {
  fees: METRIC.SWAP_FEES,
  hootBuyBack: "Swap Fees To HOOT Buy Back And Burn",
  hootHolders: "Swap Fees To HOOT Holders",
  team: "Swap Fees To Team",
  flywheel: "Swap Fees To Launched Token Buy Back And Burn",
  holdersBuyBack: METRIC.TOKEN_BUY_BACK,
  holdersRewards: "HOOT Holder Rewards",
};

const getBlock = async (timestamp: number): Promise<number> => {
  const { height } = await httpGet(`https://coins.llama.fi/block/${CHAIN.NEAR}/${timestamp}`);
  if (!height) throw new Error(`JustHoot: no near block for timestamp ${timestamp}`);
  return height;
};

type PlatformFeeBalance = { token_id: string; held: string; earned: string };

// every platform fee `launcher` ever received, by quote token, as of `block`
const getEarned = async (launcher: string, block: number): Promise<Record<string, bigint>> => {
  if (launcher === "v2-launchpad.justhoot.near" && block < V2_FIRST_BLOCK) return {};
  const limit = 100;
  const balances: PlatformFeeBalance[] = await sdk.chains.near.call(
    { contract: launcher, method: "get_platform_fee_balances", args: { from_index: 0, limit }, blockId: block },
    { endpoints: [ARCHIVAL_RPC] },
  );
  if (balances.length >= limit) throw new Error(`JustHoot: ${launcher} has ${limit}+ fee tokens, page through them`);
  const earned: Record<string, bigint> = {};
  for (const { token_id, earned: amount } of balances) earned[token_id] = BigInt(amount);
  return earned;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  // the window's start and end blocks: consecutive windows share their boundary block, so nothing is counted twice
  const fromBlock = await getBlock(options.startTimestamp);
  const toBlock = await getBlock(options.endTimestamp);
  const split = options.startTimestamp >= SPLIT_START ? SPLIT : OLD_SPLIT;

  for (const launcher of LAUNCHERS) {
    const before = await getEarned(launcher, fromBlock);
    const after = await getEarned(launcher, toBlock);
    for (const [token, total] of Object.entries(after)) {
      const amount = total - (before[token] ?? 0n);
      if (amount < 0n) throw new Error(`JustHoot: ${launcher} earned ${token} went down between ${fromBlock} and ${toBlock}`);
      if (amount === 0n) continue;
      const share = (bps: bigint) => (amount * bps) / 10_000n;

      dailyFees.add(token, amount, LABELS.fees);
      dailyRevenue.add(token, share(split.hootBuyBack), LABELS.hootBuyBack);
      dailyRevenue.add(token, share(split.hootHolders), LABELS.hootHolders);
      dailyRevenue.add(token, share(split.team), LABELS.team);
      // the flywheel burns launched meme tokens, not $HOOT: their holders' gain, supply side
      dailySupplySideRevenue.add(token, share(split.flywheel), LABELS.flywheel);
      dailyHoldersRevenue.add(token, share(split.hootBuyBack), LABELS.holdersBuyBack);
      dailyHoldersRevenue.add(token, share(split.hootHolders), LABELS.holdersRewards);
      dailyProtocolRevenue.add(token, share(split.team), LABELS.team);
    }
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "JustHoot's platform fee: 0.8% of every trade in a JustHoot token's RHEA pool (80% of the 1% pool fee, RHEA keeps the other 20%), read from the launchers' on-chain fee ledger. Excludes the optional transfer tax that goes to token creators, burns and token holders, and RHEA's cut.",
  Revenue: "The platform fee less the 15% that buys back and burns launched tokens (since 2026-10-23; 100% kept before).",
  SupplySideRevenue: "15% of the platform fee buys back and burns the top 3 launched tokens every hour (the Flywheel), since 2026-10-23.",
  ProtocolRevenue: "20% of the platform fee goes to the team.",
  HoldersRevenue: "50% of the platform fee buys back and burns $HOOT and 15% is paid to $HOOT holders in NEAR, since 2026-10-23; before that 80% bought back and burned $HOOT.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.fees]: "The platform's 0.8% of every trade (80% of the 1% RHEA DCL pool fee), paid by each token contract to its launcher.",
  },
  Revenue: {
    [LABELS.hootBuyBack]: "50% of the platform fee since 2026-10-23 (80% before), used to buy $HOOT on the market and burn it.",
    [LABELS.hootHolders]: "15% of the platform fee since 2026-10-23, paid to $HOOT holders in NEAR.",
    [LABELS.team]: "20% of the platform fee, to the team.",
  },
  SupplySideRevenue: {
    [LABELS.flywheel]: "15% of the platform fee since 2026-10-23, used every hour to buy back and burn the top 3 launched tokens by market cap.",
  },
  ProtocolRevenue: {
    [LABELS.team]: "20% of the platform fee, to the team.",
  },
  HoldersRevenue: {
    [LABELS.holdersBuyBack]: "$HOOT bought on the market and burned: 50% of the platform fee since 2026-10-23, 80% before.",
    [LABELS.holdersRewards]: "15% of the platform fee paid to $HOOT holders in NEAR, since 2026-10-23.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  // the fee ledger is a counter read at any block, so hourly windows work
  pullHourly: true,
  fetch,
  chains: [CHAIN.NEAR],
  // the v1 launcher's fee ledger went live on 2026-10-09 ~15:00 UTC and its first hours took in the fees held
  // from before it, so the first full day of real data is 2026-10-10
  start: "2026-10-10",
  methodology,
  breakdownMethodology,
};

export default adapter;
