import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { eventTopic, padAddress } from "../../helpers/kalos";

// Kalos Launch (https://m.kalos.fun): Kalos's multi-chain token launchpad. Every coin launched on it trades in its
// own Uniswap v4 pool (coin vs the chain's native coin or USDC) behind the KalosLaunchHook, at the same address on every
// chain. Only a launch factory the hook's owner allows can create a pool with it: the hook initializes the pool, adds the
// coin's chain share as one locked position it owns (never removed), and emits PoolCreated, so every pool it created is a
// Kalos Launch pool and no pool is hardcoded. The pools sit in Uniswap v4's PoolManager, which dexs/uniswap-v4 also tracks:
// hence doublecounted. Contracts: https://www.kalos.fun/learn/contracts ; hook source: https://github.com/fugakux/kalos-launch-hook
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
// are owner-set: they are replayed from the contracts' own events (RoutesSet, BurnBpsSet; each constructor emits one) up to
// each fee, so a refill reproduces the split in force then. KalosBuyBurn's own buys, and the $KALOS trades of Kalos's own
// wallets (the one that launched $KALOS and the arbitrage bot), are Kalos trading with itself: not volume or fees.
const HOOK = "0x9Ab821DF794d93F985bbA88691684EC4234B65CF"; // KalosLaunchHook (CreateX CREATE3, same address on every chain)
const FEE_ROUTER = "0x4CB15E69956eaad76E17bBD99859912859f518b4"; // KalosFeeRouter ($KALOS pools' recipient, same address everywhere)
const BUY_BURN = "0xc8289C397152f6cC1e9bEA91A5e58A5b2d898230"; // KalosBuyBurn (same address everywhere)
const KALOS = "0xE792555c82f3992D33311C6F81aC27d6F0B44384"; // $KALOS (same address everywhere)
// Kalos's own wallets that trade $KALOS. They trade through the launch factory or Kalos's UniversalRouter like any user, so
// their swaps are found by the $KALOS they pay in or take out, not by the Swap's sender.
const KALOS_TRADERS = [
  "0x766Bd2f1De865c6909456d797589de93288dC926", // launched $KALOS and made its launch buy (Elysium, 2026-12-09)
  "0x00DAeFF28CDdA6B4eEA26C0562f6e2c5ce130806", // the cross-chain arbitrage bot (same address everywhere)
];
const NATIVE = "0x0000000000000000000000000000000000000000";
const BPS = 10_000n;

// poolManager: Uniswap's own v4 PoolManager on that chain, from Uniswap's v4 deployments list (DefiLlama's uniswap-v4
// adapters use the same addresses).
// hookFromBlock: at or just before the hook's deployment on that chain (its constructor's OwnershipTransferred log),
// 2026-12-06; the first pools were created on 2026-12-07 (06:42 UTC on Elysium, Base and Robinhood, 06:43 on HyperEVM,
// 22:04 on BSC).
const chainConfig: Record<string, { poolManager: string; hookFromBlock: number; start: string }> = {
  [CHAIN.ELYSIUM]: { poolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1", hookFromBlock: 18426286, start: "2026-12-07" },
  [CHAIN.BASE]: { poolManager: "0x498581fF718922c3f8e6A244956aF099B2652b2b", hookFromBlock: 66810843, start: "2026-12-07" },
  [CHAIN.ROBINHOOD]: { poolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951", hookFromBlock: 131375050, start: "2026-12-07" },
  [CHAIN.BSC]: { poolManager: "0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF", hookFromBlock: 137745959, start: "2026-12-07" },
  [CHAIN.HYPERLIQUID]: { poolManager: "0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F", hookFromBlock: 53167292, start: "2026-12-07" },
};

const POOL_CREATED = "event PoolCreated(bytes32 indexed id, address indexed coin, address indexed factory, address pair, uint160 sqrtPriceX96, uint8 tier, uint24 fee, uint24 protocolFee, uint24 antiSnipeFee, uint16 antiSnipeSeconds, address[] recipients, uint16[] shares)";
// one per swap that paid a fee: feePips = h, the hook's fee in pips on this swap (the anti-snipe fee on an early buy; less the
// LP fee past the LP line), amount = the whole hook fee in the pair, protocolAmount = Kalos's part of it
const FEE_TAKEN = "event FeeTaken(bytes32 indexed id, bool buy, uint24 feePips, uint256 amount, uint256 protocolAmount)";
const SEED_HARVESTED = "event SeedHarvested(bytes32 indexed id, uint256 pairAmount, uint256 coinBurned)";
const RECIPIENT_CHANGED = "event RecipientChanged(bytes32 indexed id, uint256 indexed slot, address indexed previous, address next)";
const FEE_LOWERED = "event FeeLowered(bytes32 indexed id, uint24 fee)";
const LP_FEE_ACTIVATED = "event LpFeeActivated(bytes32 indexed id, uint24 lpFee, uint32 heldSeconds)";
const SWAP = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
// KalosFeeRouter: its two routes and the treasury's share in bps; KalosBuyBurn: the share of every buy it burns, in bps
const ROUTES_SET = "event RoutesSet(address indexed treasury, address indexed buyBurn, uint16 treasuryBps)";
const BURN_BPS_SET = "event BurnBpsSet(uint16 burnBps)";
const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
const SWAP_TOPIC = eventTopic(SWAP);
const TRANSFER_TOPIC = eventTopic(TRANSFER);
const POOLS_PER_CALL = 100;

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
const abs = (v: bigint) => (v < 0n ? -v : v);
// a log's place in the chain, for replaying state changes in order
const pos = (log: any) => BigInt(log.blockNumber) * 1_000_000n + BigInt(log.logIndex);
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
  pairIs0: boolean;
  fee: bigint; // the coin's fee at launch, in pips
  slots: { account: string; share: bigint }[];
  feeChanges: { pos: bigint; fee: bigint }[]; // FeeLowered, in order
  lpOn: { pos: bigint; lpFee: bigint } | null; // LpFeeActivated
  recipientChanges: { pos: bigint; slot: number; next: string }[]; // RecipientChanged, in order
};

const fetch = async (options: FetchOptions) => {
  const { poolManager, hookFromBlock } = chainConfig[options.chain];
  const dailyVolume = options.createBalances();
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

  // ---- every Kalos Launch pool up to the window's end, and its terms (the hook's own config logs, cached) ----
  const toBlock = await options.getToBlock();
  const configLogs = (eventAbi: string, onlyArgs = false) =>
    options.getLogs({ target: HOOK, eventAbi, fromBlock: hookFromBlock, toBlock, cacheInCloud: true, onlyArgs });
  const pools: Record<string, Pool> = {};
  for (const log of await configLogs(POOL_CREATED, true)) {
    const coin = lower(log.coin);
    const pair = lower(log.pair);
    pools[lower(log.id)] = {
      coin,
      pair,
      pairIs0: BigInt(pair) < BigInt(coin), // v4 orders a pool's currencies by address; native (0x0) is always currency0
      fee: BigInt(log.fee),
      slots: log.recipients.map((account: string, i: number) => ({ account: lower(account), share: BigInt(log.shares[i]) })),
      feeChanges: [],
      lpOn: null,
      recipientChanges: [],
    };
  }
  const poolOf = (id: any) => {
    const pool = pools[lower(id)];
    if (!pool) throw new Error(`kalos-launch: pool ${id} has no PoolCreated log`);
    return pool;
  };
  for (const log of await configLogs(FEE_LOWERED)) poolOf(log.args.id).feeChanges.push({ pos: pos(log), fee: BigInt(log.args.fee) });
  for (const log of await configLogs(LP_FEE_ACTIVATED)) poolOf(log.args.id).lpOn = { pos: pos(log), lpFee: BigInt(log.args.lpFee) };
  for (const log of await configLogs(RECIPIENT_CHANGED)) poolOf(log.args.id).recipientChanges.push({ pos: pos(log), slot: Number(log.args.slot), next: lower(log.args.next) });
  Object.values(pools).forEach((pool) => {
    pool.feeChanges.sort((a, b) => (a.pos < b.pos ? -1 : 1));
    pool.recipientChanges.sort((a, b) => (a.pos < b.pos ? -1 : 1));
  });

  // The hook's fee in pips at a point, without the anti-snipe surcharge: the coin's fee then, less the LP fee once on.
  const baseHookFee = (pool: Pool, at: bigint) => {
    let fee = pool.fee;
    for (const change of pool.feeChanges) if (change.pos < at) fee = change.fee;
    return pool.lpOn && pool.lpOn.pos < at ? fee - pool.lpOn.lpFee : fee;
  };
  const recipientsAt = (pool: Pool, at: bigint) => {
    const slots = pool.slots.map((slot) => ({ ...slot }));
    for (const change of pool.recipientChanges) if (change.pos < at) slots[change.slot].account = change.next;
    return slots;
  };

  // ---- the $KALOS route in force at a fee: the router's and KalosBuyBurn's own setting logs, replayed in order (read only
  // when a $KALOS fee is in the window; both are deployed after the hook, so its block bounds the scan) ----
  let routeLogs: { routes: any[]; burns: any[] } | undefined;
  const routeAt = async (at: bigint) => {
    routeLogs ??= {
      routes: await options.getLogs({ target: FEE_ROUTER, eventAbi: ROUTES_SET, fromBlock: hookFromBlock, toBlock, cacheInCloud: true, onlyArgs: false }),
      burns: await options.getLogs({ target: BUY_BURN, eventAbi: BURN_BPS_SET, fromBlock: hookFromBlock, toBlock, cacheInCloud: true, onlyArgs: false }),
    };
    const last = (logs: any[]) => logs.filter((log) => pos(log) < at).sort((a, b) => (pos(a) < pos(b) ? -1 : 1)).pop();
    const routes = last(routeLogs.routes);
    const burn = last(routeLogs.burns);
    if (!routes || !burn) throw new Error(`kalos-launch: no fee router or KalosBuyBurn settings before a $KALOS fee on ${options.chain}`);
    if (lower(routes.args.buyBurn) !== lower(BUY_BURN)) throw new Error(`kalos-launch: the fee router routes to ${routes.args.buyBurn}, not KalosBuyBurn; review the revenue split`);
    const treasuryBps = BigInt(routes.args.treasuryBps);
    const burnBps = BigInt(burn.args.burnBps);
    if (treasuryBps > BPS || burnBps > BPS) throw new Error("kalos-launch: route shares over 100%");
    return { treasuryBps, burnBps };
  };

  // The recipients' part of a fee: split over the pool's slots by share (the last slot takes the rounding), each slot booked
  // by who holds it: the KalosFeeRouter (Kalos: team vault, buyback and burn, stakers), the coin itself (its holders), or a
  // creator wallet.
  const bookRecipients = async (pool: Pool, at: bigint, amount: bigint, source: Source) => {
    if (amount <= 0n) return;
    const slots = recipientsAt(pool, at);
    let left = amount;
    for (let i = 0; i < slots.length; i++) {
      const part = i === slots.length - 1 ? left : (amount * slots[i].share) / BPS;
      left -= part;
      if (part === 0n) continue;
      const account = slots[i].account;
      if (account === lower(FEE_ROUTER)) {
        const { treasuryBps, burnBps } = await routeAt(at);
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

  // ---- the window's fees, and the swaps they belong to ----
  const feeLogs = dedupe(await options.getLogs({ target: HOOK, eventAbi: FEE_TAKEN, onlyArgs: false }));
  const ids = [...new Set(feeLogs.map((log: any) => lower(log.args.id)))];
  ids.forEach(poolOf);
  const swapLogs: any[] = [];
  for (let i = 0; i < ids.length; i += POOLS_PER_CALL)
    swapLogs.push(...(await options.getLogs({ target: poolManager, eventAbi: SWAP, topics: [SWAP_TOPIC, ids.slice(i, i + POOLS_PER_CALL)] as any, onlyArgs: false })));
  const swaps = dedupe(swapLogs);

  // transactions in which one of Kalos's own trading wallets paid in or took out $KALOS: their $KALOS swaps are left out
  // (read only when a $KALOS swap is in the window)
  const kalosTraderTxs = new Set<string>();
  if (swaps.some((log: any) => poolOf(log.args.id).coin === lower(KALOS)))
    for (const trader of KALOS_TRADERS)
      for (const topics of [[TRANSFER_TOPIC, padAddress(trader)], [TRANSFER_TOPIC, null, padAddress(trader)]])
        for (const log of await options.getLogs({ target: KALOS, eventAbi: TRANSFER, topics: topics as any, onlyArgs: false }))
          kalosTraderTxs.add(lower(log.transactionHash));

  // Each swap emits the PoolManager's Swap, then the hook's FeeTaken (afterSwap) in the same transaction: pair them in log
  // order per transaction and pool. A Swap's amounts are the swapper's: negative is paid in, so a buy pays the pair in.
  const byTxPool: Record<string, any[]> = {};
  const txPool = (log: any, id: any) => `${lower(log.transactionHash)}-${lower(id)}`;
  swaps.forEach((log: any) => (byTxPool[txPool(log, log.args.id)] ??= []).push({ kind: "swap", log }));
  feeLogs.forEach((log: any) => (byTxPool[txPool(log, log.args.id)] ??= []).push({ kind: "fee", log }));
  for (const [key, items] of Object.entries(byTxPool)) {
    items.sort((a, b) => Number(a.log.logIndex) - Number(b.log.logIndex));
    let open: any = null; // the swap waiting for its FeeTaken
    const settle = async (swap: any, feeLog: any) => {
      const pool = poolOf(swap.args.id);
      // KalosBuyBurn's own $KALOS buys (it swaps through its own PoolManager unlock) are not volume or fees
      if (lower(swap.args.sender) === lower(BUY_BURN)) return;
      // nor are the $KALOS trades of Kalos's own wallets
      if (pool.coin === lower(KALOS) && kalosTraderTxs.has(lower(swap.transactionHash))) return;
      const pairAmount = BigInt(pool.pairIs0 ? swap.args.amount0 : swap.args.amount1);
      const buy = pairAmount < 0n;
      const fee = feeLog ? BigInt(feeLog.args.amount) : 0n;
      if (feeLog && Boolean(feeLog.args.buy) !== buy) throw new Error(`kalos-launch: Swap and FeeTaken disagree on direction in ${key}`);
      // volume in the pair, gross of the hook fee: on a buy the pool gets the input less the fee (or the trader pays the fee on
      // top), so the fee is added back; on a sell the pool pays out the whole and the hook takes its fee from that
      addPair(dailyVolume, pool.pair, abs(pairAmount) + (buy ? fee : 0n));
      if (!feeLog) return;
      const at = pos(feeLog);
      const h = BigInt(feeLog.args.feePips);
      const toKalos = BigInt(feeLog.args.protocolAmount);
      // the anti-snipe surcharge: the part of the fee above the coin's own fee (0 outside a coin's anti-snipe window)
      const h0 = baseHookFee(pool, at);
      const surcharge = h > h0 ? (fee * (h - h0)) / h : 0n;
      const base = fee - surcharge;
      addPair(dailyFees, pool.pair, base, LABELS.SWAP);
      addPair(dailyFees, pool.pair, surcharge, LABELS.ANTI_SNIPE);
      // Kalos's 0.4% of the trade, to Kalos's fee vault on this chain; the rest is the coin's recipients'
      addPair(dailyRevenue, pool.pair, toKalos, LABELS.SWAP_TO_KALOS_VAULT);
      addPair(dailyProtocolRevenue, pool.pair, toKalos, LABELS.SWAP_TO_KALOS_VAULT);
      await bookRecipients(pool, at, base - toKalos, "SWAP");
      await bookRecipients(pool, at, surcharge, "ANTI_SNIPE");
    };
    for (const item of items) {
      if (item.kind === "swap") {
        if (open) await settle(open, null); // a swap whose fee rounded to nothing emits no FeeTaken
        open = item.log;
      } else {
        if (!open) throw new Error(`kalos-launch: FeeTaken with no Swap before it in ${key}`);
        await settle(open, item.log);
        open = null;
      }
    }
    if (open) await settle(open, null);
  }

  // ---- the locked position's LP fees: the pair side, booked to the coin's recipients when the hook harvests them ----
  // (the coin side is burned in the launched coin and is not counted)
  const harvests = dedupe(await options.getLogs({ target: HOOK, eventAbi: SEED_HARVESTED, onlyArgs: false }));
  for (const log of harvests) {
    const pool = poolOf(log.args.id);
    const amount = BigInt(log.args.pairAmount);
    addPair(dailyFees, pool.pair, amount, LABELS.SEED_LP);
    await bookRecipients(pool, pos(log), amount, "SEED_LP");
  }

  return {
    dailyVolume,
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
  Volume: "Value of trades in Kalos Launch pools (the Uniswap v4 pools of coins launched on Kalos Launch), measured in each pool's pair asset (the chain's native coin or USDC) before the trading fee. Excludes $KALOS buybacks made by Kalos's buyback contract and $KALOS trades made by Kalos's own wallets (the one that launched $KALOS and its arbitrage bot). The pools sit in Uniswap v4's PoolManager, so Uniswap v4 counts this volume too.",
  Fees: "Trading fees charged by the Kalos Launch hook on every launch-pool trade, in the pair asset: the coin's fee (1% to 10%, 2% on $KALOS), the higher anti-snipe fee a coin may charge on buys in its first minutes (up to 30), and the pair-asset LP fees earned by a coin's locked launch liquidity once its price passes the LP line. Excludes LP fees earned by outside liquidity providers and the coin-side LP fees of the locked liquidity, which are burned.",
  UserFees: "Trading fees, anti-snipe fees and locked-liquidity LP fees paid by traders in Kalos Launch pools.",
  Revenue: `Kalos's 0.4% of every launch-pool trade, sent to Kalos's fee vault on each chain, plus every other fee of the $KALOS pools: ${ROUTE}.`,
  ProtocolRevenue: "Kalos's 0.4% of every launch-pool trade, sent to Kalos's fee vault on each chain, plus 37.5% of the other fees of the $KALOS pools, sent to the Kalos team vault.",
  HoldersRevenue: "62.5% of the $KALOS pools' fees beyond Kalos's 0.4%, sent to KalosBuyBurn to buy back $KALOS: half of what it buys is burned and half is paid to $KALOS stakers (stKALOS). Counted when the fees are charged.",
  SupplySideRevenue: "The part of every launch-pool trading fee, anti-snipe fee and locked-liquidity LP fee that goes to each launched coin's fee recipients: its creator or the wallets it named, or, for holder-reward coins, that coin's holders. The $KALOS pools' share goes to Kalos and is counted as revenue.",
};

const KALOS_ROUTER_SPLIT = "Split by the KalosFeeRouter (treasuryBps, 37.5%) and KalosBuyBurn (burnBps, 50% of the rest), replayed from their own setting events.";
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
