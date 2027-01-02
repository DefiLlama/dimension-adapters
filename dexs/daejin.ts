import { Interface } from "ethers";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getTransactionsWithRetry } from "../helpers/getTxReceipts";
import ADDRESSES from "../helpers/coreAssets.json";
import { queryAllium } from "../helpers/allium";
import { timeFilter, u64, u8 } from "../helpers/alliumSolanaEvents";

// Daejin runs two kinds of prediction market on each chain:
//  - AMM markets (PredictionMarket): every bet emits BetPlaced with the cash paid and the token.
//  - Order-book markets (ClobExchange): the matching engine's bridge settles each fill on-chain
//    with settleFill (two signed orders) or ammFill (one order against the AMM pool).
//
// Deployments (https://daejin.xyz). PredictionMarket and ClobExchange are ERC-1967 (UUPS)
// proxies; the events and views used here are on the implementation each proxy points to.
//  Ethereum
//   PredictionMarket https://etherscan.io/address/0xA528f636bAE87FF2c3e4d5718313cfC38C1B0be9
//   ClobExchange     https://etherscan.io/address/0x9b00A64FF4a8F72D6Ff463fFe3acBC01cf5DB24f
//   collateral       Circle USDC, 6 decimals
//                    https://etherscan.io/token/0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
//  BNB Chain
//   PredictionMarket https://bscscan.com/address/0x7B8F913097242e21895F3731206F07d753170c07
//   ClobExchange     https://bscscan.com/address/0x792a699e6A35566Ae293AD560698C41917B27b02
//   collateral       Binance-Peg USDC, 18 decimals
//                    https://bscscan.com/token/0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d
// The collateral is the paymentToken of every order-book market created so far on each chain
// (ClobExchange.markets(id).paymentToken); the AMM path takes the token from the event itself.
const CONTRACTS: Record<string, { predictionMarket: string; clobExchange: string; collateral: string }> = {
  [CHAIN.ETHEREUM]: {
    predictionMarket: "0xA528f636bAE87FF2c3e4d5718313cfC38C1B0be9",
    clobExchange: "0x9b00A64FF4a8F72D6Ff463fFe3acBC01cf5DB24f",
    collateral: ADDRESSES.ethereum.USDC,
  },
  [CHAIN.BSC]: {
    predictionMarket: "0x7B8F913097242e21895F3731206F07d753170c07",
    clobExchange: "0x792a699e6A35566Ae293AD560698C41917B27b02",
    collateral: ADDRESSES.bsc.USDC,
  },
};

// cashAmount is the gross stake in the bet token's raw units; token 0x0 is the chain's native coin
const BET_PLACED =
  "event BetPlaced(uint256 indexed marketId, address indexed bettor, bool isYes, address token, uint256 cashAmount, uint256 sharesReceived, uint256 priceNum, uint256 priceDen)";
const NATIVE = ADDRESSES.null;

// One event per fill. size is the signed order's size in 6-decimal share units; the exchange
// converts that to collateral units with the market's shareUnit (10^(decimals-6), 1 where the
// collateral has 6 decimals or the market predates the field), so cash = legCash * shareUnit.
// execPrice is the YES price in ticks out of PRICE_TICKS. The outcome each side traded is not
// in the event, so it is read from the settlement call's calldata below.
// PRICE_TICKS is the exchange's public constant: ClobExchange.PRICE_TICKS() returns 1000 on
// both chains (price 1000 = 1 collateral unit per share), and the contract charges a leg
// price * size / PRICE_TICKS, which legCash mirrors.
const FILL_SETTLED =
  "event FillSettled(uint256 indexed marketId, bytes32 hashA, bytes32 hashB, uint256 execPrice, uint256 size, uint256 totalFee)";
const AMM_FILLED =
  "event AmmFilled(uint256 indexed marketId, bytes32 hash, uint256 execPrice, uint256 size, uint256 fee)";
const PRICE_TICKS = 1000n;
const ORDER = "(address user, uint256 market, uint8 action, uint8 outcome, uint256 price, uint256 size, uint256 salt, uint256 expiry)";
const clobIface = new Interface([
  `function settleFill(${ORDER} orderA, bytes sigA, ${ORDER} orderB, bytes sigB, uint256 execPrice, uint256 size)`,
  `function ammFill(${ORDER} order, bytes sig, uint256 execPrice, uint256 size)`,
]);
const OUTCOME_YES = 0n;
const SHARE_UNIT_ABI = "function shareUnit(uint256) view returns (uint256)";

// Collateral one side pays (or receives) for `size` shares of `outcome` at execPrice.
const legCash = (outcome: bigint, execPrice: bigint, size: bigint): bigint => {
  const px = outcome === OUTCOME_YES ? execPrice : PRICE_TICKS - execPrice;
  return (px * size) / PRICE_TICKS;
};

const fetchEvm = async (options: FetchOptions) => {
  const { predictionMarket, clobExchange, collateral } = CONTRACTS[options.chain];
  const dailyVolume = options.createBalances();

  const bets = await options.getLogs({ target: predictionMarket, eventAbi: BET_PLACED });
  for (const bet of bets) {
    if (bet.token.toLowerCase() === NATIVE) dailyVolume.addGasToken(bet.cashAmount);
    else dailyVolume.add(bet.token, bet.cashAmount);
  }

  const fills = [
    ...(await options.getLogs({ target: clobExchange, eventAbi: FILL_SETTLED, entireLog: true })),
    ...(await options.getLogs({ target: clobExchange, eventAbi: AMM_FILLED, entireLog: true })),
  ];
  if (!fills.length) return { dailyVolume };

  // One settlement per transaction, a few thousand on a busy day. Fetched in small batches
  // with a second pass over stragglers: the helper re-requests hashes a lagging node answers
  // null, but public nodes answer null under load faster than its three quick attempts
  // recover, and a day with one hash short is a day that cannot be stored.
  const txHashes = [...new Set(fills.map((log: any) => log.transactionHash.toLowerCase()))];
  const calldataByHash = new Map<string, string>();
  const BATCH = 10;
  let pending = txHashes;
  for (let attempt = 0; pending.length && attempt < 6; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    for (let i = 0; i < pending.length; i += BATCH) {
      const batch = pending.slice(i, i + BATCH);
      const txs = await getTransactionsWithRetry(options.chain, batch);
      batch.forEach((hash, j) => { if (txs[j]?.data) calldataByHash.set(hash, txs[j].data); });
    }
    pending = pending.filter((hash) => !calldataByHash.has(hash));
  }

  // Collateral units per signed size unit, per market. An exchange not upgraded to have the
  // field reverts on every call, and every market on it trades 1:1; a market created before
  // the field reads 0, which also means 1. A node that fails some calls but not others is
  // neither: taking 1 there would book 6-decimal sizes as 18-decimal USDC, so the day fails
  // and is retried instead.
  const marketIds = [...new Set(fills.map((log: any) => log.args.marketId.toString()))];
  const units = await options.api.multiCall({
    target: clobExchange,
    abi: SHARE_UNIT_ABI,
    calls: marketIds,
    permitFailure: true,
  });
  const missing = units.filter((u: any) => u == null).length;
  if (missing && missing < units.length)
    throw new Error(`daejin: shareUnit unreadable for ${missing}/${units.length} markets on ${options.chain}`);
  const unitOf = new Map<string, bigint>();
  marketIds.forEach((id, i) => unitOf.set(id, units[i] && BigInt(units[i]) > 0n ? BigInt(units[i]) : 1n));

  for (const log of fills) {
    const unit = unitOf.get(log.args.marketId.toString())!;
    const data = calldataByHash.get(log.transactionHash.toLowerCase());
    if (!data) throw new Error(`daejin: missing transaction ${log.transactionHash} on ${options.chain}`);
    const call = clobIface.parseTransaction({ data });
    if (!call) throw new Error(`daejin: unknown settlement call in ${log.transactionHash}`);
    const execPrice = BigInt(log.args.execPrice);
    const size = BigInt(log.args.size);
    if (call.name === "settleFill") {
      // Two user orders. Volume is one side of the trade: the average of what each side paid.
      const cashA = legCash(BigInt(call.args.orderA.outcome), execPrice, size);
      const cashB = legCash(BigInt(call.args.orderB.outcome), execPrice, size);
      dailyVolume.add(collateral, ((cashA + cashB) / 2n) * unit);
    } else {
      // One user order against the AMM pool: the user's side.
      dailyVolume.add(collateral, legCash(BigInt(call.args.order.outcome), execPrice, size) * unit);
    }
  }

  return { dailyVolume };
};

// Solana: two Anchor programs that emit no events, so volume is decoded from the arguments of
// the instructions that move value, called directly or by another program.
//  prediction_market (AMM)      https://solscan.io/account/GgMXNkJR4Vmfd8ievZRBp8Uf8NJX5bdBX96u9FfYComC
//  clob_settlement (order book) https://solscan.io/account/EJMhw3BibsxMj8az8DsE1D8qUpUDyPSssX2tKpWQ3jeM
// Data = 8-byte discriminator + Borsh args. An order is 74 bytes with its outcome at byte 41.
// Sizes are in collateral units (no share unit). The collateral is USDC, the payment_mint of
// all 54 order-book markets created so far.
//
// settle_fill_v2, which the settlement bridge now sends, no longer carries the two orders as
// arguments. It names the two wallets and reads each one's order from the Ed25519Program
// instruction of the same transaction that proves the wallet signed it. The signed message is
// the order as text:
//   tokenplay-clob-order-v1|<user>|<market>|<buy|sell>|<yes|no>|<price>|<size>|<salt>|<expiry>
// so the outcome of each side is field 5 of the message its wallet signed.
const SOLANA_AMM = "GgMXNkJR4Vmfd8ievZRBp8Uf8NJX5bdBX96u9FfYComC";
const SOLANA_CLOB = "EJMhw3BibsxMj8az8DsE1D8qUpUDyPSssX2tKpWQ3jeM";
const ED25519_PROGRAM = "Ed25519SigVerify111111111111111111111111111";
const ORDER_DOMAIN = "tokenplay-clob-order-v1";
const PLACE_BET = "de3e43dc3fa67e21"; // (is_yes, amount) u64: amount @9
const SETTLE_FILL = "c5518732bf03ab4b"; // (order_a, order_b, hash_a, hash_b, exec_price, size) u8: outcomes @49 @123; u64: exec_price @220, size @228
const SETTLE_FILL_V2 = "f40e449f2b5b5b97"; // (user_a, user_b, sig_ix_a, sig_ix_b, exec_price, size) pubkeys @8 @40; u64: exec_price @74, size @82
const AMM_FILL = "0576f116c5d5d16e"; // (order, hash, exec_price, size) u8: outcome @49; u64: exec_price @114, size @122
const PROGRAM_FILL = "f93fc68acd1d9076"; // leveraged trades (outcome, action, exec_price, size) u8: outcome @8; u64: exec_price @10, size @18

// the 32-byte key at a 0-based offset of a hex column, and the little-endian u16 starting there
// (NULL where the data is too short to hold one)
const pubkey = (column: string, offset: number) => `SUBSTR(${column}, ${2 * offset + 1}, 64)`;
const u16 = (column: string, offset: number) => `TRY_TO_NUMBER(${u8(column, offset + 1)} || ${u8(column, offset)}, 'XXXX')`;

const legSql = (isYes: string, priceAt: number, sizeAt: number) => {
  const price = u64("data_hex", priceAt);
  return `FLOOR(IFF(${isYes}, ${price}, ${PRICE_TICKS} - ${price}) * ${u64("data_hex", sizeAt)} / ${PRICE_TICKS})`;
};
const legCashSql = (outcomeAt: number, priceAt: number, sizeAt: number) =>
  legSql(`${u8("data_hex", outcomeAt)} = '00'`, priceAt, sizeAt);

const fetchSolana = async (options: FetchOptions) => {
  const programs = `'${SOLANA_AMM}', '${SOLANA_CLOB}'`;
  const [row] = await queryAllium(`
    WITH calls AS (
      SELECT txn_id, program_id, LEFT(data_hex, 16) AS ix, data_hex FROM solana.raw.instructions
      WHERE ${timeFilter(options)} AND program_id IN (${programs}) AND parent_tx_success
      UNION ALL
      SELECT txn_id, program_id, LEFT(data_hex, 16), data_hex FROM solana.raw.inner_instructions
      WHERE ${timeFilter(options)} AND program_id IN (${programs}) AND parent_tx_success
    ),
    signatures AS (
      -- Ed25519Program data: count (u8), padding (u8), then one 14-byte entry per signature, of
      -- which public_key_offset is the u16 at 6, message_data_offset at 10 and message_data_size
      -- at 12. The settlement bridge sends one signature per instruction, so the first entry is
      -- the one read; an order signed any other way is left unread and fails the checks below.
      SELECT txn_id,
        SUBSTR(data_hex, 2 * ${u16("data_hex", 6)} + 1, 64) AS signer,
        TRY_HEX_DECODE_STRING(SUBSTR(data_hex, 2 * ${u16("data_hex", 10)} + 1, 2 * ${u16("data_hex", 12)})) AS message
      FROM solana.raw.instructions
      WHERE ${timeFilter(options)} AND program_id = '${ED25519_PROGRAM}' AND parent_tx_success
        AND txn_id IN (SELECT txn_id FROM calls WHERE program_id = '${SOLANA_CLOB}' AND ix = '${SETTLE_FILL_V2}')
    ),
    signed_outcomes AS (
      -- The outcome a wallet signed for in a transaction. The program picks each order by the
      -- index of its signature instruction; here it is found by its signer, which gives the
      -- same answer unless one wallet signed for both outcomes in one transaction. Those are
      -- dropped here, so the fill is left unread.
      SELECT txn_id, signer, MIN(SPLIT_PART(message, '|', 5)) AS outcome
      FROM signatures
      WHERE SPLIT_PART(message, '|', 1) = '${ORDER_DOMAIN}' AND SPLIT_PART(message, '|', 5) IN ('yes', 'no')
      GROUP BY txn_id, signer
      HAVING COUNT(DISTINCT SPLIT_PART(message, '|', 5)) = 1
    ),
    fills_v2 AS (
      SELECT c.txn_id, c.data_hex, a.outcome AS outcome_a, b.outcome AS outcome_b
      FROM calls c
      LEFT JOIN signed_outcomes a ON a.txn_id = c.txn_id AND a.signer = ${pubkey("c.data_hex", 8)}
      LEFT JOIN signed_outcomes b ON b.txn_id = c.txn_id AND b.signer = ${pubkey("c.data_hex", 40)}
      WHERE c.program_id = '${SOLANA_CLOB}' AND c.ix = '${SETTLE_FILL_V2}'
    ),
    legs AS (
      SELECT ${u64("data_hex", 9)} AS cash FROM calls WHERE program_id = '${SOLANA_AMM}' AND ix = '${PLACE_BET}'
      UNION ALL
      SELECT FLOOR((${legCashSql(49, 220, 228)} + ${legCashSql(123, 220, 228)}) / 2) FROM calls WHERE program_id = '${SOLANA_CLOB}' AND ix = '${SETTLE_FILL}'
      UNION ALL
      SELECT FLOOR((${legSql("outcome_a = 'yes'", 74, 82)} + ${legSql("outcome_b = 'yes'", 74, 82)}) / 2) FROM fills_v2
      WHERE outcome_a IS NOT NULL AND outcome_b IS NOT NULL
      UNION ALL
      SELECT ${legCashSql(49, 114, 122)} FROM calls WHERE program_id = '${SOLANA_CLOB}' AND ix = '${AMM_FILL}'
      UNION ALL
      SELECT ${legCashSql(8, 10, 18)} FROM calls WHERE program_id = '${SOLANA_CLOB}' AND ix = '${PROGRAM_FILL}'
    ),
    checks AS (
      SELECT
        EXISTS (SELECT 1 FROM solana.assets.transfers
          WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
            AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 15 * 60})) AS indexed,
        (SELECT COUNT(*) FROM fills_v2 WHERE outcome_a IS NULL OR outcome_b IS NULL) AS unread_fills,
        (SELECT MIN(txn_id) FROM fills_v2 WHERE outcome_a IS NULL OR outcome_b IS NULL) AS unread_fill
    )
    SELECT k.indexed, k.unread_fills, k.unread_fill, v.cash FROM checks k, (SELECT COALESCE(SUM(cash), 0) AS cash FROM legs) v
  `);
  if (!row?.indexed) throw new Error(`daejin: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  // A fill whose signed orders cannot be read has no known price per side. Booking the rest
  // would store a day that is short, so the window fails and is retried instead.
  if (Number(row.unread_fills) > 0)
    throw new Error(`daejin: the signed orders of ${row.unread_fills} settle_fill_v2 calls could not be read, first ${row.unread_fill}`);
  const dailyVolume = options.createBalances();
  dailyVolume.add(ADDRESSES.solana.USDC, row.cash);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: { fetch: fetchEvm, start: "2026-08-01" },
    [CHAIN.BSC]: { fetch: fetchEvm, start: "2026-08-01" },
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: "2026-10-17" },
  },
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Volume:
      "AMM markets: collateral paid per bet (BetPlaced cashAmount on EVM, place_bet amount on Solana), gross of fees, in the bet token. Order-book markets: collateral exchanged per settled fill (settleFill/ammFill on EVM; settle_fill, settle_fill_v2, amm_fill and leveraged program_fill on Solana), one side counted (average of both legs at the execution price), gross of fees, in USDC. LP deposits, claims and refunds are not counted.",
  },
};

export default adapter;
