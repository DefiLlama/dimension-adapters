import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { sleep } from "../utils/utils";
import asyncRetry from "async-retry";

// Kalos Launch (https://m.kalos.fun): Kalos's multi-chain token launchpad. Every coin launched on it trades in its
// own Uniswap v4 pool (coin vs the chain's native coin or USDC) behind the KalosLaunchHook, at the same address on every
// chain. Only a launch factory the hook's owner allows can create a pool with it: the hook initializes the pool, adds the
// coin's chain share as one locked position it owns (never removed), and emits PoolCreated, so every pool it created is a
// Kalos Launch pool and no pool is hardcoded. The pools sit in Uniswap v4's PoolManager, which dexs/uniswap-v4 also tracks:
// hence doublecounted, and fees only (a launchpad trading on another protocol's pools: its trades are that DEX's volume). Contracts: https://www.kalos.fun/learn/contracts ; hook source: https://github.com/fugakux/kalos-launch-hook
//
// Fees (KalosLaunchHook, Montra's schema): every trade pays the coin's fee (1% to 10%, fixed at launch, only ever lowered by
// a lone recipient), always in the pair asset, charged by the hook (FeeTaken: the whole hook fee and Kalos's part). A coin may
// add an anti-snipe fee on buys that falls each second from its start (at most 99%) to the coin's fee over at most 30
// minutes. Kalos's part is 0.4% of the trade (protocolFee, at most 0.4%), paid to Kalos's fee vault on that chain
// (KalosLaunchFeeCollector); the rest, the anti-snipe surcharge included, is the coin's recipients' (1-4 fixed slots: the
// creator or the wallets it named, or HOLDERS, the coin's own holders). Once a coin's price has spent 600 s past 49,600 ticks
// above its opening (about 143x), the pool also charges Uniswap's own LP fee (0.1/0.3/0.5/1/1% by tier), carved out of the
// coin's fee. The locked position earns most of it; the hook harvests it (SeedHarvested): the pair side is booked to the
// coin's recipients, the coin side is burned.
//
// $KALOS (0xE792555c82f3992D33311C6F81aC27d6F0B44384, launched 2026-12-09 on Elysium, Base and Robinhood) is Kalos's own token. Its
// pools' one recipient is the KalosFeeRouter, which splits what it claims: treasuryBps (3,750) to the chain's Kalos team
// vault (its 2-of-2 controller) and the rest to KalosBuyBurn, which buys $KALOS on that chain's $KALOS pool, burns burnBps
// (5,000) of it and keeps the rest for $KALOS stakers (stKALOS on Elysium; Base and Robinhood bridge it home). Both shares
// are owner-set and rarely change: they are read from the two contracts at the window's end block. KalosBuyBurn's own buys,
// and the $KALOS trades of Kalos's own wallets (the one that launched $KALOS and the arbitrage bot), are Kalos trading with
// itself: not fees.
//
// Reads per window, kept few because some chains' public RPCs (Elysium's) refuse bursts: the hook's FeeTaken and
// SeedHarvested logs (one getLogs each, filtered by the hook's address), then the terms of the pools in them from the hook's
// own getters (three multicalls at the window's end block), so no log is scanned from the hook's deployment. Only when a
// $KALOS pool has a fee in the window: KalosBuyBurn's Bought logs, $KALOS's Transfer logs and the router's split settings.
const HOOK = "0x9Ab821DF794d93F985bbA88691684EC4234B65CF"; // KalosLaunchHook (CreateX CREATE3, same address on every chain)
const FEE_ROUTER = "0x4CB15E69956eaad76E17bBD99859912859f518b4"; // KalosFeeRouter ($KALOS pools' recipient, same address everywhere)
const BUY_BURN = "0xc8289C397152f6cC1e9bEA91A5e58A5b2d898230"; // KalosBuyBurn (same address everywhere)
const KALOS = "0xE792555c82f3992D33311C6F81aC27d6F0B44384"; // $KALOS (same address everywhere)
// Kalos's own wallets that trade $KALOS. They trade through the launch factory or Kalos's UniversalRouter like any user, so
// their swaps are found by the $KALOS they pay in or take out in the same transaction.
const KALOS_TRADERS = [
  "0x766Bd2f1De865c6909456d797589de93288dC926", // launched $KALOS and made its launch buy (Elysium, 2026-12-09)
  "0x00DAeFF28CDdA6B4eEA26C0562f6e2c5ce130806", // the cross-chain arbitrage bot (same address everywhere)
];
const NATIVE = "0x0000000000000000000000000000000000000000";
// Public RPCs refuse some reads for a moment: Elysium's refuses bursts (about 9 requests in 2 s, then 429; and the SDK splits a
// refused multicall into more requests), so every read there waits a little first; Robinhood's can answer "historical state
// not available" for an old block once, then serve it. Every read is retried twice, a few seconds apart.
const ELYSIUM_PACE_MS = 300;
const RETRY = { retries: 2, minTimeout: 3000, factor: 1 };
const BPS = 10_000n;

// The hook was deployed on 2026-12-06; the first pools were created on 2026-12-07 (06:42 UTC on Elysium, Base and
// Robinhood, 06:43 on HyperEVM, 22:04 on BSC).
const chainConfig: Record<string, { start: string }> = {
  [CHAIN.ELYSIUM]: { start: "2026-12-07" },
  [CHAIN.BASE]: { start: "2026-12-07" },
  [CHAIN.ROBINHOOD]: { start: "2026-12-07" },
  [CHAIN.BSC]: { start: "2026-12-07" },
  [CHAIN.HYPERLIQUID]: { start: "2026-12-07" },
};

// one per swap that paid a fee: feePips = h, the hook's fee in pips on this swap (the anti-snipe fee on an early buy; less the
// LP fee past the LP line), amount = the whole hook fee in the pair, protocolAmount = Kalos's part of it
const FEE_TAKEN = "event FeeTaken(bytes32 indexed id, bool buy, uint24 feePips, uint256 amount, uint256 protocolAmount)";
const SEED_HARVESTED = "event SeedHarvested(bytes32 indexed id, uint256 pairAmount, uint256 coinBurned)";
// KalosBuyBurn: one per $KALOS buyback, in the transaction of its own swap
const BOUGHT = "event Bought(address indexed by, uint256 spent, uint256 bought, uint256 burned, uint256 toStakers)";
const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
// the hook's getters. pools: fee = the coin's fee now (only ever lowered), antiSnipeEnd = when the anti-snipe fee ends
// (0: none), flags & LP_ACTIVE = the LP line was crossed. tierOf: the tier's Uniswap LP fee, carved out of the coin's fee
// once the line is crossed. recipientOf: a fee slot's holder (the coin itself for the holders' slot) and share in bps; a
// pool has 1 to MAX_RECIPIENTS (4) slots, numbered from 0, and an unused slot has no account.
const POOLS = "function pools(bytes32 id) view returns (address coin, uint24 fee, uint24 protocolFee, uint32 antiSnipeEnd, uint8 tier, uint8 flags)";
const PAIR_OF = "function pairOf(bytes32 id) view returns (address)";
const RECIPIENT_OF = "function recipientOf(bytes32 id, uint256 slot) view returns (address account, uint16 share)";
const TIER_OF = "function tierOf(uint8 tier) pure returns (uint24 fee, uint24 floor, uint24 lpFee)";
const SLOTS = [0, 1, 2, 3];
const LP_ACTIVE = 2n;

const LABELS = {
  SWAP: "Swap Fees",
  ANTI_SNIPE: "Anti-Snipe Fees",
  SEED_LP: "Seed LP Fees",
  SWAP_TO_KALOS_VAULT: "Swap Fees To Kalos Fee Vault",
};
type Source = "SWAP" | "ANTI_SNIPE" | "SEED_LP";
// destination labels of the recipients' part, by fee source
const toLabel = (source: Source, destination: string) => `${LABELS[source]} To ${destination}`;
const DEST = {
  TEAM: "Kalos Team Vault",
  BURN: "KALOS Buyback And Burn",
  STAKERS: "KALOS Stakers",
  CREATORS: "Creators",
  HOLDERS: "Coin Holders",
};

const lower = (a: any) => String(a).toLowerCase();
// getLogs can return the same log twice when it splits a busy block range (seen on Elysium by dexs/montra)
const dedupe = (logs: any[]) => {
  const seen = new Set<string>();
  return logs.filter((log) => {
    const key = `${lower(log.transactionHash)}-${Number(log.logIndex)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

type Pool = {
  coin: string;
  pair: string;
  fee: bigint; // the coin's fee in pips
  tier: number;
  lpOn: boolean;
  antiSnipeEnd: number;
  slots: { account: string; share: bigint }[];
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const addPair = (balances: any, pair: string, amount: bigint, label?: string) => {
    if (amount === 0n) return;
    if (pair === NATIVE) balances.addGasToken(amount, label);
    else balances.add(pair, amount, label);
  };
  const read = <T>(fn: () => Promise<T>) =>
    asyncRetry(async () => {
      if (options.chain === CHAIN.ELYSIUM) await sleep(ELYSIUM_PACE_MS);
      return fn();
    }, RETRY);
  const getLogs = async (params: { target: string; eventAbi: string }) => dedupe(await read(() => options.getLogs({ ...params, onlyArgs: false })));
  const multiCall = (params: { target: string; abi: string; calls: any[] }) => read(() => options.api.multiCall(params));
  const call = (params: { target: string; abi: string; params?: any[] }) => read(() => options.api.call(params));

  // ---- the window's fees and harvests, from the hook's own logs ----
  const feeLogs = await getLogs({ target: HOOK, eventAbi: FEE_TAKEN });
  const harvests = await getLogs({ target: HOOK, eventAbi: SEED_HARVESTED });

  // ---- the terms of the pools in them, from the hook's getters at the window's end block (a pool created in the window
  // has no state at its start). Recipients and the coin's fee change rarely (a recipient or Kalos's router may move a slot;
  // a lone recipient may lower the fee). ----
  const ids = [...new Set([...feeLogs, ...harvests].map((log: any) => lower(log.args.id)))];
  const pools: Record<string, Pool> = {};
  if (ids.length) {
    const states = await multiCall({ target: HOOK, abi: POOLS, calls: ids });
    const pairs = await multiCall({ target: HOOK, abi: PAIR_OF, calls: ids });
    const slots = await multiCall({ target: HOOK, abi: RECIPIENT_OF, calls: ids.flatMap((id) => SLOTS.map((slot) => ({ params: [id, slot] }))) });
    ids.forEach((id, i) => {
      const state = states[i];
      if (lower(state.coin) === NATIVE) throw new Error(`kalos-launch: the hook has no pool ${id}`);
      const used = slots
        .slice(i * SLOTS.length, (i + 1) * SLOTS.length)
        .filter((slot: any) => lower(slot.account) !== NATIVE)
        .map((slot: any) => ({ account: lower(slot.account), share: BigInt(slot.share) }));
      if (!used.length) throw new Error(`kalos-launch: pool ${id} has no fee recipients`);
      pools[id] = {
        coin: lower(state.coin),
        pair: lower(pairs[i]),
        fee: BigInt(state.fee),
        tier: Number(state.tier),
        lpOn: (BigInt(state.flags) & LP_ACTIVE) !== 0n,
        antiSnipeEnd: Number(state.antiSnipeEnd),
        slots: used,
      };
    });
  }
  const isKalosPool = (id: any) => pools[lower(id)].coin === lower(KALOS);

  // The hook's fee in pips without the anti-snipe surcharge: the coin's fee, less the tier's LP fee once the LP line is
  // crossed. Needed only for buys while a coin's anti-snipe fee runs; the tier's LP fee is read from the hook then.
  const lpFees: Record<number, bigint> = {};
  const baseFeeOf = async (pool: Pool) => {
    if (!pool.lpOn) return pool.fee;
    lpFees[pool.tier] ??= BigInt((await call({ target: HOOK, abi: TIER_OF, params: [pool.tier] })).lpFee);
    return pool.fee - lpFees[pool.tier];
  };

  // ---- the $KALOS route: the router's and KalosBuyBurn's split settings, at the window's end block (read only when a
  // $KALOS pool has a fee in the window) ----
  let route: { treasuryBps: bigint; burnBps: bigint } | undefined;
  const routeOf = async () => {
    if (route) return route;
    const buyBurn = await call({ target: FEE_ROUTER, abi: "address:buyBurn" });
    if (lower(buyBurn) !== lower(BUY_BURN)) throw new Error(`kalos-launch: the fee router routes to ${buyBurn}, not KalosBuyBurn; review the revenue split`);
    const treasuryBps = BigInt(await call({ target: FEE_ROUTER, abi: "uint16:treasuryBps" }));
    const burnBps = BigInt(await call({ target: BUY_BURN, abi: "uint16:burnBps" }));
    if (treasuryBps > BPS || burnBps > BPS) throw new Error("kalos-launch: route shares over 100%");
    route = { treasuryBps, burnBps };
    return route;
  };

  // The recipients' part of a fee: split over the pool's slots by share (the last slot takes the rounding), each slot booked
  // by who holds it: the KalosFeeRouter (Kalos: team vault, buyback and burn, stakers), the coin itself (its holders), or a
  // creator wallet.
  const bookRecipients = async (pool: Pool, amount: bigint, source: Source) => {
    if (amount <= 0n) return;
    let left = amount;
    for (let i = 0; i < pool.slots.length; i++) {
      const part = i === pool.slots.length - 1 ? left : (amount * pool.slots[i].share) / BPS;
      left -= part;
      if (part === 0n) continue;
      const account = pool.slots[i].account;
      if (account === lower(FEE_ROUTER)) {
        const { treasuryBps, burnBps } = await routeOf();
        const toTeam = (part * treasuryBps) / BPS;
        const toBuyBurn = part - toTeam;
        const toBurn = (toBuyBurn * burnBps) / BPS;
        const toStakers = toBuyBurn - toBurn;
        addPair(dailyRevenue, pool.pair, toTeam, toLabel(source, DEST.TEAM));
        addPair(dailyProtocolRevenue, pool.pair, toTeam, toLabel(source, DEST.TEAM));
        addPair(dailyRevenue, pool.pair, toBurn, toLabel(source, DEST.BURN));
        addPair(dailyHoldersRevenue, pool.pair, toBurn, toLabel(source, DEST.BURN));
        addPair(dailyRevenue, pool.pair, toStakers, toLabel(source, DEST.STAKERS));
        addPair(dailyHoldersRevenue, pool.pair, toStakers, toLabel(source, DEST.STAKERS));
      } else if (account === pool.coin) {
        addPair(dailySupplySideRevenue, pool.pair, part, toLabel(source, DEST.HOLDERS));
      } else {
        addPair(dailySupplySideRevenue, pool.pair, part, toLabel(source, DEST.CREATORS));
      }
    }
  };

  // Kalos trading with itself happens only in the $KALOS pools and is left out: KalosBuyBurn's own buys (the transactions
  // of its Bought logs) and the $KALOS trades of Kalos's own wallets (the transactions where they pay in or take out $KALOS,
  // from $KALOS's Transfer logs). Both are read only when a $KALOS pool has a fee in the window.
  const ownTxs = new Set<string>();
  if (feeLogs.some((log: any) => isKalosPool(log.args.id))) {
    for (const log of await getLogs({ target: BUY_BURN, eventAbi: BOUGHT })) ownTxs.add(lower(log.transactionHash));
    const traders = new Set(KALOS_TRADERS.map(lower));
    for (const log of await getLogs({ target: KALOS, eventAbi: TRANSFER }))
      if (traders.has(lower(log.args.from)) || traders.has(lower(log.args.to))) ownTxs.add(lower(log.transactionHash));
  }

  for (const log of feeLogs) {
    const pool = pools[lower(log.args.id)];
    if (pool.coin === lower(KALOS) && ownTxs.has(lower(log.transactionHash))) continue;
    const fee = BigInt(log.args.amount);
    const h = BigInt(log.args.feePips);
    const toKalos = BigInt(log.args.protocolAmount);
    // the anti-snipe surcharge: on a buy while the coin's anti-snipe fee runs, the part of the fee above the coin's own fee
    const inAntiSnipe = Boolean(log.args.buy) && pool.antiSnipeEnd > options.startTimestamp;
    const baseFee = inAntiSnipe ? await baseFeeOf(pool) : h;
    const surcharge = h > baseFee ? (fee * (h - baseFee)) / h : 0n;
    const base = fee - surcharge;
    addPair(dailyFees, pool.pair, base, LABELS.SWAP);
    addPair(dailyFees, pool.pair, surcharge, LABELS.ANTI_SNIPE);
    // Kalos's 0.4% of the trade, to Kalos's fee vault on this chain; the rest is the coin's recipients'
    addPair(dailyRevenue, pool.pair, toKalos, LABELS.SWAP_TO_KALOS_VAULT);
    addPair(dailyProtocolRevenue, pool.pair, toKalos, LABELS.SWAP_TO_KALOS_VAULT);
    await bookRecipients(pool, base - toKalos, "SWAP");
    await bookRecipients(pool, surcharge, "ANTI_SNIPE");
  }

  // ---- the locked position's LP fees: the pair side, booked to the coin's recipients when the hook harvests them ----
  // (the coin side is burned in the launched coin and is not counted)
  for (const log of harvests) {
    const pool = pools[lower(log.args.id)];
    const amount = BigInt(log.args.pairAmount);
    addPair(dailyFees, pool.pair, amount, LABELS.SEED_LP);
    await bookRecipients(pool, amount, "SEED_LP");
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const ROUTE = "the KalosFeeRouter, the only fee recipient of the $KALOS pools, splits its fees 37.5% to the Kalos team vault and 62.5% to KalosBuyBurn, which buys back $KALOS, burns half of it and pays the other half to $KALOS stakers";

const methodology = {
  Fees: "Trading fees charged by the Kalos Launch hook on every launch-pool trade, in the pair asset: the coin's fee (1% to 10%, 2% on $KALOS), the higher anti-snipe fee a coin may charge on buys in its first minutes (up to 30), and the pair-asset LP fees earned by a coin's locked launch liquidity once its price passes the LP line. Excludes LP fees earned by outside liquidity providers and the coin-side LP fees of the locked liquidity, which are burned.",
  UserFees: "Trading fees, anti-snipe fees and locked-liquidity LP fees paid by traders in Kalos Launch pools.",
  Revenue: `Kalos's 0.4% of every launch-pool trade, sent to Kalos's fee vault on each chain, plus every other fee of the $KALOS pools: ${ROUTE}.`,
  ProtocolRevenue: "Kalos's 0.4% of every launch-pool trade, sent to Kalos's fee vault on each chain, plus 37.5% of the other fees of the $KALOS pools, sent to the Kalos team vault.",
  HoldersRevenue: "62.5% of the $KALOS pools' fees beyond Kalos's 0.4%, sent to KalosBuyBurn to buy back $KALOS: half of what it buys is burned and half is paid to $KALOS stakers (stKALOS). Counted when the fees are charged.",
  SupplySideRevenue: "The part of every launch-pool trading fee, anti-snipe fee and locked-liquidity LP fee that goes to each launched coin's fee recipients: its creator or the wallets it named, or, for holder-reward coins, that coin's holders. The $KALOS pools' share goes to Kalos and is counted as revenue.",
};

const KALOS_ROUTER_SPLIT = "Split by the KalosFeeRouter (treasuryBps, 37.5%) and KalosBuyBurn (burnBps, 50% of the rest), read from the two contracts at the window's end block.";
const breakdownMethodology = {
  Fees: {
    [LABELS.SWAP]: "Hook fee at the coin's own rate (1% to 10%, less the LP fee once on) on every launch-pool trade, from the hook's FeeTaken events.",
    [LABELS.ANTI_SNIPE]: "Part of the hook fee above the coin's own rate, charged on buys during a coin's anti-snipe window (a fee falling each second from up to 99% to the coin's rate over up to 30 minutes).",
    [LABELS.SEED_LP]: "Pair-asset LP fees earned by a coin's locked launch liquidity past the LP line, from the hook's SeedHarvested events when it harvests them.",
  },
  UserFees: {
    [LABELS.SWAP]: "Hook fee at the coin's own rate, paid by traders on every launch-pool trade.",
    [LABELS.ANTI_SNIPE]: "Anti-snipe surcharge paid by buyers in a coin's first minutes.",
    [LABELS.SEED_LP]: "LP fees paid by traders to a coin's locked launch liquidity past the LP line.",
  },
  Revenue: {
    [LABELS.SWAP_TO_KALOS_VAULT]: "Kalos's 0.4% of every launch-pool trade, sent to Kalos's fee vault (KalosLaunchFeeCollector) on each chain.",
    [toLabel("SWAP", DEST.TEAM)]: `37.5% of the $KALOS pools' hook fee beyond Kalos's 0.4%, to the Kalos team vault. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SWAP", DEST.BURN)]: `31.25% of the $KALOS pools' hook fee beyond Kalos's 0.4%, used to buy back $KALOS that is burned. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SWAP", DEST.STAKERS)]: `31.25% of the $KALOS pools' hook fee beyond Kalos's 0.4%, used to buy back $KALOS paid to stakers. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("ANTI_SNIPE", DEST.TEAM)]: `37.5% of the $KALOS pools' anti-snipe surcharge, to the Kalos team vault. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("ANTI_SNIPE", DEST.BURN)]: `31.25% of the $KALOS pools' anti-snipe surcharge, used to buy back $KALOS that is burned. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("ANTI_SNIPE", DEST.STAKERS)]: `31.25% of the $KALOS pools' anti-snipe surcharge, used to buy back $KALOS paid to stakers. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SEED_LP", DEST.TEAM)]: `37.5% of the $KALOS pools' locked-liquidity LP fees (pair side), to the Kalos team vault. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SEED_LP", DEST.BURN)]: `31.25% of the $KALOS pools' locked-liquidity LP fees (pair side), used to buy back $KALOS that is burned. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SEED_LP", DEST.STAKERS)]: `31.25% of the $KALOS pools' locked-liquidity LP fees (pair side), used to buy back $KALOS paid to stakers. ${KALOS_ROUTER_SPLIT}`,
  },
  ProtocolRevenue: {
    [LABELS.SWAP_TO_KALOS_VAULT]: "Kalos's 0.4% of every launch-pool trade, sent to Kalos's fee vault (KalosLaunchFeeCollector) on each chain.",
    [toLabel("SWAP", DEST.TEAM)]: `37.5% of the $KALOS pools' hook fee beyond Kalos's 0.4%, to the Kalos team vault. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("ANTI_SNIPE", DEST.TEAM)]: `37.5% of the $KALOS pools' anti-snipe surcharge, to the Kalos team vault. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SEED_LP", DEST.TEAM)]: `37.5% of the $KALOS pools' locked-liquidity LP fees (pair side), to the Kalos team vault. ${KALOS_ROUTER_SPLIT}`,
  },
  HoldersRevenue: {
    [toLabel("SWAP", DEST.BURN)]: `31.25% of the $KALOS pools' hook fee beyond Kalos's 0.4%, used to buy back $KALOS that is burned. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SWAP", DEST.STAKERS)]: `31.25% of the $KALOS pools' hook fee beyond Kalos's 0.4%, used to buy back $KALOS paid to stakers. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("ANTI_SNIPE", DEST.BURN)]: `31.25% of the $KALOS pools' anti-snipe surcharge, used to buy back $KALOS that is burned. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("ANTI_SNIPE", DEST.STAKERS)]: `31.25% of the $KALOS pools' anti-snipe surcharge, used to buy back $KALOS paid to stakers. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SEED_LP", DEST.BURN)]: `31.25% of the $KALOS pools' locked-liquidity LP fees (pair side), used to buy back $KALOS that is burned. ${KALOS_ROUTER_SPLIT}`,
    [toLabel("SEED_LP", DEST.STAKERS)]: `31.25% of the $KALOS pools' locked-liquidity LP fees (pair side), used to buy back $KALOS paid to stakers. ${KALOS_ROUTER_SPLIT}`,
  },
  SupplySideRevenue: {
    [toLabel("SWAP", DEST.CREATORS)]: "Hook fee beyond Kalos's 0.4%, paid to a launched coin's creator or the wallets it named.",
    [toLabel("ANTI_SNIPE", DEST.CREATORS)]: "Anti-snipe surcharge, paid to a launched coin's creator or the wallets it named.",
    [toLabel("SEED_LP", DEST.CREATORS)]: "Locked-liquidity LP fees (pair side), paid to a launched coin's creator or the wallets it named.",
    [toLabel("SWAP", DEST.HOLDERS)]: "Hook fee beyond Kalos's 0.4% of holder-reward coins, paid to that launched coin's holders.",
    [toLabel("ANTI_SNIPE", DEST.HOLDERS)]: "Anti-snipe surcharge of holder-reward coins, paid to that launched coin's holders.",
    [toLabel("SEED_LP", DEST.HOLDERS)]: "Locked-liquidity LP fees (pair side) of holder-reward coins, paid to that launched coin's holders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  doublecounted: true, // the pools sit in the Uniswap v4 PoolManager, which dexs/uniswap-v4 also tracks
  methodology,
  breakdownMethodology,
};

export default adapter;
