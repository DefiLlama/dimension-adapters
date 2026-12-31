import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getCheckpointBeforeWindow, graphqlCall, queryEventNodesInWindow } from "../../helpers/sui";
import { PromisePool } from "@supercharge/promise-pool";
import { getStarknetBlockRange, getStarknetEvents, starknetCall, STARKNET_TRANSFER_SELECTOR } from "../../helpers/starknet";

// Contracts, events and fee rates: https://popularfi.xyz/data/integrators
const START = "2026-09-15";
const POPULAR = "0x918d32f8a0b349584e96113ec425708374161d4798f8c28d63362602831b33ef"; // SUI bonding curves and graduation
const LAUNCH_OPTIONS = "0x1db1337c289900d612897510ea47baddcb631530463fe1ee381480aefa167ad5"; // creator tax events
const QUOTE = "0xfe9f27187eff1c0d1bb236166df360d0c12be4c0bd99d40ce1d3a51771cbe428"; // curves priced in USDC, wBTC, ETH, XAUM and approved memecoins
const BLUEFIN_QUOTE = "0xa318d5042991db2944316dfc038594a355a1352721cb9fdc3b6dbb602932e95a"; // curves priced in memecoins that graduate into Bluefin
const LEND = "0xed3220b79cb14da863fe5cb746a3a69a47c1be4080ddc60b63c1defdff98f8c3"; // popular_p2p lending
const CONFIG = "0xc5ebd57da4387a39b5af7cd149242d437c0d195471b4e0534c08d868e77e7015"; // config::Config, holds the curve fee split

const FEE_WALLET = "0x81a73ddedd642dad2dc375110e7cddefc4a52cb872c2f5c2c1e54ebcf798324a";
// Sends half of each fee it receives to FEE_WALLET, swaps the other half to $POP and burns it, e.g. tx 4x4H51hxZbnYftBYiJRPzzCkTZut37qVY1u4rDwZrr36
const FEE_ROUTER = "0xbee2791557ec2507de9a50d2b69eccd912b8c3ae23de12cc50af8721b691180a";
const FEE_WALLETS = [FEE_WALLET, FEE_ROUTER];
const KEEPER = "0x39b92261afb72aecca4b5d84443e95c2cfb21d7910b78801d8dfb7daf902b8a1";
// Pays gas for wallets without SUI, which repay it to the fee wallet in the same tx; those txs are skipped.
const GAS_SPONSOR = "0x3a3b5fdc0fd212aa2dd61ab8d1c58bc3741705bc24e5099b2d75aee3263c207d";
const OWN_WALLETS = new Set([
  FEE_WALLET,
  FEE_ROUTER,
  "0x9106a25c0e0093c30a143cbe7ef8ae1f9936720d585d16355d4c39b3834caad6", // deployer
  "0x528b697707a6c9037f98b64c9cf2e76e550b00041dcbf743429b521cf9d164d8", // 2-of-3 multisig
  "0x2258eb58ce26517325f86993635ba15dbde17ffeb179b7066f70d7c0665145ba", // Walrus site publisher
]);

// Fee-wallet receipts count only in txs that call one of these package families (original package ids).
const KEEPER_PACKAGES = new Set([
  "0x6917a02c3efd66fe57f813dc4c06bd030465b1ff6f01011bfa32ad94a2eee020", // bundles and open vaults, e.g. tx 8DLu3oro6157mdhvcQJxZXPvqc8JizSmARWNHPQr1HyM
  "0xb10e2b3a89243649f812d681331565ba6715042b935b6d68d3bbdfacd3060977", // DLMM open vaults, e.g. tx 9u3WDMJnJavGr8JRdwvMD8cvqyUXtRKgTe1KSrk5DmUg
  LEND,
  "0x5ca9b9dcbfef0dc82d04ebaace5c7917f407c208c879fcf2d175c9b59b4c9998", // limit, stop and DCA orders
  "0x20ea839b3ddd963aef5bf7cb022b5dc5807a62c78230c59e12a921a01f2d251a", // POP pairs: the keeper's collect pays POPULAR's share
]);
const USER_PACKAGES = new Set([
  ...KEEPER_PACKAGES,
  POPULAR,
  "0xf332e48e1c3ca49e806ebd3cbca0fdb6de213f5906503cffdd7d74a9f28da3e1", // Amped
  "0x5de2cf01feac4de63e94605f74830741d1a8d56efeccf7c9d795e18c4b95c183", // index tokens
  "0xf7805603f871976fe85dd3ce5c9c60f7853805ed97f7813c32ea35b398134bf1", // OTC
  "0x33ec64e9bb369bf045ddc198c81adbf2acab424da37465d95296ee02045d2b17", // Cetus aggregator router, e.g. tx 3K84UBi6f7GQx8eWRAa9FA4YwR4CaJv9WdUykz3FRxLp
  "0x9c2cef371c0e80648136f7ae65378ac9476e3fdb860538d00290e6e4f975b192", // Blast launchpad, e.g. tx 4TVzmTPgPNhMFr5MwysjKNxUYnTtskFoFBiaMSFxAdCA
  "0xd70a8d11582fd1997380bc59bfd56a2f9028ebe11da74514ea3d386258d932fc", // Blast fee split
  "0xb205fea41ccedac051bc66498e6ca68cb802c4a6ea06da12e524bed09c80d9b0", // SuiPump
  "0x7b4163d17ce18b386ee50929ba48fa0a2ecb60304df4b07e26835aa18617cda2", // SuiPump v2
  "0x96a8523e464fdb6c1bb267404621cf47fcd3234d168b724b660995a420b439e3", // SuiPump v3
  "0x97fea95545c04dc73f8174c6195013b100a26e3fa978e7cf8b100a51dfaf8354", // Perpsplexity line 1, e.g. tx EkbTxFVxXMHEUk6Ndk1vsbicihyDk2kxNSWkFWnKevkW
  "0x2649a5407e843c6fd35453e0bd49b364abd8e9fe89af899c6ab9371a4c26dcde", // Perpsplexity line 1 call package
  "0xaedb8c9a905a778e831aeb4928f660210a7a645925348a7c4ec1cb4a6a3fd16e", // Perpsplexity line 2
  "0xefe170ec0be4d762196bedecd7a065816576198a6527c99282a2551aaa7da38c", // Aftermath AMM, direct routes to pools the aggregator misses
  "0x6f60a091637054e23915b8745c0c0d47b1d49618ee3435b5f68eccf6a44fb53d", // Aftermath DAO fee pools
]);

// Elysium: trades of Elysium tokens on the site route through KyberSwap's MetaAggregationRouterV2, which pays POPULAR's
// 0.5% (of the HYPE side) to the fee wallet inside the swap and emits Fee naming it; Swapped names the trader.
// First fee: tx 0xc7c1292e7afd14b35b5681e7278c8ac8e692ace8b88b44cf22103c02a4006a25 (2026-11-29).
const ELYSIUM_START = "2026-11-29";
const ELYSIUM_FEE_WALLET = "0x6a7b559321a8850ec8110f8038c414accfa7ff7d";
const KYBER_ROUTER = "0x6131b5fae19ea4f9d964eac0408e4408b66337b5";
const KYBER_FEE_EVENT = "event Fee(address token, uint256 totalAmount, uint256 totalFee, address[] recipients, uint256[] amounts, bool isBps)";
const KYBER_SWAPPED_EVENT = "event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)";
const ELYSIUM_OWN_WALLETS = new Set([
  ELYSIUM_FEE_WALLET,
  "0x5dbe5c176489b9e2f7330937015daa99b3cebeb9", // team wallet, its trades are self-paid
]);

// Starknet: POPULAR's own launchpad; its curves graduate into Ekubo pools whose extension is POPULAR's graduator.
const STARKNET_START = "2026-12-06";
const STARKNET_LAUNCHPAD = "0x0529a12c1eb987ebf39332b00e438fe702bef668eab2e534cfbbc6fa8ffce151"; // deploy tx 0x048553f07e763258f398579f5c2f61f04cf6945ad7653201427628f7cc6e8fef
// Limit and DCA orders: 0.3% of each fill, in the order's quote coin, to POPULAR (deploy tx 0x025fb5a1c4b2cf58101a215f6a9a6211b1c45a6bcc94e39803ca35d78d7f2445).
const STARKNET_ORDERS = "0x0693684ff5b143c8d65e9d77019fadf0cf2e57eab1d5196b3826228b40c259f2";
// The launchpad's fee_recipient (owner account); also receives the site's 0.3% swap fee, from the trader or as AVNU's integrator fee.
const STARKNET_FEE_TO = "0x053438b5f2e2b2cb5db58b0fd373eb14c73231e1b0176f59e5e3f7534ebea026";
// POPULAR's own accounts (owner, keeper): their orders and trades are self-paid and skipped.
const STARKNET_OWN = new Set([STARKNET_FEE_TO, "0x02848c911a7b1f1b55e2b807f52a378f59fb8d236bf80c0c90f5a2a15802ba03"].map((a) => BigInt(a)));
const STARKNET_SITE_COINS = [ADDRESSES.starknet.STRK, ADDRESSES.starknet.ETH, ADDRESSES.starknet.USDC_CIRCLE, ADDRESSES.starknet.USDT, ADDRESSES.starknet.STRKBTC];
// Site fees count only in trading txs: ones with an event of AVNU's exchange, Ekubo's core or ETP's launchpad.
const STARKNET_VENUES = new Set([
  "0x04270219d365d6b017231b52e92b3fb5d7c8378b05e9abc97724537a80e93b0f", // AVNU exchange
  "0x00000005dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b", // Ekubo core
  "0x04bf1296a4bb7a5ba713d71b31a9f91d0dbbdd9985c3fbf0f9b3b063d7843fd2", // ETP launchpad
].map((a) => BigInt(a)));
// Event and view selectors (sn_keccak of the name).
const SN = {
  launched: "0x17b82d412a5152195545bf11821b5e90723e2341eb3c7af3d98c34dbb171cc5",
  trade: "0x2e0a012a863e6b614014d113e7285b06e30d2999e42e6e03ba2ef6158b0a8f1",
  graduated: "0x36c2bc6e1f3df003a7f84d1a6f715017a63a49e4cf2f4d6c448a3b271423543",
  lpFeesCredited: "0x209a404b0db01f8b525c5c6a2c75bdda663c185b620a94526a22c556486c522",
  curve: "0x2f0ee7dec5167f618066986345e64763b2d91718dfb37f9969a1b0670a83e71",
  curveFees: "0x3ecd87ea73303ea88a2bf92b66604e8ce895b6426f7fdc16598286c7686fc53",
  referrerOf: "0x2af4c262b9d3d335e1c997f0fe2043ff1de720db15dd34b6e458b63ae4265d6",
  orderFilled: "0x351e5a57ea6ca22e3e3cd212680ef7f3b57404609bda942a5e75ba4724b55e0",
};

// A called package's family: its own id plus the original ids its types were defined in.
const families: Record<string, Promise<string[]>> = {};
const familiesOf = (pkg: string) => families[pkg] ??= graphqlCall(`{ package(address: "${pkg}") { typeOrigins { definingId } } }`)
  .then(({ package: p }: any) => {
    if (!p) throw new Error(`popular: no package ${pkg}`);
    return [pkg, ...(p.typeOrigins ?? []).map((t: any) => t.definingId)];
  });
async function callsAny(packages: string[], allowed: Set<string>) {
  for (const pkg of packages) if ((await familiesOf(pkg)).some((f) => allowed.has(f))) return true;
  return false;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const shortType = (repr: string) => repr.replace(/0x0{60,}([0-9a-f]{1,4})::/gi, "0x$1::");

// Type arguments of `Name<A, B>`, split at top-level commas only.
function typeArgs(repr: string): string[] {
  const inner = repr.slice(repr.indexOf("<") + 1, repr.lastIndexOf(">"));
  const args: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "<") depth++;
    else if (inner[i] === ">") depth--;
    else if (inner[i] === "," && depth === 0) { args.push(inner.slice(start, i).trim()); start = i + 1; }
  }
  args.push(inner.slice(start).trim());
  return args.map(shortType);
}

type FeeParams = { trade: bigint; creator: bigint; liquidity: bigint; season: bigint; referral: bigint };

async function feeParamsAt(checkpoint: number): Promise<FeeParams> {
  const { checkpoint: cp } = await graphqlCall(`{ checkpoint(sequenceNumber: ${checkpoint}) { query { object(address: "${CONFIG}") { asMoveObject { contents { json } } } } } }`);
  const p = cp?.query?.object?.asMoveObject?.contents?.json?.params;
  if (!p) throw new Error(`popular: no fee config at checkpoint ${checkpoint}`);
  return { trade: BigInt(p.trade_fee_bps), creator: BigInt(p.creator_bps), liquidity: BigInt(p.liquidity_bps), season: BigInt(p.season_bps), referral: BigInt(p.referral_bps) };
}

// Mirrors `curve::fee_shares`: platform gets what the base fee leaves after creator, liquidity, referral and season;
// a referrer's share comes half from platform, half from season. Above base fee and creator tax is the anti-snipe
// penalty, split half season, half platform.
function feeShares(fee: bigint, tradeSize: bigint, taxBps: bigint, withReferrer: boolean, p: FeeParams) {
  const bps = (rate: bigint) => (tradeSize * rate) / 10_000n;
  const base = min(bps(p.trade), fee);
  const tax = min(bps(taxBps), fee - base);
  const penalty = fee - base - tax;
  let left = base;
  const creator = min(bps(p.creator), left);
  left -= creator;
  const liquidity = min(bps(p.liquidity), left);
  left -= liquidity;
  const referral = withReferrer ? min(bps(p.referral), left) : 0n;
  left -= referral;
  const season = min(bps(p.season) - (withReferrer ? bps(p.referral / 2n) : 0n), left);
  const platform = left - season;
  const penaltySeason = penalty / 2n;
  return { creator: creator + tax, liquidity, referral, season: season + penaltySeason, platform: platform + penalty - penaltySeason };
}

// Creator tax is set at launch and can only be lowered, so a trade pays the lowest value set by then.
async function creatorTaxes(options: FetchOptions) {
  const sinceLaunch = { startTimestamp: Date.parse(START) / 1e3, endTimestamp: options.endTimestamp };
  const steps: Record<string, { timestamp: number; bps: bigint }[]> = {};
  for (const e of await queryEventNodesInWindow(`${LAUNCH_OPTIONS}::curve::LaunchConfigured`, sinceLaunch))
    (steps[e.json.curve_id] ??= []).push({ timestamp: e.timestamp, bps: BigInt(e.json.creator_tax_bps) });
  for (const e of await queryEventNodesInWindow(`${LAUNCH_OPTIONS}::curve::CreatorTaxLowered`, sinceLaunch))
    (steps[e.json.curve_id] ??= []).push({ timestamp: e.timestamp, bps: BigInt(e.json.to_bps) });
  return (curveId: string, timestamp: number) => {
    const set = (steps[curveId] ?? []).filter((s) => s.timestamp <= timestamp).map((s) => s.bps);
    return set.length ? set.reduce(min) : 0n;
  };
}

const quoteCoins: Record<string, Promise<string>> = {};
const quoteCoinOf = (curveId: string) => quoteCoins[curveId] ??= graphqlCall(`{ object(address: "${curveId}") { asMoveObject { contents { type { repr } } } } }`)
  .then(({ object }: any) => {
    const repr: string = object?.asMoveObject?.contents?.type?.repr ?? "";
    if (!repr.includes("::qcurve::QCurve<")) throw new Error(`popular: no quote coin for curve ${curveId}`);
    return typeArgs(repr)[1];
  });

// A transaction's balance changes or commands past the first page of 50.
async function restOf(digest: string, field: "balanceChanges" | "commands", after: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | null = after;
  while (cursor) {
    const query = field === "balanceChanges"
      ? `query ($after: String) { transaction(digest: "${digest}") { effects { balanceChanges(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { owner { address } amount coinType { repr } } } } } }`
      : `query ($after: String) { transaction(digest: "${digest}") { kind { ... on ProgrammableTransaction { commands(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { ... on MoveCallCommand { function { module { package { address } } } } } } } } } }`;
    const { transaction }: any = await graphqlCall(query, { after: cursor });
    const conn = field === "balanceChanges" ? transaction?.effects?.balanceChanges : transaction?.kind?.commands;
    if (!conn) throw new Error(`popular: no ${field} for transaction ${digest}`);
    out.push(...conn.nodes);
    cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  }
  return out;
}

const LABELS = {
  curve: "Bonding curve trading fees",
  graduation: "Graduation fees",
  interest: "Lending interest",
  defaults: "Lending default fees",
  site: "Site trading and service fees",
  keeper: "Open vault, lending and order fees",
  elysium: "Elysium trading fees",
  launch: "Launch fees",
  pool: "Graduated pool fees",
};
const SUPPLY = {
  creator: "Curve fees to creators",
  liquidity: "Curve fees to graduated pool liquidity",
  referral: "Curve fees to referrers",
  season: "Curve fees to trading season rewards",
  graduation: "Graduation fees to creators",
  lenders: "Lending interest to lenders",
  pool: "Graduated pool fees to creators",
  callers: "Graduation and harvest rewards to callers",
};
const HOLDERS = {
  buyback: "Fees to $POP buyback and burn",
};
const REVENUE = {
  curve: "Bonding curve trading fees to POPULAR",
  graduation: "Graduation fees to POPULAR",
  interest: "Lending interest to POPULAR",
  defaults: "Lending default fees to POPULAR",
  site: "Site trading and service fees to POPULAR",
  keeper: "Open vault, lending and order fees to POPULAR",
  elysium: "Elysium trading fees to POPULAR",
  launch: "Launch fees to POPULAR",
  pool: "Graduated pool fees to POPULAR",
};

// Elysium getLogs can return the same log twice when it splits a range (as in fees/kleos-launchpad.ts).
const dedupeLogs = (logs: any[]) => {
  const seen = new Set<string>();
  return logs.filter((log) => {
    const key = `${String(log.transactionHash).toLowerCase()}-${Number(log.logIndex)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

async function fetchElysium(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const [feeLogs, swapLogs] = await Promise.all([
    options.getLogs({ target: KYBER_ROUTER, eventAbi: KYBER_FEE_EVENT, onlyArgs: false }),
    options.getLogs({ target: KYBER_ROUTER, eventAbi: KYBER_SWAPPED_EVENT, onlyArgs: false }),
  ]);
  const trader: Record<string, string> = {};
  for (const log of dedupeLogs(swapLogs)) trader[String(log.transactionHash).toLowerCase()] = String(log.args.sender).toLowerCase();
  for (const log of dedupeLogs(feeLogs)) {
    const sender = trader[String(log.transactionHash).toLowerCase()];
    if (!sender || ELYSIUM_OWN_WALLETS.has(sender)) continue;
    const { token, totalAmount, recipients, amounts, isBps } = log.args;
    recipients.forEach((recipient: string, i: number) => {
      if (recipient.toLowerCase() !== ELYSIUM_FEE_WALLET) return;
      // With isBps the amounts are basis points of totalAmount (the site sends 50 = 0.5%), otherwise token amounts.
      const amount = isBps ? (BigInt(totalAmount) * BigInt(amounts[i])) / 10_000n : BigInt(amounts[i]);
      if (String(token).toLowerCase() === ADDRESSES.GAS_TOKEN_2.toLowerCase()) dailyFees.addGasToken(amount, LABELS.elysium);
      else dailyFees.add(token, amount, LABELS.elysium);
    });
  }
  const dailyRevenue = options.createBalances();
  dailyRevenue.addBalances(dailyFees, REVENUE.elysium);
  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue: options.createBalances(),
  };
}

const snAddr = (v: string) => `0x${BigInt(v).toString(16).padStart(64, "0")}`;
// Cairo serde: a u256 is two felts (low, high).
const u256 = (data: string[], i: number) => BigInt(data[i]) + (BigInt(data[i + 1]) << 128n);

const snView = (selector: string, calldata: string[], block: number): Promise<string[]> => starknetCall("starknet_call", [
  { contract_address: STARKNET_LAUNCHPAD, entry_point_selector: selector, calldata }, { block_number: block },
]);

// launchpad.cairo split_fee: creator, liquidity and (with a referrer) referral shares of the trade size come out of the
// base fee, the creator tax goes to the creator, and the rest, anti-snipe fee included, to POPULAR.
function snFeeShares(fee: bigint, size: bigint, [feeBps, creatorBps, liquidityBps, referralBps, taxBps]: bigint[], withReferrer: boolean) {
  const bps = (rate: bigint) => (size * rate) / 10_000n;
  const base = min(bps(feeBps), fee);
  const tax = min(bps(taxBps), fee - base);
  const creator = min(bps(creatorBps), base);
  const liquidity = min(bps(liquidityBps), base - creator);
  const referral = withReferrer ? min(bps(referralBps), base - creator - liquidity) : 0n;
  return { creator: creator + tax, liquidity, referral, platform: fee - creator - tax - liquidity - referral };
}

async function fetchStarknet(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  const events = await getStarknetEvents({
    fromBlock, toBlock, address: STARKNET_LAUNCHPAD,
    keys: [[SN.launched, SN.trade, SN.graduated, SN.lpFeesCredited]],
  });
  const isEvent = (keys: string[], selector: string) => BigInt(keys[0]) === BigInt(selector);

  // Each token's quote and fee split, and each trader's referrer, as of the window end.
  const tokens = [...new Set(events.map((e) => e.keys[1]))];
  const traders = [...new Set(events.filter((e) => isEvent(e.keys, SN.trade)).map((e) => e.keys[2]))];
  const quotes: Record<string, string> = {};
  const curveFees: Record<string, bigint[]> = {};
  const hasReferrer: Record<string, boolean> = {};
  const inPool = <T>(items: T[], fn: (item: T) => Promise<void>) => PromisePool.withConcurrency(10).for(items)
    .handleError((e) => { throw e; }).process(fn);
  await inPool(tokens, async (token) => {
    quotes[token] = snAddr((await snView(SN.curve, [token], toBlock))[1]);
    curveFees[token] = (await snView(SN.curveFees, [token], toBlock)).map(BigInt);
  });
  await inPool(traders, async (trader) => {
    hasReferrer[trader] = BigInt((await snView(SN.referrerOf, [trader], toBlock))[0]) !== 0n;
  });

  for (const { keys, data } of events) {
    const token = keys[1];
    const quote = quotes[token];
    if (isEvent(keys, SN.launched)) {
      // data: quote, then the name, symbol and uri ByteArrays (word count, words, pending word, pending length)
      let i = 1;
      for (let k = 0; k < 3; k++) i += Number(data[i]) + 3;
      const launchFee = u256(data, i + 5); // after v_quote, v_tok, tokens_for_sale, lp_tokens, target_raise
      dailyFees.add(quote, launchFee, LABELS.launch);
      dailyRevenue.add(quote, launchFee, REVENUE.launch);
    } else if (isEvent(keys, SN.trade)) {
      // data: recipient, is_buy, quote_amount, token_amount, fee
      const isBuy = BigInt(data[1]) !== 0n;
      const quoteAmount = u256(data, 2);
      const fee = u256(data, 6);
      const size = isBuy ? quoteAmount : quoteAmount + fee;
      const s = snFeeShares(fee, size, curveFees[token], hasReferrer[keys[2]]);
      dailyFees.add(quote, fee, LABELS.curve);
      dailyRevenue.add(quote, s.platform, REVENUE.curve);
      dailySupplySideRevenue.add(quote, s.creator, SUPPLY.creator);
      dailySupplySideRevenue.add(quote, s.liquidity, SUPPLY.liquidity);
      dailySupplySideRevenue.add(quote, s.referral, SUPPLY.referral);
    } else if (isEvent(keys, SN.graduated)) {
      // data: graduator, pool_quote, pool_tokens, grad_fee, reward
      const gradFee = u256(data, 5);
      const reward = u256(data, 7);
      dailyFees.add(quote, gradFee + reward, LABELS.graduation);
      dailyRevenue.add(quote, gradFee, REVENUE.graduation);
      dailySupplySideRevenue.add(quote, reward, SUPPLY.callers);
    } else if (isEvent(keys, SN.lpFeesCredited)) {
      // Quote side of the graduated pool's fees; the token side is burned. data: amount, to_creator, to_platform, reward
      const [amount, toCreator, toPlatform, reward] = [0, 2, 4, 6].map((i) => u256(data, i));
      dailyFees.add(quote, amount, LABELS.pool);
      dailyRevenue.add(quote, toPlatform, REVENUE.pool);
      dailySupplySideRevenue.add(quote, toCreator, SUPPLY.pool);
      dailySupplySideRevenue.add(quote, reward, SUPPLY.callers);
    }
  }

  // OrderFilled keys: selector, id, owner. data: filler, amount_in, out, fee, fee_token, sold, bought (u256s are two felts).
  const fills = await getStarknetEvents({ fromBlock, toBlock, address: STARKNET_ORDERS, keys: [[SN.orderFilled]] });
  for (const { keys, data } of fills) {
    if (STARKNET_OWN.has(BigInt(keys[2]))) continue;
    const fee = u256(data, 5);
    const feeToken = snAddr(data[7]);
    dailyFees.add(feeToken, fee, LABELS.keeper);
    dailyRevenue.add(feeToken, fee, REVENUE.keeper);
  }

  // Site swap fees: inflows to the fee recipient in trading txs not sent by POPULAR's own accounts. The launchpad's and
  // the orders contract's transfers are counted above from their events.
  const inflows: { coin: string; tx: string; from: bigint; amount: bigint }[] = [];
  await inPool(STARKNET_SITE_COINS, async (coin) => {
    for (const { keys, data, transaction_hash } of await getStarknetEvents({ fromBlock, toBlock, address: coin, keys: [[STARKNET_TRANSFER_SELECTOR], [], [STARKNET_FEE_TO]] }))
      inflows.push({ coin, tx: transaction_hash, from: BigInt(keys[1]), amount: u256(data, 0) });
  });
  // WBTC still emits the legacy Transfer (from, to, amount all in data), so it can't be filtered by recipient.
  for (const { data, transaction_hash } of await getStarknetEvents({ fromBlock, toBlock, address: ADDRESSES.starknet.WBTC, keys: [[STARKNET_TRANSFER_SELECTOR]] }))
    if (BigInt(data[1]) === BigInt(STARKNET_FEE_TO)) inflows.push({ coin: ADDRESSES.starknet.WBTC, tx: transaction_hash, from: BigInt(data[0]), amount: u256(data, 2) });
  const notFees = new Set([BigInt(STARKNET_LAUNCHPAD), BigInt(STARKNET_ORDERS), ...STARKNET_OWN]);
  const candidates = inflows.filter((t) => !notFees.has(t.from));
  const tradingTxs = new Set<string>();
  await inPool([...new Set(candidates.map((t) => t.tx))], async (tx) => {
    const [{ sender_address }, { events }] = await Promise.all([
      starknetCall("starknet_getTransactionByHash", [tx]), starknetCall("starknet_getTransactionReceipt", [tx]),
    ]);
    if (sender_address && !STARKNET_OWN.has(BigInt(sender_address)) && events.some((e: any) => STARKNET_VENUES.has(BigInt(e.from_address))))
      tradingTxs.add(tx);
  });
  for (const t of candidates) {
    if (!tradingTxs.has(t.tx)) continue;
    dailyFees.add(t.coin, t.amount, LABELS.site);
    dailyRevenue.add(t.coin, t.amount, REVENUE.site);
  }
  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const [{ sequenceNumber: fromCp }, { sequenceNumber: toCp }] = await Promise.all([
    getCheckpointBeforeWindow(options.startTimestamp),
    getCheckpointBeforeWindow(options.endTimestamp),
  ]);

  // `sui_amount` / `quote_amount` is the trade size the fee shares apply to, `fee` what was charged.
  const params = await feeParamsAt(toCp);
  const taxAt = await creatorTaxes(options);
  const curveTrades = async (type: string, amountField: string, coinOf: (curveId: string) => Promise<string>) => {
    for (const { json, timestamp } of await queryEventNodesInWindow(type, options)) {
      const coin = await coinOf(json.curve_id);
      const fee = BigInt(json.fee);
      const s = feeShares(fee, BigInt(json[amountField]), taxAt(json.curve_id, timestamp), json.referrer != null, params);
      dailyFees.add(coin, fee, LABELS.curve);
      dailyRevenue.add(coin, s.platform, REVENUE.curve);
      dailySupplySideRevenue.add(coin, s.creator, SUPPLY.creator);
      dailySupplySideRevenue.add(coin, s.liquidity, SUPPLY.liquidity);
      dailySupplySideRevenue.add(coin, s.referral, SUPPLY.referral);
      dailySupplySideRevenue.add(coin, s.season, SUPPLY.season);
    }
  };
  await curveTrades(`${POPULAR}::curve::Traded`, "sui_amount", async () => ADDRESSES.sui.SUI);
  await curveTrades(`${QUOTE}::qcurve::QuoteTraded`, "quote_amount", quoteCoinOf);

  const graduations = async (type: string, coinOf: (json: any) => Promise<string>) => {
    for (const { json } of await queryEventNodesInWindow(type, options)) {
      const coin = await coinOf(json);
      dailyFees.add(coin, BigInt(json.creator_fee) + BigInt(json.platform_fee), LABELS.graduation);
      dailyRevenue.add(coin, json.platform_fee, REVENUE.graduation);
      dailySupplySideRevenue.add(coin, json.creator_fee, SUPPLY.graduation);
    }
  };
  await graduations(`${POPULAR}::graduation::Graduated`, async () => ADDRESSES.sui.SUI);
  await graduations(`${QUOTE}::qgraduation::QuoteGraduated`, (json) => quoteCoinOf(json.curve_id));
  await graduations(`${BLUEFIN_QUOTE}::qgraduation_bluefin::QuoteGraduatedOnBluefin`, (json) => quoteCoinOf(json.curve_id));

  // POPULAR's lending cuts also land in the fee wallet in the same tx; they are subtracted from its receipts below.
  // Loans POPULAR's own wallets borrow are self-paid and skipped.
  const lendingCuts: Record<string, bigint> = {};
  const cutLabels: Record<string, string> = {}; // revenue label of each digest:coin lending cut
  const addCut = (digest: string, coin: string, cut: bigint, label: string) => {
    lendingCuts[`${digest}:${coin}`] = (lendingCuts[`${digest}:${coin}`] ?? 0n) + cut;
    cutLabels[`${digest}:${coin}`] = label;
  };
  const repayments: [string, number][] = [[`${LEND}::loan::LoanRepaid`, 1], [`${LEND}::safe::SafeRepaid`, 0]]; // index of the loan coin
  for (const [eventType, loanCoinArg] of repayments) {
    for (const { json, type, digest } of await queryEventNodesInWindow(eventType, options)) {
      if (OWN_WALLETS.has(json.borrower)) continue;
      const coin = typeArgs(type)[loanCoinArg];
      const interest = BigInt(json.interest), cut = BigInt(json.platform_cut);
      dailyFees.add(coin, interest, LABELS.interest);
      dailyRevenue.add(coin, cut, REVENUE.interest);
      dailySupplySideRevenue.add(coin, interest - cut, SUPPLY.lenders);
      addCut(digest, coin, cut, REVENUE.interest);
    }
  }
  for (const { json, type, digest } of await queryEventNodesInWindow(`${LEND}::loan::LoanDefaulted`, options)) {
    if (OWN_WALLETS.has(json.borrower)) continue;
    const coin = typeArgs(type)[0]; // collateral coin
    dailyFees.add(coin, json.platform_cut, LABELS.defaults);
    dailyRevenue.add(coin, json.platform_cut, REVENUE.defaults);
    addCut(digest, coin, BigInt(json.platform_cut), REVENUE.defaults);
  }

  const dailyHoldersRevenue = options.createBalances();
  // The buyback half of each fee router receipt, by the revenue label it was counted under (netted out of ProtocolRevenue there).
  const buybackByLabel: Record<string, ReturnType<typeof options.createBalances>> = {};
  const addBuyback = (coin: string, amount: bigint, label: string) => {
    if (amount <= 0n) return;
    dailyHoldersRevenue.add(coin, amount, HOLDERS.buyback);
    (buybackByLabel[label] ??= options.createBalances()).add(coin, amount);
  };
  for (const wallet of FEE_WALLETS) {
    let after: string | null = null;
    while (true) {
      const { transactions }: any = await graphqlCall(`query ($after: String) {
        transactions(first: 50, after: $after, filter: { affectedAddress: "${wallet}", afterCheckpoint: ${fromCp}, beforeCheckpoint: ${toCp + 1} }) {
          pageInfo { hasNextPage endCursor }
          nodes {
            digest
            sender { address }
            gasInput { gasSponsor { address } }
            effects { status balanceChanges(first: 50) { pageInfo { hasNextPage endCursor } nodes { owner { address } amount coinType { repr } } } }
            kind { ... on ProgrammableTransaction { commands(first: 50) { pageInfo { hasNextPage endCursor } nodes { ... on MoveCallCommand { function { module { package { address } } } } } } } }
          }
        }
      }`, { after });
      for (const tx of transactions.nodes) {
        const sender = tx.sender?.address;
        if (tx.effects?.status !== "SUCCESS" || !sender || OWN_WALLETS.has(sender)) continue;
        if (tx.gasInput?.gasSponsor?.address === GAS_SPONSOR) continue;

        const commandsConn = tx.kind?.commands;
        const commands = [...(commandsConn?.nodes ?? [])];
        if (commandsConn?.pageInfo?.hasNextPage) commands.push(...await restOf(tx.digest, "commands", commandsConn.pageInfo.endCursor));
        const packages = [...new Set<string>(commands.filter((c: any) => c.function).map((c: any) => c.function.module.package.address))];

        const isKeeper = sender === KEEPER;
        if (!await callsAny(packages, isKeeper ? KEEPER_PACKAGES : USER_PACKAGES)) continue;
        const [label, revenueLabel] = isKeeper ? [LABELS.keeper, REVENUE.keeper] : [LABELS.site, REVENUE.site];

        const changesConn = tx.effects.balanceChanges;
        const changes = [...(changesConn?.nodes ?? [])];
        if (changesConn?.pageInfo?.hasNextPage) changes.push(...await restOf(tx.digest, "balanceChanges", changesConn.pageInfo.endCursor));
        for (const change of changes) {
          if (change.owner?.address !== wallet || BigInt(change.amount) <= 0n) continue;
          const coin = shortType(change.coinType.repr);
          const key = `${tx.digest}:${coin}`;
          const counted = min(lendingCuts[key] ?? 0n, BigInt(change.amount));
          lendingCuts[key] = (lendingCuts[key] ?? 0n) - counted;
          const amount = BigInt(change.amount) - counted;
          if (wallet === FEE_ROUTER) {
            addBuyback(coin, counted / 2n, cutLabels[key]);
            addBuyback(coin, amount / 2n, revenueLabel);
          }
          if (amount <= 0n) continue;
          dailyFees.add(coin, amount, label);
          dailyRevenue.add(coin, amount, revenueLabel);
        }
      }
      if (!transactions.pageInfo.hasNextPage) break;
      after = transactions.pageInfo.endCursor;
    }
  }

  // The buyback is paid out of POPULAR's revenue: ProtocolRevenue = Revenue - HoldersRevenue.
  const dailyProtocolRevenue = dailyRevenue.clone();
  for (const [label, buyback] of Object.entries(buybackByLabel)) dailyProtocolRevenue.subtract(buyback, label);
  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  };
}

const methodology = {
  Fees: "Trading fees on POPULAR bonding curves (1% plus any creator tax and the anti-snipe fee of a launch's first seconds), the 1% graduation fee, interest and default fees on POPULAR lending, and fees paid to POPULAR's fee wallets for trades routed through the site (Cetus aggregator, Blast, SuiPump, Perpsplexity), OTC, index tokens, orders, loan openings, launches, POP pairs and open vaults; excludes gas-sponsored trades and loans taken by POPULAR's own wallets. On Elysium: the 0.5% fee on trades routed through KyberSwap from the site, excluding POPULAR's own wallets. On Starknet: trading fees on POPULAR bonding curves (1% plus any creator tax and the anti-snipe fee of a launch's first seconds), the launch fee (about $1 in the curve's quote), the 2% graduation fee plus the 0.1% reward to the graduation caller, the quote side of the 1% fees of graduated Ekubo pools collected by POPULAR's graduator, the 0.3% fee on limit and DCA orders POPULAR's keeper fills, and the 0.3% site fee on trades routed from the site (other launchpads' tokens, paying or selling in another coin, swaps) paid in STRK, ETH, USDC, USDT, WBTC or strkBTC, excluding POPULAR's own accounts.",
  UserFees: "Fees paid by traders, token launchers, borrowers and open vault depositors.",
  Revenue: "POPULAR's share: 0.3% of curve trades (0.25% with a referrer) plus half of the anti-snipe fee, 0.4% of a graduating raise, 10% of lending interest, lending default fees, and everything paid to its fee wallets (Sui and Elysium). On Starknet: 0.4% of curve trades (0.3% with a referrer) plus the anti-snipe fee, launch fees, the 2% graduation fee, 45% of graduated pool fees, all order fees and all site fees.",
  ProtocolRevenue: "POPULAR's share of curve, launch, graduation, graduated pool and lending fees plus everything paid to its fee wallets, less the half of its fee router's receipts spent on $POP buybacks since 2026-12-15.",
  HoldersRevenue: "Since 2026-12-15, half of what POPULAR's fee router receives (site trading fees, orders, OTC, index tokens, lending, vaults and POP pairs) is swapped to $POP every hour and burned.",
  SupplySideRevenue: "Curve fees to creators (0.5% plus the creator tax), referrers (0.1%), the trading season rewards pool (0.1% plus half of the anti-snipe fee) and the graduated pool's liquidity (0.1%), 0.6% of a graduating raise to the creator, and 90% of lending interest to lenders. On Starknet: curve fees to creators (0.5% plus the creator tax), referrers (0.1%) and the graduated pool's liquidity (0.1%), half of graduated pool fees to creators, and the graduation (0.1% of the raise) and harvest (5% of pool fees) rewards to their callers.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.SUI]: { fetch, start: START },
    [CHAIN.ELYSIUM]: { fetch: fetchElysium, start: ELYSIUM_START },
    [CHAIN.STARKNET]: { fetch: fetchStarknet, start: STARKNET_START },
  },
  methodology,
  breakdownMethodology: {
    Fees: {
      [LABELS.curve]: "Fees charged on buys and sells against POPULAR bonding curves, including creator tax and the anti-snipe fee.",
      [LABELS.graduation]: "1% of the raise taken when a curve graduates to its Cetus pool on Sui (a curve quoted in a memecoin: its Bluefin pool); on Starknet 2% of the raise plus the 0.1% graduation caller reward when it graduates to its Ekubo pool.",
      [LABELS.interest]: "Interest paid on repaid P2P and vault loans.",
      [LABELS.defaults]: "POPULAR's cut of a defaulted P2P loan's collateral.",
      [LABELS.site]: "Fees paid to POPULAR's fee wallets in users' transactions: trades routed through the site, OTC, index tokens, orders, loan openings and launches; on Starknet the 0.3% fee on trades routed from the site through AVNU, Ekubo or ETP.",
      [LABELS.keeper]: "POPULAR's share of open vault and POP pair pool fees, lending fees on sold collateral and the fee of orders its keeper fills (on Starknet 0.3% of each limit or DCA fill, in the order's quote coin).",
      [LABELS.elysium]: "0.5% of the HYPE side of Elysium token trades routed through KyberSwap from the site, paid by the router to POPULAR's Elysium fee wallet.",
      [LABELS.launch]: "Launch fee of about $1, paid in the curve's quote when a token launches on Starknet.",
      [LABELS.pool]: "Quote side of the 1% fees of graduated Starknet tokens' Ekubo pools, collected by POPULAR's graduator when harvested; the token side is burned.",
    },
    Revenue: {
      [REVENUE.curve]: "Platform share of curve trading fees plus half of the anti-snipe fee (all of it on Starknet).",
      [REVENUE.graduation]: "0.4% of a graduating raise on Sui, 2% on Starknet.",
      [REVENUE.interest]: "POPULAR's 10% of the interest on repaid loans.",
      [REVENUE.defaults]: "All lending default fees.",
      [REVENUE.site]: "All site trading and service fees.",
      [REVENUE.keeper]: "All open vault, POP pair, lending and order fees collected by the keeper.",
      [REVENUE.elysium]: "All Elysium trading fees.",
      [REVENUE.launch]: "All Starknet launch fees.",
      [REVENUE.pool]: "POPULAR's half of graduated pool fees less the 10% of that half paid to the harvest caller.",
    },
    ProtocolRevenue: {
      [REVENUE.curve]: "Platform share of curve trading fees plus half of the anti-snipe fee (all of it on Starknet), kept by POPULAR.",
      [REVENUE.graduation]: "0.4% of a graduating raise on Sui, 2% on Starknet, kept by POPULAR.",
      [REVENUE.interest]: "POPULAR's 10% of the interest on repaid loans, less the half spent on $POP buybacks since 2026-12-15.",
      [REVENUE.defaults]: "Lending default fees, less the half spent on $POP buybacks since 2026-12-15.",
      [REVENUE.site]: "Site trading and service fees, less the half spent on $POP buybacks on Sui since 2026-12-15.",
      [REVENUE.keeper]: "Open vault, POP pair, lending and order fees collected by the keeper, less the half spent on $POP buybacks on Sui since 2026-12-15.",
      [REVENUE.elysium]: "All Elysium trading fees, kept by POPULAR.",
      [REVENUE.launch]: "All Starknet launch fees, kept by POPULAR.",
      [REVENUE.pool]: "POPULAR's half of graduated pool fees less the 10% of that half paid to the harvest caller.",
    },
    HoldersRevenue: {
      [HOLDERS.buyback]: "Half of each receipt of POPULAR's fee router, swapped to $POP through the Cetus aggregator and burned (coin_registry::burn).",
    },
    SupplySideRevenue: {
      [SUPPLY.creator]: "Creator share of curve trading fees plus any creator tax, routed by the token's fee mode to the creator, a buyback and burn or holders.",
      [SUPPLY.liquidity]: "Share of curve trading fees added to the token's pool when it graduates (on Starknet, what the pool cannot take funds the token's buybacks).",
      [SUPPLY.referral]: "Share of curve trading fees accrued to referrers.",
      [SUPPLY.season]: "Share of curve trading fees and half of the anti-snipe fee paid out to traders as season rewards.",
      [SUPPLY.graduation]: "0.6% of a graduating raise, paid to the creator.",
      [SUPPLY.lenders]: "The lender's 90% of the interest on repaid loans.",
      [SUPPLY.pool]: "Half of graduated pool fees, routed by the token's fee mode like the creator's curve fees.",
      [SUPPLY.callers]: "0.1% of a graduating raise to whoever graduates a Starknet curve and 5% of graduated pool fees to whoever harvests them.",
    },
  },
};

export default adapter;
