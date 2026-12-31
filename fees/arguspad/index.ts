import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Argus (argus.world): tax-token launchpad on Arc. Launches trade in a Uniswap pool with permanently
// locked liquidity from the first block, so there is no bonding curve.

// Uniswap v4 Portals P3..P7: every Portal in the deployer's CREATE history that carried a launch.
const PORTALS = [
  "0xb021be536808f551b31789422fd28a6c9c6e97da", // P7, 139675 launches
  "0xa5628a11c412596e1f63b75a2c0284f843c549d6", // P6, 323
  "0x07a688a001f416cc433c68ff56aa26bc5131cc6e", // P5, 1
  "0xa36c443a797771df82533b8b4a86f0affd970862", // P4, 22
  "0x7a17ab0106c46c0be30623f3eb7f299cc0058338", // P3, 1
];
const PORTAL_SET = new Set(PORTALS);

// The record widened across Portals; a narrower ABI would misread a wider record without reverting.
const LAUNCH_ABI: Record<string, string> = {
  "0xb021be536808f551b31789422fd28a6c9c6e97da": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond, address quoteAsset)",
  "0xa5628a11c412596e1f63b75a2c0284f843c549d6": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond, address quoteAsset)",
  "0x07a688a001f416cc433c68ff56aa26bc5131cc6e": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond)",
  "0xa36c443a797771df82533b8b4a86f0affd970862": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond)",
  "0x7a17ab0106c46c0be30623f3eb7f299cc0058338": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId)",
};

// ArgusV5Portal, same deployer as P3..P7: every fee is in the quote asset and the pool fee is zero.
const PORTAL_8 = "0xeed7559b8a6abf64427dc41cb5cc6400109c5d93";
const PORTAL_8_LAUNCH_ABI = "function launches(address token) view returns (address hook, address escrow, address locker, uint256 positionId, int24 tickStart, int24 tickBond, bool tokenIsToken0)";
const QUOTE_FEE_TAKEN = "event QuoteFeeTaken(uint256 bucketFee, uint256 surcharge, bool exactInput, bool isBuy)";
const QUOTE_ACCRUED = "event QuoteAccrued(uint256 quoteAmount, uint256 reclassifiedRaw)";
// ArgusV5TaxHook.BASE_FEE_BPS
const PORTAL_8_BASE_FEE_BPS = 100n;

// ArgusV6Portal (verified on Sourcify). In FeeBooked, fee is the launch's own tax, surcharge the opening
// anti-snipe tax and reclassified the dividends no eligible holder could receive.
const PORTAL_9 = "0x4b3e00d773bf865804acdb956afb5993285d50eb";
const PORTAL_9_LAUNCH_ABI = "function launches(address token) view returns (address hook, address escrow, address locker, address quote, bytes32 poolId, uint256 positionId, int24 tickStart, int24 tickBond, bool tokenIsToken0)";
const FEE_BOOKED = "event FeeBooked(bytes32 indexed poolId, bool isBuy, bool exactInput, uint256 fee, uint256 toEscrow, uint256 toRouter, uint256 reclassified, uint256 surcharge)";
const PORTAL_9_LAUNCHED = "event Launched(address indexed token, address indexed creator, address indexed quote, bytes32 poolId, address hook, address escrow, address locker, uint256 positionId, uint8 payoutMode, bytes32 payoutHash, bytes32 identityKey, uint16 buyTax, uint16 sellTax, uint16[4] alloc, uint16 treasuryBps, int24 tickStart, int24 tickBond, uint256 quotePriceUsd, uint256 launchFee, address launcher)";
const ALLOC = "function alloc() view returns (uint16[4])";

// Retired Uniswap v3 Portals, skipped in windows that end before their deploy block.
const V3_PORTALS = [
  { address: "0xbed9880a0ba12722ba4b8791c0b6f8c74338246c", deployBlock: 19056397 }, // 57 launches
  { address: "0x0f1c7cb26d6cd36bd4189e41947658b39437587a", deployBlock: 18817867 }, // 2 launches, ARGUS among them
];
const V3_GET_TOKENS = "function getTokens(uint256 offset, uint256 limit) view returns (address[])";
const V3_LAUNCH_ABI = "function launches(address) view returns (address creator, int24 tickStart, int24 tickBond, bool tokenIsToken0, bool bonded, address pool, address processor, address tracker, address locker, uint256 positionId)";
// argusFeeBps() on the tax processor and treasuryBps() on the fee locker, the same on all 59 launches.
// The creator gets the rest.
const V3_TAX_TREASURY_BPS = 100n;
const V3_LP_TREASURY_BPS = 1000n;
const SWAPPED_BACK = "event SwappedBack(uint256 soldTokens, uint256 proceedsNative18, address indexed caller, uint256 bounty)";
const FEES_COLLECTED = "event FeesCollected(address indexed caller, uint256 amount0, uint256 amount1)";
// Arc's native USDC has 18 decimals, its ERC-20 view at the USDC address has 6.
const NATIVE_TO_USDC = 10n ** 12n;
const USDC = ADDRESSES.arc.USDC.toLowerCase();
const ARGUS = "0xece5ca8bf9220718e5727754026757512212cb3c";
// ARGUS's creator and buybackWallet() on the fee router 0x333647667416C70bBA4b251D015124a0582000f9.
const BUYBACK_WALLET = "0x7d613c6316ede9d257f3bf512777cb4ea4a6bee4";

const TAX_TAKEN = "event TaxTaken(address indexed currency, uint256 amount, bool exactInput, bool zeroForOne)";
const SNIPE_TAX_APPLIED = "event SnipeTaxApplied(uint256 snipeBps, uint256 secondsElapsed, uint256 amount)";
const FORWARDED = "event Forwarded(address indexed currency, uint256 amount)";
const NETTED = "event Netted(bool sellingToken, uint256 amountIn, uint256 amountOut, uint160 sqrtPriceX96, bool capped)";
const PRINCIPAL_PARKED = "event PrincipalParked(uint256 quoteUsdc6, uint256 tokenAmount18)";

const PORTAL_OF = "address:portal";
const TOKEN_OF = "address:token";
const QUOTE_ASSET_OF = "address:quoteAsset";
const TREASURY_BPS = "uint256:treasuryBps";
const CREATOR_BPS = "uint256:creatorBps";
const BURN_BPS = "uint256:burnBps";
const DIVIDEND_BPS = "uint256:dividendBps";
const LIQUIDITY_BPS = "uint256:liquidityBps";
const LOCK_BPS = "uint256:lockBps";
const BUY_TAX_BPS = "uint256:buyTaxBps";
const SELL_TAX_BPS = "uint256:sellTaxBps";

const BPS = 10000n;

const SWAP_TAX = "Swap Tax";
const BASE_SWAP_FEE = METRIC.SWAP_FEES;
const SNIPE_TAX = "Snipe Tax";
const TAX_TO_TREASURY = "Swap Fees to Treasury";
const FEES_TO_CREATORS = METRIC.CREATOR_FEES;
const ARGUS_BUYBACKS = METRIC.TOKEN_BUY_BACK;
const FEES_TO_HOLDERS = "Launched Token Holder Dividends";
const FEES_TO_LOCKED_LIQUIDITY = "Fees Compounded Into Locked Liquidity";
const FEES_TO_LAUNCHED_TOKEN_BURN = "Launched Token Buy and Burn";
const FEES_TO_LAUNCHED_TOKEN_LOCK = "Launched Token Buy and Lock";
const LAUNCH_FEES = "Launch Fees";
const ARGUS_BURNED = "ARGUS Burned From Fees";
const SWAPBACK_BOUNTY = "Swap-Back Bounties";

type Tally = Record<string, bigint>;
const bump = (t: Tally, asset: string, amount: bigint) => { t[asset] = (t[asset] ?? 0n) + amount };
const lower = (value: any) => String(value).toLowerCase();
const emitter = (log: any) => lower(log.address);
const txEmitter = (log: any) => `${lower(log.transactionHash)}:${emitter(log)}`;
const ZERO = ADDRESSES.null;

type Launch = {
  token: string,
  quote: string,
  locker: string,
  sellTaxBps: bigint,
  treasuryBps: bigint,
  creatorBps: bigint,
  burnBps: bigint,
  dividendBps: bigint,
  liquidityBps: bigint,
}

type Topology = {
  hooks: Map<string, Launch>,
  lockers: Map<string, Launch>,
  splitters: Map<string, Launch>,
}

// Forks on Arc emit byte-identical events, so an emitter counts only if its Portal's own launches(token)
// names it. The same check applies to Portal 8 and Portal 9 below.
async function getTopology(options: FetchOptions, emitters: string[]): Promise<Topology> {
  const topology: Topology = { hooks: new Map(), lockers: new Map(), splitters: new Map() };
  if (!emitters.length) return topology;

  const claimedPortal = await options.api.multiCall({ abi: PORTAL_OF, calls: emitters, permitFailure: true });
  const candidates = emitters.filter((_, i) => claimedPortal[i] && PORTAL_SET.has(lower(claimedPortal[i])));
  if (!candidates.length) return topology;

  const claimedToken = await options.api.multiCall({ abi: TOKEN_OF, calls: candidates, permitFailure: true });
  const portalOf = new Map<string, string>();
  const tokenOf = new Map<string, string>();
  emitters.forEach((e, i) => { if (claimedPortal[i]) portalOf.set(e, lower(claimedPortal[i])); });
  candidates.forEach((e, i) => { if (claimedToken[i]) tokenOf.set(e, lower(claimedToken[i])); });

  const pairs = [...new Set(candidates
    .filter(e => tokenOf.has(e))
    .map(e => `${portalOf.get(e)}:${tokenOf.get(e)}`))]
    .map(k => { const [portal, token] = k.split(":"); return { portal, token } });

  const byPortal = new Map<string, string[]>();
  for (const { portal, token } of pairs) {
    if (!byPortal.has(portal)) byPortal.set(portal, []);
    byPortal.get(portal)!.push(token);
  }

  type Registered = { token: string, locker: string, hook: string, splitter: string, sellTaxBps: bigint };
  const registered = new Map<string, Registered>();
  for (const [portal, tokens] of byPortal) {
    const records = await options.api.multiCall({
      abi: LAUNCH_ABI[portal],
      target: portal,
      calls: tokens,
      permitFailure: true,
    });
    records.forEach((record: any, i: number) => {
      if (!record || lower(record.locker) === ZERO) return;
      registered.set(tokens[i], {
        token: tokens[i],
        locker: lower(record.locker),
        hook: lower(record.hook),
        splitter: lower(record.splitter),
        sellTaxBps: BigInt(record.sellTaxBps),
      });
    });
  }
  if (!registered.size) return topology;

  const splitters = [...new Set([...registered.values()].map(r => r.splitter))];
  const [quote, treasuryBps, creatorBps, burnBps, dividendBps, liquidityBps] = await Promise.all(
    [QUOTE_ASSET_OF, TREASURY_BPS, CREATOR_BPS, BURN_BPS, DIVIDEND_BPS, LIQUIDITY_BPS]
      .map(abi => options.api.multiCall({ abi, calls: splitters, permitFailure: true })));

  const configOf = new Map<string, any>();
  splitters.forEach((splitter, i) => {
    if (quote[i] == null || treasuryBps[i] == null) return;
    configOf.set(splitter, {
      quote: lower(quote[i]),
      treasuryBps: BigInt(treasuryBps[i]),
      creatorBps: BigInt(creatorBps[i] ?? 0),
      burnBps: BigInt(burnBps[i] ?? 0),
      dividendBps: BigInt(dividendBps[i] ?? 0),
      liquidityBps: BigInt(liquidityBps[i] ?? 0),
    });
  });

  for (const r of registered.values()) {
    const config = configOf.get(r.splitter);
    if (!config) continue;
    const launch: Launch = { token: r.token, locker: r.locker, sellTaxBps: r.sellTaxBps, ...config };
    topology.hooks.set(r.hook, launch);
    topology.lockers.set(r.locker, launch);
    topology.splitters.set(r.splitter, launch);
  }
  return topology;
}

type Portal8Launch = {
  token: string,
  quote: string,
  buyTaxBps: bigint,
  sellTaxBps: bigint,
  treasuryBps: bigint,
  creatorBps: bigint,
  burnBps: bigint,
  dividendBps: bigint,
  liquidityBps: bigint,
  lockBps: bigint,
}

async function getPortal8Topology(options: FetchOptions, emitters: string[]) {
  const hooks = new Map<string, Portal8Launch>();
  const tokens = new Map<string, Portal8Launch>();
  if (!emitters.length) return { hooks, tokens };

  const claimedPortal = await options.api.multiCall({ abi: PORTAL_OF, calls: emitters, permitFailure: true });
  const candidates = emitters.filter((_, i) => claimedPortal[i] && lower(claimedPortal[i]) === PORTAL_8);
  if (!candidates.length) return { hooks, tokens };

  const claimedToken = await options.api.multiCall({ abi: TOKEN_OF, calls: candidates, permitFailure: true });
  const claimed = candidates.map((hook, i) => ({ hook, token: claimedToken[i] ? lower(claimedToken[i]) : null }))
    .filter((c): c is { hook: string, token: string } => c.token !== null);
  if (!claimed.length) return { hooks, tokens };

  const records = await options.api.multiCall({ abi: PORTAL_8_LAUNCH_ABI, target: PORTAL_8, calls: claimed.map(c => c.token), permitFailure: true });
  const registered = claimed
    .map((c, i) => ({ ...c, escrow: records[i] ? lower(records[i].escrow) : ZERO }))
    .filter((c, i) => records[i] && lower(records[i].hook) === c.hook && c.escrow !== ZERO);
  if (!registered.length) return { hooks, tokens };

  const hookList = registered.map(r => r.hook);
  const escrowList = registered.map(r => r.escrow);
  const [quote, buyTaxBps, sellTaxBps] = await Promise.all(
    [QUOTE_ASSET_OF, BUY_TAX_BPS, SELL_TAX_BPS].map(abi => options.api.multiCall({ abi, calls: hookList, permitFailure: true })));
  const [treasuryBps, creatorBps, burnBps, dividendBps, liquidityBps, lockBps] = await Promise.all(
    [TREASURY_BPS, CREATOR_BPS, BURN_BPS, DIVIDEND_BPS, LIQUIDITY_BPS, LOCK_BPS].map(abi => options.api.multiCall({ abi, calls: escrowList, permitFailure: true })));

  registered.forEach((r, i) => {
    if (quote[i] == null || buyTaxBps[i] == null || sellTaxBps[i] == null || treasuryBps[i] == null) return;
    const launch: Portal8Launch = {
      token: r.token,
      quote: lower(quote[i]),
      buyTaxBps: BigInt(buyTaxBps[i]),
      sellTaxBps: BigInt(sellTaxBps[i]),
      treasuryBps: BigInt(treasuryBps[i]),
      creatorBps: BigInt(creatorBps[i] ?? 0),
      burnBps: BigInt(burnBps[i] ?? 0),
      dividendBps: BigInt(dividendBps[i] ?? 0),
      liquidityBps: BigInt(liquidityBps[i] ?? 0),
      lockBps: BigInt(lockBps[i] ?? 0),
    };
    hooks.set(r.hook, launch);
    tokens.set(r.token, launch);
  });
  return { hooks, tokens };
}

type Portal9Launch = {
  token: string,
  quote: string,
  treasuryBps: bigint,
  alloc: bigint[],
}

async function getPortal9Hooks(options: FetchOptions, hookEmitters: string[]) {
  const hooks = new Map<string, Portal9Launch>();

  const claimedPortal = hookEmitters.length ? await options.api.multiCall({ abi: PORTAL_OF, calls: hookEmitters, permitFailure: true }) : [];
  const candidates = hookEmitters.filter((_, i) => claimedPortal[i] && lower(claimedPortal[i]) === PORTAL_9);
  const claimedToken = candidates.length ? await options.api.multiCall({ abi: TOKEN_OF, calls: candidates, permitFailure: true }) : [];
  const claims = candidates.map((hook, i) => ({ hook, token: claimedToken[i] ? lower(claimedToken[i]) : null }))
    .filter((c): c is { hook: string, token: string } => c.token !== null);

  if (!claims.length) return hooks;
  const records = await options.api.multiCall({ abi: PORTAL_9_LAUNCH_ABI, target: PORTAL_9, calls: claims.map(c => c.token), permitFailure: true });
  const registered = claims.map((claim, i) => ({ ...claim, record: records[i] }))
    .filter(({ hook, record }) => record && lower(record.hook) === hook);
  if (!registered.length) return hooks;

  const escrows = registered.map(({ record }) => lower(record.escrow));
  const [treasuryBps, alloc] = await Promise.all([
    options.api.multiCall({ abi: TREASURY_BPS, calls: escrows }),
    options.api.multiCall({ abi: ALLOC, calls: escrows }),
  ]);
  registered.forEach(({ hook, token, record }, i) => hooks.set(hook, {
    token,
    quote: lower(record.quote),
    treasuryBps: BigInt(treasuryBps[i]),
    alloc: alloc[i].map((bps: any) => BigInt(bps)),
  }));
  return hooks;
}

type V3Launch = { token: string, creator: string, tokenIsToken0: boolean };

async function getV3Launches(options: FetchOptions) {
  const byToken = new Map<string, V3Launch>();
  const byLocker = new Map<string, V3Launch>();
  const toBlock = await options.getToBlock();
  for (const { address, deployBlock } of V3_PORTALS) {
    if (deployBlock > toBlock) continue;
    const tokens: string[] = await options.api.call({ target: address, abi: V3_GET_TOKENS, params: [0, 1000] });
    const records = await options.api.multiCall({ target: address, abi: V3_LAUNCH_ABI, calls: tokens });
    records.forEach((record: any, i: number) => {
      const launch = { token: lower(tokens[i]), creator: lower(record.creator), tokenIsToken0: record.tokenIsToken0 };
      byToken.set(launch.token, launch);
      byLocker.set(lower(record.locker), launch);
    });
  }
  return { byToken, byLocker };
}

// Fee contracts are deployed per launch, far too many to pass as targets. Unrelated contracts can share
// a topic0 with different indexing, so logs that fail to decode are tolerated.
const getFeeLogs = (options: FetchOptions, eventAbi: string) => options.getLogs({
  noTarget: true,
  eventAbi,
  onlyArgs: false,
  entireLog: true,
  parseLog: true,
  allowParseFailure: true,
});

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const taxTakenLogs = await getFeeLogs(options, TAX_TAKEN);
  const snipeLogs = await getFeeLogs(options, SNIPE_TAX_APPLIED);
  const forwardedLogs = await getFeeLogs(options, FORWARDED);
  const nettedLogs = await getFeeLogs(options, NETTED);
  const principalParkedLogs = await getFeeLogs(options, PRINCIPAL_PARKED);

  const emitters = [...new Set([...taxTakenLogs, ...snipeLogs, ...forwardedLogs, ...nettedLogs, ...principalParkedLogs].map(emitter))];
  const topology = await getTopology(options, emitters);

  const swapTax: Tally = {};
  const selfTax: Tally = {};
  const lpFees: Tally = {};
  const principalResidue: Tally = {};
  const snipeTax: Tally = {};
  const toTreasuryAccrued: Tally = {};
  const toBurnAccrued: Tally = {};
  const toDividendsAccrued: Tally = {};
  const toLiquidityAccrued: Tally = {};
  const baseSwapFees: Tally = {};
  const toLockAccrued: Tally = {};
  const launchFees: Tally = {};
  const toArgusBuybacks: Tally = {};
  const toOperators: Tally = {};

  const launchedTokenTax: Tally = {};
  const launchedTokenLpFees: Tally = {};
  const launchedToTreasury: Tally = {};
  const launchedToBurn: Tally = {};
  const launchedToDividends: Tally = {};
  const launchedToLiquidity: Tally = {};
  const argusBurned: Tally = {};

  const accrueInto = (treasuryT: Tally, burnT: Tally, dividendT: Tally, liquidityT: Tally) =>
    (launch: Launch, asset: string, amount: bigint) => {
      const treasury = (amount * launch.treasuryBps) / BPS;
      const supply = amount - treasury;
      bump(treasuryT, asset, treasury);
      bump(burnT, asset, (supply * launch.burnBps) / BPS);
      bump(dividendT, asset, (supply * launch.dividendBps) / BPS);
      bump(liquidityT, asset, (supply * launch.liquidityBps) / BPS);
    };
  const accrue = accrueInto(toTreasuryAccrued, toBurnAccrued, toDividendsAccrued, toLiquidityAccrued);
  const accrueLaunched = accrueInto(launchedToTreasury, launchedToBurn, launchedToDividends, launchedToLiquidity);

  const taxCurrencyIn = new Map<string, string>();
  for (const log of taxTakenLogs) {
    const hook = topology.hooks.get(emitter(log));
    if (!hook) continue;
    const currency = lower(log.args.currency);
    const key = txEmitter(log);
    if (!taxCurrencyIn.has(key)) taxCurrencyIn.set(key, currency);
    const amount = BigInt(log.args.amount);
    if (currency === hook.token) { bump(launchedTokenTax, currency, amount); accrueLaunched(hook, currency, amount); continue; }
    bump(swapTax, currency, amount);
    accrue(hook, currency, amount);
  }

  for (const log of snipeLogs) {
    const hook = topology.hooks.get(emitter(log));
    if (!hook) continue;
    // SnipeTaxApplied has no currency: it is charged on the same leg as the TaxTaken in its transaction.
    const currency = taxCurrencyIn.get(txEmitter(log));
    if (currency && currency !== hook.token) bump(snipeTax, currency, BigInt(log.args.amount));
  }

  const forwardedIn = new Set<string>();
  for (const log of forwardedLogs) {
    const locker = topology.lockers.get(emitter(log));
    if (!locker) continue;
    forwardedIn.add(txEmitter(log));
    const currency = lower(log.args.currency);
    const amount = BigInt(log.args.amount);
    if (currency === locker.token) { bump(launchedTokenLpFees, currency, amount); accrueLaunched(locker, currency, amount); continue; }
    bump(lpFees, currency, amount);
    accrue(locker, currency, amount);
  }

  for (const log of nettedLogs) {
    const splitter = topology.splitters.get(emitter(log));
    if (!splitter || !log.args.sellingToken) continue;
    // The splitter's own sale pays the launch's tax back to itself, so it is not a user fee.
    const self = (BigInt(log.args.amountOut) * splitter.sellTaxBps) / BPS;
    bump(selfTax, splitter.quote, self);
    accrue(splitter, splitter.quote, -self);
  }

  for (const log of principalParkedLogs) {
    const splitter = topology.splitters.get(emitter(log));
    if (!splitter) continue;
    // Without a Forwarded in the same transaction nothing left the locker, so there is nothing to subtract.
    if (!forwardedIn.has(`${lower(log.transactionHash)}:${splitter.locker}`)) continue;
    // quoteUsdc6 is in the quote asset's own decimals despite its name.
    const residue = BigInt(log.args.quoteUsdc6);
    bump(principalResidue, splitter.quote, residue);
    accrue(splitter, splitter.quote, -residue);
  }

  const [quoteFeeLogs, quoteAccruedLogs] = await Promise.all([getFeeLogs(options, QUOTE_FEE_TAKEN), getFeeLogs(options, QUOTE_ACCRUED)]);
  const portal8 = await getPortal8Topology(options, [...new Set(quoteFeeLogs.map(emitter))]);
  type Portal8Tally = { launch: Portal8Launch, bucketFee: bigint, surcharge: bigint, reclassified: bigint };
  const portal8Fees = new Map<string, Portal8Tally>();
  for (const log of quoteFeeLogs) {
    const launch = portal8.hooks.get(emitter(log));
    if (!launch) continue;
    const bucketFee = BigInt(log.args.bucketFee);
    const surcharge = BigInt(log.args.surcharge);
    const t = portal8Fees.get(launch.token) ?? { launch, bucketFee: 0n, surcharge: 0n, reclassified: 0n };
    t.bucketFee += bucketFee;
    t.surcharge += surcharge;
    portal8Fees.set(launch.token, t);
    // bucketFee is the leg's tax and the 1% base charged as one rate.
    const legBps = log.args.isBuy ? launch.buyTaxBps : launch.sellTaxBps;
    const base = (bucketFee * PORTAL_8_BASE_FEE_BPS) / (legBps + PORTAL_8_BASE_FEE_BPS);
    bump(swapTax, launch.quote, bucketFee - base);
    bump(baseSwapFees, launch.quote, base);
    bump(snipeTax, launch.quote, surcharge);
  }
  for (const log of quoteAccruedLogs) {
    const t = portal8Fees.get(emitter(log));
    if (t) t.reclassified += BigInt(log.args.reclassifiedRaw);
  }
  for (const { launch, bucketFee, reclassified } of portal8Fees.values()) {
    const toEscrow = bucketFee - reclassified;
    const treasury = (toEscrow * launch.treasuryBps) / BPS;
    const supply = toEscrow - treasury;
    bump(toTreasuryAccrued, launch.quote, treasury + reclassified);
    bump(toBurnAccrued, launch.quote, (supply * launch.burnBps) / BPS);
    bump(toDividendsAccrued, launch.quote, (supply * launch.dividendBps) / BPS);
    bump(toLiquidityAccrued, launch.quote, (supply * launch.liquidityBps) / BPS);
    bump(toLockAccrued, launch.quote, (supply * launch.lockBps) / BPS);
  }

  const [feeBookedLogs, portal9LaunchedLogs] = await Promise.all([
    getFeeLogs(options, FEE_BOOKED),
    options.getLogs({ target: PORTAL_9, eventAbi: PORTAL_9_LAUNCHED }),
  ]);
  const portal9Hooks = await getPortal9Hooks(options, [...new Set(feeBookedLogs.map(emitter))]);
  const portal9Fees = new Map<string, { launch: Portal9Launch, fee: bigint, reclassified: bigint }>();
  for (const log of feeBookedLogs) {
    const launch = portal9Hooks.get(emitter(log));
    if (!launch) continue;
    const t = portal9Fees.get(launch.token) ?? { launch, fee: 0n, reclassified: 0n };
    t.fee += BigInt(log.args.fee);
    t.reclassified += BigInt(log.args.reclassified);
    portal9Fees.set(launch.token, t);
    bump(swapTax, launch.quote, BigInt(log.args.fee));
    bump(snipeTax, launch.quote, BigInt(log.args.surcharge));
  }
  for (const { launch, fee, reclassified } of portal9Fees.values()) {
    const treasury = (fee * launch.treasuryBps) / BPS;
    const remainder = fee - treasury;
    const [, burn, dividends, liquidity] = launch.alloc.map(bps => (remainder * bps) / BPS);
    // reclassified can include rounding dust from earlier windows.
    const undeliverable = reclassified < dividends ? reclassified : dividends;
    bump(toTreasuryAccrued, launch.quote, treasury + undeliverable);
    bump(toBurnAccrued, launch.quote, burn);
    bump(toDividendsAccrued, launch.quote, dividends - undeliverable);
    bump(toLiquidityAccrued, launch.quote, liquidity);
  }
  for (const log of portal9LaunchedLogs) bump(launchFees, USDC, BigInt(log.launchFee));

  const [swappedBackLogs, feesCollectedLogs] = await Promise.all([getFeeLogs(options, SWAPPED_BACK), getFeeLogs(options, FEES_COLLECTED)]);
  if (swappedBackLogs.length || feesCollectedLogs.length) {
    const v3Launches = await getV3Launches(options);
    for (const log of swappedBackLogs) {
      const launch = v3Launches.byToken.get(emitter(log));
      if (!launch) continue;
      const proceeds = BigInt(log.args.proceedsNative18) / NATIVE_TO_USDC;
      const bounty = BigInt(log.args.bounty) / NATIVE_TO_USDC;
      const treasury = ((proceeds - bounty) * V3_TAX_TREASURY_BPS) / BPS;
      bump(swapTax, USDC, proceeds);
      bump(toOperators, USDC, bounty);
      bump(toTreasuryAccrued, USDC, treasury);
      if (launch.creator === BUYBACK_WALLET) bump(toArgusBuybacks, USDC, proceeds - bounty - treasury);
    }
    for (const log of feesCollectedLogs) {
      const launch = v3Launches.byLocker.get(emitter(log));
      if (!launch) continue;
      const amounts = [BigInt(log.args.amount0), BigInt(log.args.amount1)];
      const [tokenSide, quoteSide] = launch.tokenIsToken0 ? amounts : amounts.reverse();
      const treasury = (quoteSide * V3_LP_TREASURY_BPS) / BPS;
      bump(lpFees, USDC, quoteSide);
      bump(toTreasuryAccrued, USDC, treasury);
      if (launch.creator === BUYBACK_WALLET) bump(toArgusBuybacks, USDC, quoteSide - treasury);
      // The locker burns the whole launched-token side.
      bump(launchedTokenLpFees, launch.token, tokenSide);
      bump(launch.token === ARGUS ? argusBurned : launchedToBurn, launch.token, tokenSide);
    }
  }

  for (const asset of new Set([...Object.keys(swapTax), ...Object.keys(lpFees), ...Object.keys(snipeTax), ...Object.keys(baseSwapFees)])) {
    const userTax = (swapTax[asset] ?? 0n) - (selfTax[asset] ?? 0n);
    const lp = (lpFees[asset] ?? 0n) - (principalResidue[asset] ?? 0n);
    const base = baseSwapFees[asset] ?? 0n;
    const snipe = snipeTax[asset] ?? 0n;
    const fees = userTax + lp + base + snipe;
    if (fees <= 0n) continue;

    dailyFees.add(asset, userTax, SWAP_TAX);
    dailyFees.add(asset, lp, METRIC.LP_FEES);
    dailyFees.add(asset, base, BASE_SWAP_FEE);
    dailyFees.add(asset, snipe, SNIPE_TAX);

    const treasuryCut = snipe + (toTreasuryAccrued[asset] ?? 0n);
    const bountyCut = toOperators[asset] ?? 0n;
    const buybackCut = toArgusBuybacks[asset] ?? 0n;
    const supply = fees - treasuryCut - buybackCut - bountyCut;
    const burnCut = toBurnAccrued[asset] ?? 0n;
    const dividendCut = toDividendsAccrued[asset] ?? 0n;
    const liquidityCut = toLiquidityAccrued[asset] ?? 0n;
    const lockCut = toLockAccrued[asset] ?? 0n;
    // The creator takes the rounding, so fees equal revenue plus supply side revenue.
    const creatorCut = supply - burnCut - dividendCut - liquidityCut - lockCut;

    dailyRevenue.add(asset, treasuryCut, TAX_TO_TREASURY);
    dailyProtocolRevenue.add(asset, treasuryCut, TAX_TO_TREASURY);
    dailyRevenue.add(asset, buybackCut, ARGUS_BUYBACKS);
    dailyHoldersRevenue.add(asset, buybackCut, ARGUS_BUYBACKS);
    dailySupplySideRevenue.add(asset, creatorCut, FEES_TO_CREATORS);
    dailySupplySideRevenue.add(asset, dividendCut, FEES_TO_HOLDERS);
    dailySupplySideRevenue.add(asset, liquidityCut, FEES_TO_LOCKED_LIQUIDITY);
    dailySupplySideRevenue.add(asset, burnCut, FEES_TO_LAUNCHED_TOKEN_BURN);
    dailySupplySideRevenue.add(asset, lockCut, FEES_TO_LAUNCHED_TOKEN_LOCK);
    dailySupplySideRevenue.add(asset, bountyCut, SWAPBACK_BOUNTY);
  }

  for (const [asset, amount] of Object.entries(launchFees)) {
    if (amount <= 0n) continue;
    dailyFees.add(asset, amount, LAUNCH_FEES);
    dailyRevenue.add(asset, amount, LAUNCH_FEES);
    dailyProtocolRevenue.add(asset, amount, LAUNCH_FEES);
  }

  // Fees charged in the launched token itself, worth something only where DefiLlama prices that token.
  for (const token of new Set([...Object.keys(launchedTokenTax), ...Object.keys(launchedTokenLpFees)])) {
    const tax = launchedTokenTax[token] ?? 0n;
    const lp = launchedTokenLpFees[token] ?? 0n;
    const fees = tax + lp;
    if (fees <= 0n) continue;
    const treasuryCut = launchedToTreasury[token] ?? 0n;
    const holdersCut = argusBurned[token] ?? 0n;
    const supply = fees - treasuryCut - holdersCut;
    const burnCut = launchedToBurn[token] ?? 0n;
    const dividendCut = launchedToDividends[token] ?? 0n;
    const liquidityCut = launchedToLiquidity[token] ?? 0n;
    const creatorCut = supply - burnCut - dividendCut - liquidityCut;

    dailyFees.add(token, tax, SWAP_TAX);
    dailyFees.add(token, lp, METRIC.LP_FEES);
    dailyRevenue.add(token, treasuryCut, TAX_TO_TREASURY);
    dailyProtocolRevenue.add(token, treasuryCut, TAX_TO_TREASURY);
    dailyRevenue.add(token, holdersCut, ARGUS_BURNED);
    dailyHoldersRevenue.add(token, holdersCut, ARGUS_BURNED);
    dailySupplySideRevenue.add(token, creatorCut, FEES_TO_CREATORS);
    dailySupplySideRevenue.add(token, dividendCut, FEES_TO_HOLDERS);
    dailySupplySideRevenue.add(token, liquidityCut, FEES_TO_LOCKED_LIQUIDITY);
    dailySupplySideRevenue.add(token, burnCut, FEES_TO_LAUNCHED_TOKEN_BURN);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "Every fee traders pay on Argus launches, counted in the asset it is charged in, when it is charged: the launch's own buy and sell tax (chosen per launch, up to 10%), the trading fee on launches that carry one (the 1% pool fee earned by the launch's permanently locked liquidity, or on some launches a 1% fee the launch's hook charges in its place), the extra tax on buys in a launch's first seconds, and the launch fee when one is charged. Includes the ARGUS token's own tax and trading fees, as ARGUS was itself launched on Argus. Fees charged in a launched token are reported in that token's own units and count only where DefiLlama has a price for it.",
  Revenue: "The protocol's share of fees, at the rate each launch fixes at creation (1% of the tax and 10% of the trading fee on the earliest Uniswap v3 launches, and 10% or 30% of every fee on the Uniswap v4 launches, as each launch's contracts fix it), plus the whole early-buy tax, holder dividends that no eligible holder can receive, launch fees, the creator's share of the ARGUS token's own tax and trading fees, which funds ARGUS buybacks, and the ARGUS paid in fees on the ARGUS token's own pool, which is burned.",
  ProtocolRevenue: "The share of fees paid to the Argus treasury and fee router, at the rate each launch fixes at creation (1% of the tax and 10% of the trading fee on the earliest Uniswap v3 launches, and 10% or 30% of every fee on the Uniswap v4 launches, as each launch's contracts fix it), plus the whole early-buy tax, holder dividends that no eligible holder can receive, and launch fees.",
  HoldersRevenue: "The creator's share of the ARGUS token's own fees (99% of its buy and sell tax after the swap-back bounty, and 90% of the USDC side of its trading fees), paid to the protocol wallet that buys back ARGUS, plus the ARGUS side of those trading fees, which is burned in full.",
  SupplySideRevenue: "The rest of the fees, divided at the weights each launch fixes at creation: the creator's share, dividends paid to holders of that launched token, the share added back into the launch's locked liquidity, and the shares used to buy and burn or buy and lock the launched token, and on the earliest launches the fee paid to whoever triggers the sale of collected tax. The creator's share of the ARGUS token's own fees is not included, because it funds ARGUS buybacks and is counted as holders revenue.",
};

const breakdownMethodology = {
  Fees: {
    [SWAP_TAX]: "The launch's own buy and sell tax, chosen per launch, taken by its hook or token on each trade. Net of the tax a launch's fee contract pays itself when it sells launched tokens through the launch's own pool, which no user pays. Charged outside the pool fee, so it is not inside Uniswap's fee reporting for Arc.",
    [METRIC.LP_FEES]: "The 1% Uniswap pool fee earned by a launch's permanently locked position, on the launches whose pools charge one (the Uniswap v3 launches, including the ARGUS token's own pool, and the earlier Uniswap v4 launches), read as what the launch's locker collected, net of any position principal returned in the same call. These fees are also inside Uniswap's fee reporting for Arc.",
    [BASE_SWAP_FEE]: "On launches whose pools charge no pool fee: a 1% base fee the hook adds to every buy and sell, taken in the quote asset. It replaces the LP fee and goes to the same split; it is not inside Uniswap's fee reporting for Arc.",
    [SNIPE_TAX]: "An extra, time-decaying tax on buys in the seconds after a launch opens, charged by the same hook and paid straight to the protocol.",
    [LAUNCH_FEES]: "The fee paid in USDC to create a launch, paid straight to the protocol's fee router. Zero since it was introduced.",
  },
  Revenue: {
    [TAX_TO_TREASURY]: "The protocol's share of each launch's fees, at the rate read from that launch's own contracts (1% of the tax and 10% of the trading fee on the Uniswap v3 launches, and 10% or 30% of every fee on the Uniswap v4 launches), plus the whole early-buy tax and any holder dividends that no eligible holder could receive, which go straight to the protocol.",
    [ARGUS_BUYBACKS]: "The creator's share of the ARGUS token's own tax and trading fees, paid to the protocol wallet that buys back ARGUS.",
    [LAUNCH_FEES]: "The fee paid in USDC to create a launch.",
    [ARGUS_BURNED]: "The ARGUS side of the trading fees earned by the ARGUS token's own locked liquidity, burned in full on every collection.",
  },
  ProtocolRevenue: {
    [TAX_TO_TREASURY]: "The protocol's share of each launch's fees, at the rate read from that launch's own contracts (1% of the tax and 10% of the trading fee on the Uniswap v3 launches, and 10% or 30% of every fee on the Uniswap v4 launches), plus the whole early-buy tax and any holder dividends that no eligible holder could receive, which go straight to the protocol.",
    [LAUNCH_FEES]: "The fee paid in USDC to create a launch.",
  },
  HoldersRevenue: {
    [ARGUS_BUYBACKS]: "The creator's share of the ARGUS token's own tax and trading fees, paid to the protocol wallet that buys back ARGUS.",
    [ARGUS_BURNED]: "The ARGUS side of the trading fees earned by the ARGUS token's own locked liquidity, burned in full on every collection.",
  },
  SupplySideRevenue: {
    [FEES_TO_CREATORS]: "The token creator's share, at that launch's configured weight, paid or credited to the creator. Excludes the ARGUS token's creator share, which funds ARGUS buybacks. Takes the remainder of the supply side, so fees equal revenue plus supply-side revenue exactly.",
    [FEES_TO_HOLDERS]: "Dividends paid to holders of the launched token, at that launch's configured weight, less any share no eligible holder could receive. Counted when the fee is charged, so if a liquidity pool is later barred from dividends, what it had not yet been paid stays in this line although it goes to the protocol. These are holders of each launched token, not ARGUS holders.",
    [FEES_TO_LOCKED_LIQUIDITY]: "The share added straight back into the launch's permanently locked position instead of being paid to anyone, at that launch's configured weight.",
    [FEES_TO_LAUNCHED_TOKEN_BURN]: "The share used to buy and burn the launched token, at that launch's configured weight, and on the earliest launches the launched-token side of the pool fee, which is burned. It burns the launched token, not ARGUS.",
    [SWAPBACK_BOUNTY]: "On the Uniswap v3 launches: 0.5% of each sale of collected tax, paid to whoever triggers the sale.",
    [FEES_TO_LAUNCHED_TOKEN_LOCK]: "On launches that carry one: the share used to buy the launched token and lock it permanently, at that launch's configured weight.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARC],
  methodology,
  breakdownMethodology,
  // The pool fees of P3..P7 and the v3 launches are also in the Uniswap v4 and v3 adapters.
  doublecounted: true,
  // First day with a fee.
  start: "2026-09-03",
};

export default adapter;
