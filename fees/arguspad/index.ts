import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// Argus (argus.world) - tax-token launchpad on Arc. A launch mints its whole supply into a
// single-sided Uniswap position held by a locker clone with no withdrawal path, so the position
// is permanently locked and there is no bonding curve: every trade is a plain pool swap from
// block one. Three lines of Portals have carried launches:
//   - the retired Uniswap v3 line (V3_PORTALS below), whose launches include the ARGUS token itself;
//   - the Uniswap v4 Portals P3..P7 and Portal 8 (PORTALS, PORTAL_8);
//   - the newest Portal (PORTAL_9), where new launches go.
// Each v4 launch on P3..P7 deploys its own tax hook, fee splitter and locker, announced by the
// Portal that created it:
//   ArgusV4TaxHook          charges the buy/sell tax on each swap        -> TaxTaken, SnipeTaxApplied
//   ArgusV4HookedLocker     harvests the locked position's LP fees       -> Forwarded
//   ArgusV4HookedSplitter   splits the pot between treasury/creator/...  -> Netted, PrincipalParked
// Portal 8 is a different generation with none of those events - see PORTAL_8 below.

// Every Portal Argus has launched a Uniswap v4 tax token from, in generation order P3..P7.
// Enumerated from the deployer's complete CREATE history rather than from logs, so this is the
// whole set; two further hooked Portals exist and have never carried a launch. The retired Uniswap
// v3 line predates this fee machinery and has its own (V3_PORTALS); Portal 8 and the newest Portal
// are the Portals after P7 in that history (below).
const PORTALS = [
  "0xb021be536808f551b31789422fd28a6c9c6e97da", // P7, 139675 launches
  "0xa5628a11c412596e1f63b75a2c0284f843c549d6", // P6, 323
  "0x07a688a001f416cc433c68ff56aa26bc5131cc6e", // P5, 1
  "0xa36c443a797771df82533b8b4a86f0affd970862", // P4, 22
  "0x7a17ab0106c46c0be30623f3eb7f299cc0058338", // P3, 1
];
const PORTAL_SET = new Set(PORTALS);

// launches(token) widened across generations, so each Portal is read with the struct width it
// declares. The shapes are all-static and identically prefixed, so a narrower ABI would decode a
// wider record without reverting and quietly return the wrong field.
const LAUNCH_ABI: Record<string, string> = {
  "0xb021be536808f551b31789422fd28a6c9c6e97da": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond, address quoteAsset)",
  "0xa5628a11c412596e1f63b75a2c0284f843c549d6": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond, address quoteAsset)",
  "0x07a688a001f416cc433c68ff56aa26bc5131cc6e": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond)",
  "0xa36c443a797771df82533b8b4a86f0affd970862": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId, int24 tickBond)",
  "0x7a17ab0106c46c0be30623f3eb7f299cc0058338": "function launches(address) view returns (address creator, int24 tickStart, bool tokenIsToken0, address locker, address hook, address splitter, uint16 buyTaxBps, uint16 sellTaxBps, uint256 positionId)",
};

// Portal 8 (ArgusV5Portal), live since block 22251798 and still taking launches. It shares
// nothing with P3..P7 but the PoolManager: launches(token) is a different 7-field record, and its
// per-launch contracts emit none of the events below. The fee is ONE event, taken entirely in the
// launch's quote asset - the pool is a dynamic-fee pool overridden to zero on every swap, so there
// is no LP fee and no fee in the launched token, and the 1% the pool used to keep is charged by
// the hook instead:
//   ArgusV5TaxHook          buy/sell tax + 1% base, and the opening surcharge -> QuoteFeeTaken
//   ArgusV5RewardedToken    accrues the holders' share on the token itself     -> QuoteAccrued
//   ArgusV5PayoutEscrow     receives the rest and splits it                    (payouts not read)
// Portal 8's treasury is a different address from P3..P7's (a Safe); nothing here reads either.
// Identity rests on the registry: an emitter counts only if Portal 8's own launches(token) names
// it as that launch's hook. Portal 8 was created by the same deployer EOA, at nonce 747, as every
// earlier Portal.
const PORTAL_8 = "0xeed7559b8a6abf64427dc41cb5cc6400109c5d93";
const PORTAL_8_LAUNCH_ABI = "function launches(address token) view returns (address hook, address escrow, address locker, uint256 positionId, int24 tickStart, int24 tickBond, bool tokenIsToken0)";
const QUOTE_FEE_TAKEN = "event QuoteFeeTaken(uint256 bucketFee, uint256 surcharge, bool exactInput, bool isBuy)";
const QUOTE_ACCRUED = "event QuoteAccrued(uint256 quoteAmount, uint256 reclassifiedRaw)";
// The 1% base the hook adds to each leg's tax (ArgusV5TaxHook.BASE_FEE_BPS, a constant).
const PORTAL_8_BASE_FEE_BPS = 100n;

// The newest Portal (ArgusV6Portal), live since block 30794299 (2026-11-12) and where new launches
// go. One hook, escrow and locker per launch, like Portal 8, but there is no base fee: the pool's
// fee is overridden to zero on every swap and the only fee is the launch's own tax, plus the
// opening anti-snipe surcharge. The hook books both in one event (ArgusV6TaxHook._book):
//   FeeBooked(poolId, isBuy, exactInput, fee, toEscrow, toRouter, reclassified, surcharge)
//   with toEscrow = fee - reclassified and toRouter = surcharge + reclassified, where
//   fee           is the leg's tax in the launch's quote asset. The escrow counts all of it as
//                 receipts (the reclassified part as an already-drawn term of the dividend lane),
//                 gives treasuryBps of receipts to the protocol and splits the rest over four lanes
//                 by alloc(), ordered [creator, burn, dividends, liquidity];
//   reclassified  is the holders' slice no eligible holder could take, sent to the fee router
//                 instead, so it leaves the dividend lane and becomes revenue;
//   surcharge     is the opening surcharge, sent straight to the fee router.
// A pool that holds a launched token can later be marked as one (PoolMarked, emitted by the token),
// which forfeits its unpaid dividends to the fee router. Those dividends were booked in the windows
// their fees were charged in and stay there: moving them in the window of the mark would take more
// out of the dividend line than that window put in. No pool had been marked by block 38415894. A launch
// fee, when LineControl sets one (0 since launch), is paid in USDC straight to the fee router and
// is reported in the Portal's own Launched event. The fee router
// (0x333647667416C70bBA4b251D015124a0582000f9) is the protocol's: it splits what it receives
// between a buyback wallet and the team. Identity rests on the registry exactly as for Portal 8.
const PORTAL_9 = "0x4b3e00d773bf865804acdb956afb5993285d50eb";
const PORTAL_9_LAUNCH_ABI = "function launches(address token) view returns (address hook, address escrow, address locker, address quote, bytes32 poolId, uint256 positionId, int24 tickStart, int24 tickBond, bool tokenIsToken0)";
const FEE_BOOKED = "event FeeBooked(bytes32 indexed poolId, bool isBuy, bool exactInput, uint256 fee, uint256 toEscrow, uint256 toRouter, uint256 reclassified, uint256 surcharge)";
const PORTAL_9_LAUNCHED = "event Launched(address indexed token, address indexed creator, address indexed quote, bytes32 poolId, address hook, address escrow, address locker, uint256 positionId, uint8 payoutMode, bytes32 payoutHash, bytes32 identityKey, uint16 buyTax, uint16 sellTax, uint16[4] alloc, uint16 treasuryBps, int24 tickStart, int24 tickBond, uint256 quotePriceUsd, uint256 launchFee, address launcher)";
const ALLOC = "function alloc() view returns (uint16[4])";

// The retired Uniswap v3 line: two Portals and 59 launches from block 18819901 (2026-09-02), among
// them the ARGUS token itself and ARCASH, the only two that bonded and so the only two with a locked
// position and a live pool. Retired for new launches, but both pools still trade and pay fees. The
// Portal keeps a token list (tokenCount, getTokens) and a 10-field launches(token) naming each
// launch's tax processor and fee locker. Two fee streams, both in USDC:
//   ArgusTaxProcessor  receives the token's buy/sell tax as native USDC (18 decimals) -> TaxReceived
//                      It keeps argusFeeBps (1%) of each amount for the treasury, plus the rounding
//                      dust, and splits the rest by the token's own config(): creator, burn and
//                      dividends. Measured to block 35689589: every TaxReceived came from the token
//                      itself, never from a locker, and the processor paid out exactly what each one
//                      reported, in all 6344 transactions.
//   ArgusFeeLocker     collects the locked position's 1% Uniswap v3 pool fee -> FeesCollected
//                      It pays treasuryBps (1000) of the USDC side to the treasury and the rest to
//                      the creator, and burns the whole launched-token side to 0x...dEaD.
// Bonding on this line is a flag, not a migration: there is no separate curve and no curve fee.
const V3_PORTALS = [
  "0xbed9880a0ba12722ba4b8791c0b6f8c74338246c", // 57 launches, ARCASH among them
  "0x0f1c7cb26d6cd36bd4189e41947658b39437587a", // 2 launches, ARGUS among them
];
// Their deploy blocks: a window before one of them must not call it, or the read fails to decode.
const V3_DEPLOY_BLOCKS: Record<string, number> = {
  "0xbed9880a0ba12722ba4b8791c0b6f8c74338246c": 19056397,
  "0x0f1c7cb26d6cd36bd4189e41947658b39437587a": 18817867,
};
const V3_LAUNCH_ABI = "function launches(address) view returns (address creator, int24 tickStart, int24 tickBond, bool tokenIsToken0, bool bonded, address pool, address processor, address tracker, address locker, uint256 positionId)";
const V3_TAX_CONFIG = "function config() view returns (uint16 buyTaxBps, uint16 sellTaxBps, uint16 creatorBps, uint16 burnBps, uint16 dividendBps, address creatorWallet, uint32 taxDuration, uint96 minimumShareBalance)";
const TAX_RECEIVED = "event TaxReceived(address indexed from, uint256 amountNative18, uint256 feeNative18)";
const FEES_COLLECTED = "event FeesCollected(address indexed caller, uint256 amount0, uint256 amount1)";
// Emitted by the token when it sells its collected tax: proceedsNative18 is the gross sale, of which
// bounty goes to whoever called the swap-back and the rest arrives at the processor as TaxReceived.
const SWAPPED_BACK = "event SwappedBack(uint256 soldTokens, uint256 proceedsNative18, address indexed caller, uint256 bounty)";
// Arc's native USDC has 18 decimals; the ERC-20 view of it at the USDC address has 6.
const NATIVE_TO_USDC = 10n ** 12n;
const USDC = ADDRESSES.arc.USDC.toLowerCase();
// The protocol's own token, itself a v3-line launch. A fee taken in ARGUS and burned, or paid to ARGUS
// holders, is holders revenue; the same on any other launched token is that launch's supply side.
const ARGUS = "0xece5ca8bf9220718e5727754026757512212cb3c";
// The protocol's own wallet: it deployed the v3 Portals and is the fee router's buybackWallet(). It is
// also the ARGUS token's creator, so ARGUS's creator share is protocol revenue. The payee is read from
// ARGUS's own contracts in every window (config().creatorWallet for the tax, creator() on the fee
// locker), and the share goes back to creator fees if it is ever paid to anyone else. It is not
// compared with buybackWallet() itself, because the fee router did not exist before block 30793896
// (2026-11-12) and most of these fees are older.
const PROTOCOL_WALLET = "0x7d613c6316ede9d257f3bf512777cb4ea4a6bee4";
const LOCKER_CREATOR = "address:creator";

const TAX_TAKEN = "event TaxTaken(address indexed currency, uint256 amount, bool exactInput, bool zeroForOne)";
const SNIPE_TAX_APPLIED = "event SnipeTaxApplied(uint256 snipeBps, uint256 secondsElapsed, uint256 amount)";
const FORWARDED = "event Forwarded(address indexed currency, uint256 amount)";
const NETTED = "event Netted(bool sellingToken, uint256 amountIn, uint256 amountOut, uint160 sqrtPriceX96, bool capped)";
const PRINCIPAL_PARKED = "event PrincipalParked(uint256 quoteUsdc6, uint256 tokenAmount18)";
// Distributed, Paid, DividendFunded, DividendDeliveredUnsynced and PrincipalDelivered are not read.
// They report what the splitters paid out during the window, which used to be how the supply side's
// split was inferred; that split is now read per launch from the splitter's own configured weights
// (SPLIT below), so the payouts add nothing. Two traps in them are worth keeping written down,
// because anything that reads them again will hit both:
//   - Paid shares topic0 0x9def4e28 with ArgusV4RewardTracker.Paid, whose topic2 is a DESTINATION
//     where the splitter's is a CURRENCY. Decoding one as the other does not throw; it reports an
//     address as a currency. Bucket on the emitter before decoding.
//   - Distributed is not a parent of the payouts that follow it. It is emitted in the middle of a
//     crank, and its carried* fields re-report the same money on every crank that carries it.

// Getters on the per-launch contracts. The splitter is an EIP-1167 clone; these live on its
// implementation and are reached through the clone.
const PORTAL_OF = "address:portal";
const TOKEN_OF = "address:token";
const QUOTE_ASSET_OF = "address:quoteAsset";
const TREASURY_BPS = "uint256:treasuryBps";
const CREATOR_BPS = "uint256:creatorBps";
const BURN_BPS = "uint256:burnBps";
const DIVIDEND_BPS = "uint256:dividendBps";
const LIQUIDITY_BPS = "uint256:liquidityBps";
// Portal 8 only: the escrow's fifth bucket, and the hook's own getters.
const LOCK_BPS = "uint256:lockBps";
const BUY_TAX_BPS = "uint256:buyTaxBps";
const SELL_TAX_BPS = "uint256:sellTaxBps";

const BPS = 10000n;

const SWAP_TAX = "Swap Tax";
const BASE_SWAP_FEE = METRIC.SWAP_FEES;
const SNIPE_TAX = "Snipe Tax";
const TAX_TO_TREASURY = "Swap Fees to Treasury";
const FEES_TO_CREATORS = METRIC.CREATOR_FEES;
const ARGUS_CREATOR_TO_PROTOCOL = "ARGUS Creator Fees to Protocol";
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
  // the supply side's own split; these four are bps of what is left after treasuryBps and sum to
  // 10000 on every launch measured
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

// Only the launches that emitted a fee in this window. Their contracts name themselves; the Portal's
// launches(token) is what confirms the hook, locker and splitter.
async function getTopology(options: FetchOptions, emitters: string[]): Promise<Topology> {
  const topology: Topology = { hooks: new Map(), lockers: new Map(), splitters: new Map() };
  if (!emitters.length) return topology;

  // Ten foreign launchpads on Arc run forks of this codebase under four other treasuries and emit
  // byte-identical events, so an emitter is only Argus's if an Argus Portal says so. Its own
  // portal() is taken as a claim and checked against that Portal's registry below; a fork that
  // names one of these Portals is caught there, because the Portal will not have the launch.
  const claimedPortal = await options.api.multiCall({ abi: PORTAL_OF, calls: emitters, permitFailure: true });
  const candidates = emitters.filter((_, i) => claimedPortal[i] && PORTAL_SET.has(lower(claimedPortal[i])));
  if (!candidates.length) return topology;

  const claimedToken = await options.api.multiCall({ abi: TOKEN_OF, calls: candidates, permitFailure: true });
  const portalOf = new Map<string, string>();
  const tokenOf = new Map<string, string>();
  emitters.forEach((e, i) => { if (claimedPortal[i]) portalOf.set(e, lower(claimedPortal[i])); });
  candidates.forEach((e, i) => { if (claimedToken[i]) tokenOf.set(e, lower(claimedToken[i])); });

  // One registry read per (Portal, token) pair actually seen. This is the authenticating step: the
  // Portal's own launches(token) names the locker, hook and splitter, and an emitter is only
  // accepted in the role the Portal puts it in.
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

  // The configured allocation, read from each launch's own splitter. treasuryBps is the protocol's
  // cut of every fee; creator/burn/dividend/liquidity are that launch's split of what is left.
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
  // bps of what is left after treasuryBps; sum to 10000 on every launch measured
  creatorBps: bigint,
  burnBps: bigint,
  dividendBps: bigint,
  liquidityBps: bigint,
  lockBps: bigint,
}

// Portal 8's hooks that emitted a fee in this window, keyed by hook, plus the same launches keyed by
// launched token (QuoteAccrued is emitted by the token). The same authentication as P3..P7: the
// hook's portal() and token() are claims, and the hook counts only if Portal 8's launches(token)
// names that exact address as the launch's hook.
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
  // [creator, burn, dividends, liquidity], bps of what is left after treasuryBps
  alloc: bigint[],
}

// The newest Portal's hooks that emitted a fee in this window, keyed by hook. A hook counts only if
// the Portal's own launches(token) names that exact address as the launch's hook. Reads on
// authenticated launches are not allowed to fail: a gap there would drop real fees, so the run fails
// and is retried instead.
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

type V3Launch = { token: string, portal: string, tokenIsToken0: boolean };

// The v3 line's tokens, processors and lockers, from its Portals' own registries. The line is
// retired, so the set is fixed at 59 launches; it is read only on a window that has a candidate log,
// and a Portal is skipped in a window that ends before it was deployed.
async function getV3Topology(options: FetchOptions) {
  const tokens = new Map<string, V3Launch>();
  const processors = new Map<string, V3Launch>();
  const lockers = new Map<string, V3Launch>();
  const toBlock = await options.getToBlock();
  const live = V3_PORTALS.filter(portal => V3_DEPLOY_BLOCKS[portal] <= toBlock);
  if (!live.length) return { tokens, processors, lockers };
  const counts = await options.api.multiCall({ abi: "uint256:tokenCount", calls: live });
  for (const [i, portal] of live.entries()) {
    const count = Number(counts[i]);
    if (!count) continue;
    const launched: string[] = (await options.api.call({ target: portal, abi: "function getTokens(uint256 offset, uint256 limit) view returns (address[])", params: [0, count] })).map(lower);
    const records = await options.api.multiCall({ target: portal, abi: V3_LAUNCH_ABI, calls: launched });
    launched.forEach((token, j) => {
      const launch = { token, portal, tokenIsToken0: Boolean(records[j].tokenIsToken0) };
      tokens.set(token, launch);
      if (lower(records[j].processor) !== ZERO) processors.set(lower(records[j].processor), launch);
      if (lower(records[j].locker) !== ZERO) lockers.set(lower(records[j].locker), launch);
    });
  }
  return { tokens, processors, lockers };
}

// The events added with the newest Portal and the v3 line use generic signatures that unrelated
// contracts on Arc may also emit with different indexing. Those logs come back without args instead
// of failing the run; every log is read only after its emitter is authenticated.
const getTolerantLogs = (options: FetchOptions, eventAbi: string) => options.getLogs({
  noTarget: true,
  eventAbi,
  onlyArgs: false,
  entireLog: true,
  parseLog: true,
  allowParseFailure: true,
});

// One hook, locker and splitter per launch, far too many to pass as targets. noTarget plus the
// event, then keep a log only when its emitter is in the Portal registry.
const getFeeLogs = (options: FetchOptions, eventAbi: string) => options.getLogs({
  noTarget: true,
  eventAbi,
  onlyArgs: false,
  entireLog: true,
  parseLog: true,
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
  // The supply side's own split, accrued per launch at that launch's configured weights as each fee
  // is counted (SPLIT). Not inferred from what the splitters happened to pay out this window: a
  // window with delayed or absent payouts would otherwise hand the whole supply side to the creator
  // label, which is wrong outright on the launches that configure creatorBps = 0.
  const toBurnAccrued: Tally = {};
  const toDividendsAccrued: Tally = {};
  const toLiquidityAccrued: Tally = {};
  // Portal 8 only: its 1% base fee and its fifth, buy-and-lock, bucket.
  const baseSwapFees: Tally = {};
  const toLockAccrued: Tally = {};
  // Launch fees (newest Portal), and the part of a fee that reaches ARGUS holders (v3 line).
  const launchFees: Tally = {};
  const toArgusHolders: Tally = {};
  const argusCreatorToProtocol: Tally = {};
  // v3 swap-back bounties, paid out of the tax to whoever triggers the sale.
  const toOperators: Tally = {};

  // Fees charged in the launched token itself, keyed by that token rather than by a quote asset.
  // They are split exactly like the quote side - the splitter holds and divides both - so they get
  // their own copies of the same tallies rather than being mixed into the quote-asset ones. The swap
  // tax and the locked position's LP fee are kept apart so each is booked under its own label, the
  // same way the quote side books them.
  const launchedTokenTax: Tally = {};
  const launchedTokenLpFees: Tally = {};
  const launchedToTreasury: Tally = {};
  const launchedToBurn: Tally = {};
  const launchedToDividends: Tally = {};
  const launchedToLiquidity: Tally = {};
  const launchedToArgusHolders: Tally = {};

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
    // Tax lands on the unspecified leg: quote on some swaps, launched token on others. The
    // launched-token leg is kept apart, in its own units - see the methodology.
    if (currency === hook.token) { bump(launchedTokenTax, currency, amount); accrueLaunched(hook, currency, amount); continue; }
    bump(swapTax, currency, amount);
    accrue(hook, currency, amount);
  }

  for (const log of snipeLogs) {
    const hook = topology.hooks.get(emitter(log));
    if (!hook) continue;
    // SnipeTaxApplied carries no currency. It is charged on the same leg as the swap's own tax, so
    // the currency comes from the TaxTaken the same hook emitted in the same transaction.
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
    // Forwarded rather than FeesCollected: addLiquidity harvests the position and forwards
    // without emitting FeesCollected, which undercounts the quote leg by about 1.5%.
    if (currency === locker.token) { bump(launchedTokenLpFees, currency, amount); accrueLaunched(locker, currency, amount); continue; }
    bump(lpFees, currency, amount);
    accrue(locker, currency, amount);
  }

  for (const log of nettedLogs) {
    const splitter = topology.splitters.get(emitter(log));
    if (!splitter || !log.args.sellingToken) continue;
    // SELF-TAX: the netting swap routes through the launch's own pool and so pays the launch's own
    // tax, which the hook takes straight back to the splitter. TaxTaken reports it exactly like a
    // user's tax but the protocol paid it to itself, so it comes out - of the fee and of the split
    // accrued on it.
    const self = (BigInt(log.args.amountOut) * splitter.sellTaxBps) / BPS;
    bump(selfTax, splitter.quote, self);
    accrue(splitter, splitter.quote, -self);
  }

  for (const log of principalParkedLogs) {
    const splitter = topology.splitters.get(emitter(log));
    if (!splitter) continue;
    // PrincipalParked means two different things and only a sibling Forwarded tells them apart:
    // the locker took what the price supported and sent the residue back (that residue arrived
    // through Forwarded and has to come out of it), or addLiquidity reverted and the splitter
    // parked the whole offer without anything moving (nothing to subtract).
    if (!forwardedIn.has(`${lower(log.transactionHash)}:${splitter.locker}`)) continue;
    // quoteUsdc6 is in the quote's OWN decimals despite the name - 6 for USDC and EURC, 8 for
    // cirBTC, 18 for the rest - so it is only ever used against that launch's own quote asset.
    const residue = BigInt(log.args.quoteUsdc6);
    bump(principalResidue, splitter.quote, residue);
    accrue(splitter, splitter.quote, -residue);
  }

  // PORTAL 8. Every fee is in the launch's quote asset, so there is no launched-token leg, no
  // self-tax (the executors that trade the pool on the launch's behalf are exempt by sender) and no
  // principal to net out. What a swap pays is bucketFee plus surcharge:
  //   bucketFee  = the leg's tax plus the 1% base, charged together. The holders' share of it is
  //                accrued on the token (QuoteAccrued) and whatever no eligible holder could take
  //                (reclassifiedRaw, quote units) goes straight to the treasury; the escrow receives
  //                bucketFee - reclassified and gives treasuryBps of that to the treasury, the rest
  //                to its five buckets.
  //   surcharge  = the opening anti-snipe surcharge, paid straight to the treasury.
  // Measured to block 22391750: sum(bucketFee) equals each escrow's totalReceived() and the quote
  // it received from the PoolManager, to the raw unit, on all 8 launches; surcharge and
  // reclassifiedRaw were 0 on every event.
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
    // bucketFee prices the leg's tax and the 1% base as one rate (tax + 100 bps); the base is its
    // proportional part and the tax takes the rounding.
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

  // THE NEWEST PORTAL. Every fee is in the launch's quote asset, as on Portal 8. The split is the
  // escrow's: treasuryBps of the fee to the protocol and the rest over the four lanes by alloc(); the
  // reclassified slice leaves the dividend lane for the fee router. Accrued per launch and window, so
  // an hourly and a daily pull of the same blocks agree to the rounding of one launch.
  const [feeBookedLogs, portal9LaunchedLogs] = await Promise.all([
    getTolerantLogs(options, FEE_BOOKED),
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
    // reclassified can carry rounding dust left over from earlier windows, so it is capped at the
    // dividends booked here and the dividend line never goes below zero
    const undeliverable = reclassified < dividends ? reclassified : dividends;
    bump(toTreasuryAccrued, launch.quote, treasury + undeliverable);
    bump(toBurnAccrued, launch.quote, burn);
    bump(toDividendsAccrued, launch.quote, dividends - undeliverable);
    bump(toLiquidityAccrued, launch.quote, liquidity);
  }
  for (const log of portal9LaunchedLogs) bump(launchFees, USDC, BigInt(log.launchFee));

  // THE RETIRED v3 LINE. Both streams are in USDC; the tax arrives as native USDC and is converted
  // to the 6-decimal ERC-20 units once per launch and window.
  const [taxReceivedLogs, feesCollectedLogs, swappedBackLogs] = await Promise.all([
    getTolerantLogs(options, TAX_RECEIVED), getTolerantLogs(options, FEES_COLLECTED), getTolerantLogs(options, SWAPPED_BACK)]);
  if (taxReceivedLogs.length || feesCollectedLogs.length || swappedBackLogs.length) {
    const v3 = await getV3Topology(options);
    const taxIn = new Map<string, { launch: V3Launch, amount18: bigint, fee18: bigint }>();
    for (const log of taxReceivedLogs) {
      const launch = v3.processors.get(emitter(log));
      if (!launch) continue;
      // processTax is open to anyone; only the token's own swap-back and its Portal pay tax in.
      const from = lower(log.args.from);
      if (from !== launch.token && from !== launch.portal) continue;
      const t = taxIn.get(launch.token) ?? { launch, amount18: 0n, fee18: 0n };
      t.amount18 += BigInt(log.args.amountNative18);
      t.fee18 += BigInt(log.args.feeNative18);
      taxIn.set(launch.token, t);
    }
    // The tax traders paid is what the token's swap-back sold its collected tax for. The token then
    // forwards its whole native balance to the processor, so any USDC sent straight to the token
    // arrives with it (2,485.40 USDC on ARGUS in five transactions to block 35689589). Only the sale
    // proceeds are counted, and the processor's 1% is scaled to them. The swap-back bounty is part of
    // the proceeds, paid to the operator that triggered the sale.
    const sold18 = new Map<string, bigint>();
    let bounty18 = 0n;
    for (const log of swappedBackLogs) {
      const token = emitter(log);
      if (!v3.tokens.has(token)) continue;
      sold18.set(token, (sold18.get(token) ?? 0n) + BigInt(log.args.proceedsNative18) - BigInt(log.args.bounty));
      bounty18 += BigInt(log.args.bounty);
    }
    const bounty = bounty18 / NATIVE_TO_USDC;
    bump(swapTax, USDC, bounty);
    bump(toOperators, USDC, bounty);

    const taxed = [...taxIn.keys()];
    const configs = taxed.length ? await options.api.multiCall({ abi: V3_TAX_CONFIG, calls: taxed }) : [];
    taxed.forEach((token, i) => {
      const { amount18: received18, fee18: receivedFee18 } = taxIn.get(token)!;
      const sold = sold18.get(token) ?? 0n;
      const amount18 = sold < received18 ? sold : received18;
      const fee18 = received18 > 0n ? (receivedFee18 * amount18) / received18 : 0n;
      const amount = amount18 / NATIVE_TO_USDC;
      const fee = fee18 / NATIVE_TO_USDC;
      const rest = amount - fee;
      const burn = (rest * BigInt(configs[i].burnBps)) / BPS;
      const dividends = (rest * BigInt(configs[i].dividendBps)) / BPS;
      bump(swapTax, USDC, amount);
      bump(toTreasuryAccrued, USDC, fee);
      // the creator takes the remainder in the loop below, unless the creator is the protocol
      if (token === ARGUS && lower(configs[i].creatorWallet) === PROTOCOL_WALLET) bump(argusCreatorToProtocol, USDC, rest - burn - dividends);
      if (token === ARGUS) bump(toArgusHolders, USDC, burn + dividends);
      else { bump(toBurnAccrued, USDC, burn); bump(toDividendsAccrued, USDC, dividends); }
    });


    const collected = feesCollectedLogs.map(log => ({ log, locker: emitter(log), launch: v3.lockers.get(emitter(log)) }))
      .filter((c): c is { log: any, locker: string, launch: V3Launch } => c.launch !== undefined);
    const lockerList = [...new Set(collected.map(c => c.locker))];
    const lockerBps = lockerList.length ? await options.api.multiCall({ abi: TREASURY_BPS, calls: lockerList }) : [];
    const lockerBpsOf = new Map(lockerList.map((locker, i) => [locker, BigInt(lockerBps[i])]));
    const argusLocker = collected.find(c => c.launch.token === ARGUS)?.locker;
    const argusLockerPaysProtocol = argusLocker !== undefined && lower(await options.api.call({ target: argusLocker, abi: LOCKER_CREATOR })) === PROTOCOL_WALLET;
    for (const { log, locker, launch } of collected) {
      const amount0 = BigInt(log.args.amount0);
      const amount1 = BigInt(log.args.amount1);
      const quote = launch.tokenIsToken0 ? amount1 : amount0;
      const tokenSide = launch.tokenIsToken0 ? amount0 : amount1;
      const treasury = (quote * lockerBpsOf.get(locker)!) / BPS;
      bump(lpFees, USDC, quote);
      bump(toTreasuryAccrued, USDC, treasury);
      if (launch.token === ARGUS && argusLockerPaysProtocol) bump(argusCreatorToProtocol, USDC, quote - treasury);
      // the launched-token side is burned whole by the locker
      bump(launchedTokenLpFees, launch.token, tokenSide);
      if (launch.token === ARGUS) bump(launchedToArgusHolders, launch.token, tokenSide);
      else bump(launchedToBurn, launch.token, tokenSide);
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

    // SPLIT. Every weight is read per launch from that launch's own splitter, which is configured
    // once at creation and never amended, and is accrued as each fee is counted - so an hourly pull
    // and a daily pull of the same blocks give the same answer, and a launch that ever ships
    // different weights is handled without a code change. treasuryBps is 1000 on every P3..P7
    // launch measured and 3000 on every Portal 8 launch; the remaining weights (four on P3..P7,
    // five on Portal 8 with the lock bucket) sum to 10000 on every launch measured, being the split
    // of what is left. The creator takes the remainder rather than its own floor-divided share, so
    // fees = revenue + supply-side revenue exactly.
    const treasuryCut = snipe + (toTreasuryAccrued[asset] ?? 0n);
    const holdersCut = toArgusHolders[asset] ?? 0n;
    const bountyCut = toOperators[asset] ?? 0n;
    const argusCreatorCut = argusCreatorToProtocol[asset] ?? 0n;
    const supply = fees - treasuryCut - holdersCut - bountyCut - argusCreatorCut;
    const burnCut = toBurnAccrued[asset] ?? 0n;
    const dividendCut = toDividendsAccrued[asset] ?? 0n;
    const liquidityCut = toLiquidityAccrued[asset] ?? 0n;
    const lockCut = toLockAccrued[asset] ?? 0n;
    const creatorCut = supply - burnCut - dividendCut - liquidityCut - lockCut;

    dailyRevenue.add(asset, treasuryCut, TAX_TO_TREASURY);
    dailyProtocolRevenue.add(asset, treasuryCut, TAX_TO_TREASURY);
    dailyRevenue.add(asset, argusCreatorCut, ARGUS_CREATOR_TO_PROTOCOL);
    dailyProtocolRevenue.add(asset, argusCreatorCut, ARGUS_CREATOR_TO_PROTOCOL);
    dailyRevenue.add(asset, holdersCut, ARGUS_BURNED);
    dailyHoldersRevenue.add(asset, holdersCut, ARGUS_BURNED);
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

  // The part of every fee charged in the launched token itself. It is added in that token's own raw
  // units, so DefiLlama's price feed decides what it is worth rather than this adapter deciding,
  // and it is split at the same configured weights as the quote side so that fees still equal
  // revenue plus supply-side revenue whatever price is found. Measured 2026-09-20: DefiLlama prices
  // none of these tokens (0 of 5 sampled, against 2 of 2 for the quote assets). Re-measured
  // 2026-09-23 against the 40 launched tokens with the most fees: one (TEN) has a price, first seen
  // that day, so these lines are now almost - not exactly - nothing. See the methodology for what to
  // check as that grows.
  for (const token of new Set([...Object.keys(launchedTokenTax), ...Object.keys(launchedTokenLpFees)])) {
    const tax = launchedTokenTax[token] ?? 0n;
    const lp = launchedTokenLpFees[token] ?? 0n;
    const fees = tax + lp;
    if (fees <= 0n) continue;
    const treasuryCut = launchedToTreasury[token] ?? 0n;
    const holdersCut = launchedToArgusHolders[token] ?? 0n;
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
  Revenue: "The protocol's share of fees, at the rate each launch fixes at creation (1% of the tax and 10% of the trading fee on the earliest Uniswap v3 launches, and 10% or 30% of every fee on the Uniswap v4 launches, as each launch's contracts fix it), plus the whole early-buy tax, holder dividends that no eligible holder can receive, launch fees, and the ARGUS paid in fees on the ARGUS token's own pool, which is burned. Also includes the creator's share of the ARGUS token's own tax and trading fees, because ARGUS's creator is the protocol: it is paid to the wallet the protocol uses for ARGUS buybacks.",
  ProtocolRevenue: "The share of fees paid to the Argus treasury and fee router, at the rate each launch fixes at creation (1% of the tax and 10% of the trading fee on the earliest Uniswap v3 launches, and 10% or 30% of every fee on the Uniswap v4 launches, as each launch's contracts fix it), plus the whole early-buy tax, holder dividends that no eligible holder can receive, and launch fees. Also includes the creator's share of the ARGUS token's own tax and trading fees, because ARGUS's creator is the protocol: it is paid to the wallet the protocol uses for ARGUS buybacks.",
  HoldersRevenue: "The ARGUS side of the trading fees earned by the ARGUS token's own permanently locked liquidity, which the fee contract burns in full on every collection.",
  SupplySideRevenue: "The rest of the fees, divided at the weights each launch fixes at creation: the creator's share, dividends paid to holders of that launched token, the share added back into the launch's locked liquidity, and the shares used to buy and burn or buy and lock the launched token, and on the earliest launches the fee paid to whoever triggers the sale of collected tax. The creator's share of the ARGUS token's own fees is not included, because it is paid to the protocol and counted as revenue.",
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
    [ARGUS_CREATOR_TO_PROTOCOL]: "The creator's share of the ARGUS token's own tax and trading fees. ARGUS's creator is the protocol, so this is paid to the protocol's wallet, the same one the fee router pays its buyback share to.",
    [LAUNCH_FEES]: "The fee paid in USDC to create a launch.",
    [ARGUS_BURNED]: "The ARGUS side of the trading fees earned by the ARGUS token's own locked liquidity, burned in full on every collection.",
  },
  ProtocolRevenue: {
    [TAX_TO_TREASURY]: "The protocol's share of each launch's fees, at the rate read from that launch's own contracts (1% of the tax and 10% of the trading fee on the Uniswap v3 launches, and 10% or 30% of every fee on the Uniswap v4 launches), plus the whole early-buy tax and any holder dividends that no eligible holder could receive, which go straight to the protocol.",
    [ARGUS_CREATOR_TO_PROTOCOL]: "The creator's share of the ARGUS token's own tax and trading fees. ARGUS's creator is the protocol, so this is paid to the protocol's wallet, the same one the fee router pays its buyback share to.",
    [LAUNCH_FEES]: "The fee paid in USDC to create a launch.",
  },
  HoldersRevenue: {
    [ARGUS_BURNED]: "The ARGUS side of the trading fees earned by the ARGUS token's own locked liquidity, burned in full on every collection.",
  },
  SupplySideRevenue: {
    [FEES_TO_CREATORS]: "The token creator's share, at that launch's configured weight, paid or credited to the creator. Excludes the ARGUS token's creator share, which goes to the protocol. Takes the remainder of the supply side, so fees equal revenue plus supply-side revenue exactly.",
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
  // Every Portal 3-7 pool is a plain Uniswap v4 pool on Arc carrying a static 1% fee that
  // dexs/uniswap-v4.ts reads straight off the Swap event, and Arc is in its Configs map. Measured
  // over 24h to block 21516182: Argus pools are 326722 of the 640639 Uniswap v4 swaps on Arc
  // and $208k of its $447k fee figure. Portal 8 pools report fee 0 on every Swap (119 of 119 to
  // block 22391750), and so do the newest Portal's, so their fees are not inside that figure. The
  // v3 line's pool fee is inside Uniswap v3's fee figure for Arc.
  doublecounted: true,
  // The first day with a fee, on the retired Uniswap v3 line, whose first launch was at block 18819901,
  // 2026-09-02 18:32:08 UTC. The first Uniswap v4 launch (P3) followed at block 19674581, 2026-09-07.
  start: "2026-09-03",
};

export default adapter;
