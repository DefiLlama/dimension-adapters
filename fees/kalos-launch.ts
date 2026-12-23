import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { sleep } from "../utils/utils";
import asyncRetry from "async-retry";

// Kalos Launch (https://m.kalos.fun): every launched coin trades in its own Uniswap v4 pool behind the KalosLaunchHook.
// Only factories allowed by the hook can create pools with it, so the hook's own logs identify every Kalos Launch pool.
// The pools sit in the Uniswap v4 PoolManager (dexs/uniswap-v4 counts their volume), hence fees only and doublecounted.
// Contracts: https://www.kalos.fun/learn/contracts ; hook source: https://github.com/fugakux/kalos-launch-hook
//
// Each trade pays the coin's fee (1% to 10%) in the pair asset, plus an optional anti-snipe surcharge on early buys. Kalos
// keeps 0.4% of the trade (FeeTaken.protocolAmount); the rest goes to the coin's fee recipients (creator wallets, or the
// coin's own holders). Past the LP line the locked launch position also earns Uniswap LP fees, harvested by the hook
// (SeedHarvested): the pair side goes to the recipients, the coin side is burned and not counted.
// $KALOS pools have one recipient, the KalosFeeRouter: treasuryBps to the Kalos team vault, the rest to KalosBuyBurn, which
// buys $KALOS, burns burnBps of it and gives the rest to stakers. Kalos trading $KALOS with itself is not counted.
const HOOK = "0x9Ab821DF794d93F985bbA88691684EC4234B65CF"; // KalosLaunchHook (CreateX CREATE3, same address on every chain)
const FEE_ROUTER = "0x4CB15E69956eaad76E17bBD99859912859f518b4"; // KalosFeeRouter ($KALOS pools' recipient, same address everywhere)
const BUY_BURN = "0xc8289C397152f6cC1e9bEA91A5e58A5b2d898230"; // KalosBuyBurn (same address everywhere)
const KALOS = "0xE792555c82f3992D33311C6F81aC27d6F0B44384"; // $KALOS (same address everywhere)
// Kalos's own wallets that trade $KALOS, found by the $KALOS they pay in or take out in the same transaction
const KALOS_TRADERS = [
  "0x766Bd2f1De865c6909456d797589de93288dC926", // launched $KALOS and made its launch buy (Elysium, 2026-12-09)
  "0x00DAeFF28CDdA6B4eEA26C0562f6e2c5ce130806", // the cross-chain arbitrage bot (same address everywhere)
];
const NATIVE = "0x0000000000000000000000000000000000000000";
// Elysium's public RPC answers 429 to bursts and Robinhood's sometimes misses an old block once: pace and retry each read
const ELYSIUM_PACE_MS = 300;
const RETRY = { retries: 2, minTimeout: 3000, factor: 1 };
const BPS = 10_000n;

// the hook was deployed on 2026-12-06 and the first pools were created on 2026-12-07 on these five chains; on Ink the
// hook was deployed on 2026-12-20 (block 64236101) and its first pool was created the same day
const chainConfig: Record<string, { start: string }> = {
  [CHAIN.ELYSIUM]: { start: "2026-12-07" },
  [CHAIN.BASE]: { start: "2026-12-07" },
  [CHAIN.ROBINHOOD]: { start: "2026-12-07" },
  [CHAIN.BSC]: { start: "2026-12-07" },
  [CHAIN.HYPERLIQUID]: { start: "2026-12-07" },
  [CHAIN.INK]: { start: "2026-12-20" },
};

// one per swap that paid a fee: feePips = the hook's fee on this swap, amount = the whole hook fee in the pair asset,
// protocolAmount = Kalos's part of it
const FEE_TAKEN = "event FeeTaken(bytes32 indexed id, bool buy, uint24 feePips, uint256 amount, uint256 protocolAmount)";
const SEED_HARVESTED = "event SeedHarvested(bytes32 indexed id, uint256 pairAmount, uint256 coinBurned)";
const BOUGHT = "event Bought(address indexed by, uint256 spent, uint256 bought, uint256 burned, uint256 toStakers)";
const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
// the hook's getters: pools().fee is the coin's fee now (only ever lowered), flags & LP_ACTIVE = LP line crossed;
// recipientOf() returns 1 to 4 fee slots (an unused slot has no account); tierOf().lpFee is carved out of the coin's fee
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
  TO_KALOS_VAULT: "Swap Fees To Kalos Fee Vault",
  TO_TEAM: "KALOS Pool Fees To Team Vault",
  TO_BURN: "KALOS Buyback And Burn",
  TO_STAKERS: "KALOS Buyback To Stakers",
  TO_CREATORS: "Fees To Coin Creators",
  TO_HOLDERS: "Fees To Coin Holders",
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
  const addPair = (balances: any, pair: string, amount: bigint, label: string) => {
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

  const feeLogs = await getLogs({ target: HOOK, eventAbi: FEE_TAKEN });
  const harvests = await getLogs({ target: HOOK, eventAbi: SEED_HARVESTED });

  // terms of the pools in the window, read at its end block (a pool created in the window has no state at its start)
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

  // the hook's fee without the anti-snipe surcharge: the coin's fee, less the tier's LP fee once the LP line is crossed
  const lpFees: Record<number, bigint> = {};
  const baseFeeOf = async (pool: Pool) => {
    if (!pool.lpOn) return pool.fee;
    lpFees[pool.tier] ??= BigInt((await call({ target: HOOK, abi: TIER_OF, params: [pool.tier] })).lpFee);
    return pool.fee - lpFees[pool.tier];
  };

  // the $KALOS split, read from the router and KalosBuyBurn only when a $KALOS pool has a fee in the window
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

  // the recipients' part of a fee, split over the pool's slots by share (the last slot takes the rounding)
  const bookRecipients = async (pool: Pool, amount: bigint) => {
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
        const toBurn = ((part - toTeam) * burnBps) / BPS;
        const toStakers = part - toTeam - toBurn;
        addPair(dailyRevenue, pool.pair, toTeam, LABELS.TO_TEAM);
        addPair(dailyProtocolRevenue, pool.pair, toTeam, LABELS.TO_TEAM);
        addPair(dailyRevenue, pool.pair, toBurn, LABELS.TO_BURN);
        addPair(dailyHoldersRevenue, pool.pair, toBurn, LABELS.TO_BURN);
        addPair(dailyRevenue, pool.pair, toStakers, LABELS.TO_STAKERS);
        addPair(dailyHoldersRevenue, pool.pair, toStakers, LABELS.TO_STAKERS);
      } else if (account === pool.coin) {
        addPair(dailySupplySideRevenue, pool.pair, part, LABELS.TO_HOLDERS);
      } else {
        addPair(dailySupplySideRevenue, pool.pair, part, LABELS.TO_CREATORS);
      }
    }
  };

  // KalosBuyBurn's own buys and the $KALOS trades of Kalos's own wallets, read only when a $KALOS pool has a fee in the window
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
    // anti-snipe surcharge: on a buy while the coin's anti-snipe fee runs, the part of the fee above the coin's own fee
    const inAntiSnipe = Boolean(log.args.buy) && pool.antiSnipeEnd > options.startTimestamp;
    const baseFee = inAntiSnipe ? await baseFeeOf(pool) : h;
    const surcharge = h > baseFee ? (fee * (h - baseFee)) / h : 0n;
    const base = fee - surcharge;
    addPair(dailyFees, pool.pair, base, LABELS.SWAP);
    addPair(dailyFees, pool.pair, surcharge, LABELS.ANTI_SNIPE);
    addPair(dailyRevenue, pool.pair, toKalos, LABELS.TO_KALOS_VAULT);
    addPair(dailyProtocolRevenue, pool.pair, toKalos, LABELS.TO_KALOS_VAULT);
    await bookRecipients(pool, fee - toKalos);
  }

  for (const log of harvests) {
    const pool = pools[lower(log.args.id)];
    const amount = BigInt(log.args.pairAmount);
    addPair(dailyFees, pool.pair, amount, LABELS.SEED_LP);
    await bookRecipients(pool, amount);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Trading fees paid on Kalos Launch pools: each coin's fee (1% to 10%), the anti-snipe fee on early buys, and the LP fees earned by each coin's locked launch liquidity.",
  UserFees: "Trading fees, anti-snipe fees and locked-liquidity LP fees paid by traders on Kalos Launch pools.",
  Revenue: "Kalos's 0.4% of every trade, plus all fees of the $KALOS pools beyond that 0.4%.",
  ProtocolRevenue: "Kalos's 0.4% of every trade, plus 37.5% of the other $KALOS pool fees, sent to the Kalos team vault.",
  HoldersRevenue: "62.5% of the $KALOS pool fees beyond Kalos's 0.4%, used to buy back $KALOS: half is burned and half goes to $KALOS stakers.",
  SupplySideRevenue: "Fees of the other launched coins beyond Kalos's 0.4%, paid to each coin's creator wallets or to its holders.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.SWAP]: "Each coin's own fee (1% to 10%) on every trade.",
    [LABELS.ANTI_SNIPE]: "Extra fee on buys in a coin's first minutes, falling from up to 99% to the coin's fee within 30 minutes.",
    [LABELS.SEED_LP]: "LP fees earned by a coin's locked launch liquidity, pair side only (the coin side is burned).",
  },
  UserFees: {
    [LABELS.SWAP]: "Each coin's own fee (1% to 10%) on every trade.",
    [LABELS.ANTI_SNIPE]: "Extra fee on buys in a coin's first minutes.",
    [LABELS.SEED_LP]: "LP fees earned by a coin's locked launch liquidity, pair side only.",
  },
  Revenue: {
    [LABELS.TO_KALOS_VAULT]: "Kalos's 0.4% of every trade, sent to its fee vault on each chain.",
    [LABELS.TO_TEAM]: "37.5% of the $KALOS pool fees beyond the 0.4%, sent to the Kalos team vault.",
    [LABELS.TO_BURN]: "31.25% of the $KALOS pool fees beyond the 0.4%, used to buy back and burn $KALOS.",
    [LABELS.TO_STAKERS]: "31.25% of the $KALOS pool fees beyond the 0.4%, used to buy back $KALOS for stakers.",
  },
  ProtocolRevenue: {
    [LABELS.TO_KALOS_VAULT]: "Kalos's 0.4% of every trade, sent to its fee vault on each chain.",
    [LABELS.TO_TEAM]: "37.5% of the $KALOS pool fees beyond the 0.4%, sent to the Kalos team vault.",
  },
  HoldersRevenue: {
    [LABELS.TO_BURN]: "31.25% of the $KALOS pool fees beyond the 0.4%, used to buy back and burn $KALOS.",
    [LABELS.TO_STAKERS]: "31.25% of the $KALOS pool fees beyond the 0.4%, used to buy back $KALOS for stakers.",
  },
  SupplySideRevenue: {
    [LABELS.TO_CREATORS]: "Fees beyond Kalos's 0.4%, paid to a launched coin's creator or the wallets it named.",
    [LABELS.TO_HOLDERS]: "Fees beyond Kalos's 0.4% on holder-reward coins, paid to that coin's holders.",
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
