import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { addAsset, ALGO_ASSET_ID, walk } from "../../helpers/haystack";

// Qwoop: bonding-curve launchpad and trading terminal on Algorand. Open source: https://github.com/qwoopfun/qwoop
// Every app id and address below is in contracts/deploy/deployments/*mainnet.json of that repo.

// QwoopFactory (qwoop-factory/1.1): every bonding curve, immutable. 1% fee on every curve trade, split 60% to the
// token's creator, 30% to the platform (QwoopBuyback), 10% to the token's liquidity fund (added to its Tinyman v2 pool
// at graduation, LP locked forever). 10 ALGO launch fee to the platform.
// Source: contracts/smart_contracts/qwoop_factory/contract.algo.ts (FEE_BPS, CREATOR_SHARE_BPS, PLATFORM_SHARE_BPS, LAUNCH_FEE)
const FACTORY_APP_ID = 3802288143;
const LAUNCH_FEE = 10_000_000; // microALGO

// QwoopBuyback: pulls the platform fees, keeps `tb` bps (fixed at creation, 2000 = 20%) for the treasury and buys
// $QWOOP with the rest, which it sends to the BurnVault (no way out). The rate is read from the contract.
const BUYBACK_APP_ID = 3802287944;
const BUYBACK_ADDRESS = "AEBR4GJBCZNDIRH4EHLXGC3J6IYXBH74REONLBCWBSNHIV62RS7RHNH7RE";

// QwoopOrders v2: limit orders, 1% fee on a fill, paid to the treasury fixed at create. Every order also pays a
// 10,000 microALGO execution deposit: a fill or an expiry pays it to the account that called it, a cancel back to the owner.
// Source: contracts/smart_contracts/qwoop_orders/contract.algo.ts (EXEC_DEPOSIT)
const ORDERS_APP_ID = 3816385589;
const EXEC_DEPOSIT = 10_000n; // microALGO

const TREASURY_ADDRESS = "RIVA7IW4GABEUIL67JV6HUOZGE72GGUJVNBVFQ2DXRKDLFVLXFZ5ZA5TYQ";

// Qwoop Terminal: swaps on Tinyman v2 / Pact pools built by the Qwoop API carry the Terminal fee (1%, 0.8% for wallets
// holding 100,000 $QWOOP) as plain payments in the swap group, each with a note:
//   "qwoop/terminal-fee" to the treasury (to QwoopBuyback on 2026-12-06, the first day), "qwoop/ref/<level>" to referrers,
//   "qwoop/call/<post>" to the author of a call the trader liked. Source: apps/api/src/routes/tx.ts
const TERMINAL_FEE_NOTE = "qwoop/terminal-fee";
const SHARE_NOTE_PREFIXES = ["qwoop/ref/", "qwoop/call/"];

// ARC-28 events: first 4 bytes of sha512/256 of the signature, then the ARC-4 encoded fields
const EVENTS = {
  // Traded(uint64 asset,address trader,bool isBuy,uint64 algo,uint64 tokens,uint64 feeCreator,uint64 feePlatform,uint64 feeLiquidity,uint64 realAlgo,uint64 tokenReserve)
  TRADED: { selector: "3906cca0", length: 101, feeCreator: 61, feePlatform: 69, feeLiquidity: 77 },
  // CreatorBought(uint64 asset,address creator,uint64 algo,uint64 tokens,uint64 feeCreator,uint64 feePlatform,uint64 feeLiquidity,uint64 realAlgo,uint64 tokenReserve)
  CREATOR_BOUGHT: { selector: "4f3a7f37", length: 100, feeCreator: 60, feePlatform: 68, feeLiquidity: 76 },
  // WindowSettled(uint64 asset,uint64 deposits,uint64 algoSpent,uint64 tokens,uint64 refund,uint64 feeCreator,uint64 feePlatform,uint64 feeLiquidity,uint64 realAlgo,uint64 tokenReserve)
  WINDOW_SETTLED: { selector: "8cfefd5f", length: 84, feeCreator: 44, feePlatform: 52, feeLiquidity: 60 },
  // Launched(uint64 launchId,uint64 asset,address creator,uint64 creatorBuy,uint64 round)
  LAUNCHED: { selector: "56d3c3c5", length: 68 },
  // OrderFilled(uint64 id,address owner,uint64 side,uint64 asset,uint64 amountIn,uint64 out,uint64 fee,address filler), fee in microALGO
  ORDER_FILLED: { selector: "7fea853c", length: 116, fee: 76 },
  // OrderClosed(uint64 id,address owner,bool expired): expired is the last byte (0x80 = true)
  ORDER_CLOSED: { selector: "41605d2b", length: 45, expired: 44 },
};

const LABELS = {
  CURVE_FEES: "Bonding Curve Trading Fees",
  LAUNCH_FEES: "Token Launch Fees",
  TERMINAL_FEES: "Terminal Trading Fees",
  ORDER_FEES: "Limit Order Fees",
  ORDER_EXECUTION: "Limit Order Execution Deposits",
  CURVE_FEES_TO_CREATORS: "Bonding Curve Fees To Token Creators",
  CURVE_FEES_TO_LIQUIDITY: "Bonding Curve Fees To Token Liquidity",
  TERMINAL_FEES_TO_REFERRERS: "Terminal Fees To Referrers",
  ORDER_EXECUTION_TO_FILLERS: "Limit Order Execution Deposits To Fillers",
  CURVE_FEES_TO_PROTOCOL: "Bonding Curve Fees To Protocol",
  LAUNCH_FEES_TO_PROTOCOL: "Token Launch Fees To Protocol",
  TERMINAL_FEES_TO_PROTOCOL: "Terminal Fees To Protocol",
  ORDER_FEES_TO_PROTOCOL: "Limit Order Fees To Protocol",
  FEES_TO_TREASURY: "Fees To Treasury",
  BUY_BACK: METRIC.TOKEN_BUY_BACK,
};

type IndexerTxn = {
  id?: string;
  group?: string;
  sender: string;
  note?: string;
  logs?: string[];
  "payment-transaction"?: { receiver: string; amount: number };
  "application-transaction"?: { "application-id": number };
  "inner-txns"?: IndexerTxn[];
};

const toRFC3339 = (timestamp: number) => new Date(timestamp * 1000).toISOString();

// Transactions of the window [startTimestamp, endTimestamp): the indexer's after-time and before-time are both exclusive
async function* indexerTxns(params: Record<string, string | number>, startTimestamp: number, endTimestamp: number): AsyncGenerator<IndexerTxn> {
  const seen = new Set<string>();
  let next: string | undefined = undefined;
  do {
    const res: any = await sdk.chains.algorand.lookupTransactions({
      params: { ...params, "after-time": toRFC3339(startTimestamp - 1), "before-time": toRFC3339(endTimestamp), limit: 1000, next },
    });
    const txns: IndexerTxn[] = res.transactions || [];
    for (const txn of txns) {
      if (txn.id && seen.has(txn.id)) continue;
      if (txn.id) seen.add(txn.id);
      yield txn;
    }
    next = txns.length ? res["next-token"] : undefined;
  } while (next);
}

// ARC-28 logs of an app, from its calls in the window, top-level or inner
async function appEvents(appId: number, startTimestamp: number, endTimestamp: number): Promise<Buffer[]> {
  const logs: Buffer[] = [];
  for await (const root of indexerTxns({ "application-id": appId }, startTimestamp, endTimestamp)) {
    walk(root as any, (txn: IndexerTxn) => {
      if (txn["application-transaction"]?.["application-id"] !== appId) return;
      for (const log of txn.logs || []) logs.push(Buffer.from(log, "base64"));
    });
  }
  return logs;
}

const isEvent = (log: Buffer, event: { selector: string; length: number }) =>
  log.length === event.length && log.subarray(0, 4).toString("hex") === event.selector;
const u64 = (log: Buffer, offset: number) => log.readBigUInt64BE(offset);
const notePrefix = (note: string) => Buffer.from(note).toString("base64");
const noteOf = (txn: IndexerTxn) => Buffer.from(txn.note || "", "base64").toString("utf8");

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const add = (balances: typeof dailyFees, amount: bigint, label: string) => addAsset(balances, ALGO_ASSET_ID, amount, label);

  // the buyback's treasury share (bps), immutable: what goes to QwoopBuyback is split between the treasury and buy-and-burn
  const { tb: treasuryBps } = await sdk.chains.algorand.getAppGlobalState({ appId: BUYBACK_APP_ID });
  if (typeof treasuryBps !== "number") throw new Error("qwoop: buyback treasury share not found");
  const toBuyback = (amount: bigint) => {
    const treasury = (amount * BigInt(treasuryBps)) / 10_000n;
    add(dailyProtocolRevenue, treasury, LABELS.FEES_TO_TREASURY);
    add(dailyHoldersRevenue, amount - treasury, LABELS.BUY_BACK);
  };

  // bonding curves: every trade, the creator's first buy and the launch window settlement carry the fee split
  let curveCreator = 0n, curvePlatform = 0n, curveLiquidity = 0n, launches = 0n;
  for (const log of await appEvents(FACTORY_APP_ID, startTimestamp, endTimestamp)) {
    for (const event of [EVENTS.TRADED, EVENTS.CREATOR_BOUGHT, EVENTS.WINDOW_SETTLED]) {
      if (!isEvent(log, event)) continue;
      curveCreator += u64(log, event.feeCreator);
      curvePlatform += u64(log, event.feePlatform);
      curveLiquidity += u64(log, event.feeLiquidity);
    }
    if (isEvent(log, EVENTS.LAUNCHED)) launches++;
  }
  add(dailyFees, curveCreator + curvePlatform + curveLiquidity, LABELS.CURVE_FEES);
  add(dailySupplySideRevenue, curveCreator, LABELS.CURVE_FEES_TO_CREATORS);
  add(dailySupplySideRevenue, curveLiquidity, LABELS.CURVE_FEES_TO_LIQUIDITY);
  add(dailyRevenue, curvePlatform, LABELS.CURVE_FEES_TO_PROTOCOL);
  toBuyback(curvePlatform);

  const launchFees = launches * BigInt(LAUNCH_FEE);
  add(dailyFees, launchFees, LABELS.LAUNCH_FEES);
  add(dailyRevenue, launchFees, LABELS.LAUNCH_FEES_TO_PROTOCOL);
  toBuyback(launchFees);

  // limit orders: the fill fee goes to the treasury; the execution deposit of a filled or expired order goes to the
  // account that filled or expired it (a cancelled order gets its deposit back, so it is not counted)
  let orderFees = 0n, executions = 0n;
  for (const log of await appEvents(ORDERS_APP_ID, startTimestamp, endTimestamp)) {
    if (isEvent(log, EVENTS.ORDER_FILLED)) {
      orderFees += u64(log, EVENTS.ORDER_FILLED.fee);
      executions++;
    }
    if (isEvent(log, EVENTS.ORDER_CLOSED) && log[EVENTS.ORDER_CLOSED.expired] & 0x80) executions++;
  }
  add(dailyFees, orderFees, LABELS.ORDER_FEES);
  add(dailyRevenue, orderFees, LABELS.ORDER_FEES_TO_PROTOCOL);
  add(dailyProtocolRevenue, orderFees, LABELS.FEES_TO_TREASURY);
  add(dailyFees, executions * EXEC_DEPOSIT, LABELS.ORDER_EXECUTION);
  add(dailySupplySideRevenue, executions * EXEC_DEPOSIT, LABELS.ORDER_EXECUTION_TO_FILLERS);

  // Terminal: the fee payments to the treasury or QwoopBuyback, then the referrer and call-author shares of the same groups
  // fee paid to the treasury or QwoopBuyback in each group: a group's referrer and call-author shares are capped by it
  const protocolByGroup = new Map<string, bigint>();
  const payerByGroup = new Map<string, string>(); // the trader: the Terminal fee payment's sender
  for (const receiver of [TREASURY_ADDRESS, BUYBACK_ADDRESS]) {
    let amount = 0n;
    const query = { address: receiver, "address-role": "receiver", "tx-type": "pay", "note-prefix": notePrefix(TERMINAL_FEE_NOTE) };
    for await (const txn of indexerTxns(query, startTimestamp, endTimestamp)) {
      const pay = txn["payment-transaction"];
      if (!pay || pay.receiver !== receiver || noteOf(txn) !== TERMINAL_FEE_NOTE) continue;
      amount += BigInt(pay.amount);
      if (txn.group) {
        protocolByGroup.set(txn.group, (protocolByGroup.get(txn.group) ?? 0n) + BigInt(pay.amount));
        payerByGroup.set(txn.group, txn.sender);
      }
    }
    add(dailyFees, amount, LABELS.TERMINAL_FEES);
    add(dailyRevenue, amount, LABELS.TERMINAL_FEES_TO_PROTOCOL);
    if (receiver === TREASURY_ADDRESS) add(dailyProtocolRevenue, amount, LABELS.FEES_TO_TREASURY);
    else toBuyback(amount);
  }
  const sharesByGroup = new Map<string, bigint>();
  for (const prefix of SHARE_NOTE_PREFIXES) {
    for await (const txn of indexerTxns({ "tx-type": "pay", "note-prefix": notePrefix(prefix) }, startTimestamp, endTimestamp)) {
      const pay = txn["payment-transaction"];
      // only payments in a group that paid a Terminal fee, sent by the same trader who paid that fee, to someone else:
      // anyone can send a payment with such a note
      if (!pay || !txn.group || !protocolByGroup.has(txn.group) || !noteOf(txn).startsWith(prefix)) continue;
      if (txn.sender !== payerByGroup.get(txn.group) || pay.receiver === txn.sender) continue;
      sharesByGroup.set(txn.group, (sharesByGroup.get(txn.group) ?? 0n) + BigInt(pay.amount));
    }
  }
  // Of the whole Terminal fee, referrers get at most 25% (20/3/2 over three levels) and a call author at most 15%, so a real group's shares are at
  // most 2/3 of what the protocol got in it. Limit: this scan does not check that the group holds a real swap, so a
  // wallet could pay the treasury a fee with this note plus a share to another address of its own. The cap only bounds
  // that: such a group costs its sender at least 1.5x the share it adds to Fees, in ALGO sent to the treasury.
  let shares = 0n;
  for (const [group, s] of sharesByGroup) {
    const cap = ((protocolByGroup.get(group) ?? 0n) * 2n) / 3n;
    shares += s < cap ? s : cap;
  }
  add(dailyFees, shares, LABELS.TERMINAL_FEES);
  add(dailySupplySideRevenue, shares, LABELS.TERMINAL_FEES_TO_REFERRERS);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailySupplySideRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ALGORAND],
  start: "2026-12-06",
  methodology: {
    Fees: "Fees paid by users on Qwoop: the 1% trading fee on every bonding-curve trade, the 10 ALGO token launch fee, the Qwoop Terminal fee (1%, 0.8% for $QWOOP holders) on Tinyman v2 and Pact swaps built by Qwoop, the 1% fee on filled limit orders and their 0.01 ALGO execution deposit. Fees earned by graduated tokens' locked Tinyman LP are not counted, as they are Tinyman swap fees.",
    UserFees: "All fees are paid by users.",
    Revenue: "The protocol's share: 30% of bonding-curve trading fees, all launch fees, the Terminal fee less the referrer and call-author shares, and all limit order fees.",
    SupplySideRevenue: "60% of bonding-curve trading fees paid to token creators, 10% added to the token's liquidity (locked in its Tinyman v2 pool at graduation), the referrer and call-author shares of the Terminal fee, and limit order execution deposits paid to fillers.",
    ProtocolRevenue: "Revenue sent to the Qwoop treasury: the Terminal fee (since 2026-12-07) and limit order fees directly, and 20% of what reaches the QwoopBuyback contract (curve and launch fees, and the Terminal fee on 2026-12-06).",
    HoldersRevenue: "80% of what reaches the QwoopBuyback contract buys $QWOOP, which is sent to a burn vault with no way out.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.CURVE_FEES]: "1% fee on every bonding-curve buy and sell, including the creator's first buy and the launch window settlement.",
      [LABELS.LAUNCH_FEES]: "10 ALGO paid for every token launched.",
      [LABELS.TERMINAL_FEES]: "Qwoop Terminal fee on Tinyman v2 and Pact swaps built by Qwoop (1%, 0.8% for wallets holding 100,000 $QWOOP), including the referrer and call-author shares.",
      [LABELS.ORDER_FEES]: "1% fee on every filled limit order.",
      [LABELS.ORDER_EXECUTION]: "The 0.01 ALGO execution deposit of every filled or expired limit order, paid by the order's owner.",
    },
    Revenue: {
      [LABELS.CURVE_FEES_TO_PROTOCOL]: "30% of bonding-curve trading fees, paid to the QwoopBuyback contract.",
      [LABELS.LAUNCH_FEES_TO_PROTOCOL]: "All launch fees, paid to the QwoopBuyback contract.",
      [LABELS.TERMINAL_FEES_TO_PROTOCOL]: "The Terminal fee less the referrer and call-author shares, paid to the treasury (to QwoopBuyback on 2026-12-06).",
      [LABELS.ORDER_FEES_TO_PROTOCOL]: "All limit order fees, paid to the treasury.",
    },
    SupplySideRevenue: {
      [LABELS.CURVE_FEES_TO_CREATORS]: "60% of bonding-curve trading fees, claimable by the token's creator.",
      [LABELS.CURVE_FEES_TO_LIQUIDITY]: "10% of bonding-curve trading fees, added to the token's Tinyman v2 pool at graduation, with the LP locked forever.",
      [LABELS.TERMINAL_FEES_TO_REFERRERS]: "The referrer and call-author shares of the Terminal fee, paid to them in the swap.",
      [LABELS.ORDER_EXECUTION_TO_FILLERS]: "Execution deposits paid to the account that filled or expired a limit order (anyone can).",
    },
    ProtocolRevenue: {
      [LABELS.FEES_TO_TREASURY]: "Terminal and limit order fees paid to the treasury, and the treasury's 20% of what reaches QwoopBuyback (fixed in the contract).",
    },
    HoldersRevenue: {
      [LABELS.BUY_BACK]: "80% of what reaches QwoopBuyback, spent on $QWOOP that is sent to the burn vault.",
    },
  },
};

export default adapter;
