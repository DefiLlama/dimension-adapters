import ADDRESSES from '../helpers/coreAssets.json'
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryAllium } from "../helpers/allium";
import { ethers } from "ethers";
import * as sdk from "@defillama/sdk";

// LayerZero OFT transfers, every OFT app included. USDT0, Stargate and the Citrea token bridges also have their own listings,
// which are marked doublecounted, as the old LayerZero feed counted them too.
// EVM chains: every OFT and OFT adapter emits OFTSent when tokens leave a chain and OFTReceived when they arrive, so both
// legs are read straight from those events by topic0 (thousands of OFT contracts, too many to list as targets). The
// emitter's token() gives the asset: an OFT returns itself, an OFT adapter (lockbox) the token it escrows, a native OFT
// adapter the zero address. Amounts are in the token's local decimals (amountSentLD / amountReceivedLD).
// Tron and Sei: the same events from Allium's raw logs (SDK getLogs can't scan tron by topic and is disabled for sei).
// Solana and Aptos: LayerZero OFT sends and receipts from Allium's crosschain.bridges.transfers, priced from the token and
// raw amount (Aptos only has outbound rows there).
const NATIVE = ADDRESSES.null;
// RPCs that cap eth_getLogs ranges: etherlink rejects more than 500 blocks
const MAX_BLOCK_RANGE: Record<string, number> = { [CHAIN.ETHERLINK]: 480 };
const ALLIUM_CHAINS: Record<string, string> = { [CHAIN.SOLANA]: "solana", [CHAIN.APTOS]: "aptos" };
// raw log table and its EVM-format emitter column
const RAW_LOG_CHAINS: Record<string, { table: string; address: string }> = {
  [CHAIN.TRON]: { table: "tron.raw.logs", address: "address_evm" },
  [CHAIN.SEI]: { table: "sei.raw.logs", address: "address" },
};
const OFT_SENT = "event OFTSent(bytes32 indexed guid, uint32 dstEid, address indexed fromAddress, uint256 amountSentLD, uint256 amountReceivedLD)";
const OFT_RECEIVED = "event OFTReceived(bytes32 indexed guid, uint32 srcEid, address indexed toAddress, uint256 amountReceivedLD)";
const OFT_IFACE = new ethers.Interface([OFT_SENT, OFT_RECEIVED]);
const OFT_SENT_TOPIC = OFT_IFACE.getEvent("OFTSent")!.topicHash.toLowerCase();
const OFT_RECEIVED_TOPIC = OFT_IFACE.getEvent("OFTReceived")!.topicHash.toLowerCase();
const OFT_TOPICS = [OFT_SENT_TOPIC, OFT_RECEIVED_TOPIC];

// Tokens whose transfers are skipped entirely, keyed by chain (lowercase addresses)
const EXCLUDED_TOKENS: Record<string, string[]> = {
  // WPAY: 4.46B (45% of its 10B supply) moved Polygon -> Arc by one address in 7 txs on 2026-10-02, priced at $3.8B
  [CHAIN.POLYGON]: ["0x7abe9edf5c544a04da83e9110cf46dbc4759170c"],
  [CHAIN.ARC]: ["0xa83a7be150d97b77c4ad96742ea38ab7c8e13782"],
};

type OftTransfer = { oapp: string; amount: string };

// emitter -> token() (an OFT returns itself, an OFT adapter its escrowed token, a native OFT adapter the zero address), then sum
const addOftTransfers = async (options: FetchOptions, sent: OftTransfer[], received: OftTransfer[]) => {
  const dailyOutgoingVolume = options.createBalances();
  const dailyIncomingVolume = options.createBalances();
  const oapps = [...new Set([...sent, ...received].map((t) => t.oapp))];
  // permitFailure: an OFT built without the IOFT token() getter is its own token, so a failed call falls back to the emitter.
  // tron serves no historical state, so token() (fixed at deployment) is read at the latest block there
  const api = options.chain === CHAIN.TRON ? new sdk.ChainApi({ chain: options.chain }) : options.api;
  const tokens: (string | null)[] = await api.multiCall({ abi: "address:token", calls: oapps, permitFailure: true });
  const tokenOf: Record<string, string> = {};
  // tron returns base58 token addresses, which are case-sensitive; only hex addresses are lowercased
  oapps.forEach((oapp, i) => { const token = tokens[i] ? String(tokens[i]) : oapp; tokenOf[oapp] = token.startsWith("0x") ? token.toLowerCase() : token; });

  const excluded = new Set(EXCLUDED_TOKENS[options.chain] ?? []);
  const keep = (t: OftTransfer) => !excluded.has(tokenOf[t.oapp]);
  const sentKept = sent.filter(keep);
  const receivedKept = received.filter(keep);
  for (const t of sentKept) dailyOutgoingVolume.add(tokenOf[t.oapp] ?? NATIVE, t.amount);
  for (const t of receivedKept) dailyIncomingVolume.add(tokenOf[t.oapp] ?? NATIVE, t.amount);
  return { dailyOutgoingVolume, dailyIncomingVolume, dailyOutgoingTxCount: sentKept.length, dailyIncomingTxCount: receivedKept.length };
};

const fetchEvm = async (options: FetchOptions) => {
  const logs: any[] = await options.getLogs({
    topics: [OFT_TOPICS] as any,
    noTarget: true,
    entireLog: true,
    onlyArgs: false,
    maxBlockRange: MAX_BLOCK_RANGE[options.chain],
  });
  const sent: OftTransfer[] = [];
  const received: OftTransfer[] = [];
  for (const log of logs) {
    const topic0 = log.topics?.[0]?.toLowerCase();
    // chain-wide scan: a foreign contract can emit the same topic0 with different indexing, which makes parseLog throw
    let parsed: ethers.LogDescription | null = null;
    try { parsed = OFT_IFACE.parseLog(log); } catch { continue; }
    if (!parsed) continue;
    const oapp = log.address.toLowerCase();
    if (topic0 === OFT_SENT_TOPIC) {
      sent.push({ oapp, amount: parsed.args.amountSentLD.toString() });
    } else if (topic0 === OFT_RECEIVED_TOPIC) {
      received.push({ oapp, amount: parsed.args.amountReceivedLD.toString() });
    }
  }
  return addOftTransfers(options, sent, received);
};

const fetchRawLogs = async (options: FetchOptions) => {
  const { table, address } = RAW_LOG_CHAINS[options.chain];
  const sentTopic = ethers.id("OFTSent(bytes32,uint32,address,uint256,uint256)");
  const receivedTopic = ethers.id("OFTReceived(bytes32,uint32,address,uint256)");
  const rows: { emitter: string; topic0: string; data: string }[] = await queryAllium(`
    select lower(${address}) as emitter, topic0, data
    from ${table}
    where block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      and block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      and topic0 in ('${sentTopic}', '${receivedTopic}')
  `);
  // the amount is the second data word in both events (OFTSent: dstEid, amountSentLD, amountReceivedLD; OFTReceived: srcEid, amountReceivedLD)
  const toTransfer = (row: { emitter: string; data: string }): OftTransfer => ({ oapp: row.emitter, amount: BigInt("0x" + row.data.replace(/^0x/, "").slice(64, 128)).toString() });
  return addOftTransfers(options, rows.filter((r) => r.topic0 === sentTopic).map(toTransfer), rows.filter((r) => r.topic0 === receivedTopic).map(toTransfer));
};

const fetchAllium = async (options: FetchOptions) => {
  const dailyOutgoingVolume = options.createBalances();
  const dailyIncomingVolume = options.createBalances();
  const rows: { direction: string; token: string; amount: string; txs: number }[] = await queryAllium(`
    select direction, token_in_address as token, sum(try_cast(token_in_amount_raw as numeric(38, 0)))::varchar as amount, count(*) as txs
    from crosschain.bridges.transfers
    where protocol = 'layerzero' and chain = '${ALLIUM_CHAINS[options.chain]}'
      and block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      and block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      and token_in_address is not null
    group by direction, token_in_address
  `);
  // Solana has LayerZero transfers every hour, so no rows means the table has not caught up; Aptos is sparse enough to be empty
  if (!rows.length && options.chain === CHAIN.SOLANA) throw new Error(`layerzero: Allium returned no Solana rows for ${options.startTimestamp}, table not caught up`);

  let dailyOutgoingTxCount = 0;
  let dailyIncomingTxCount = 0;
  for (const row of rows) {
    if (row.direction === "outbound") {
      dailyOutgoingVolume.add(row.token, row.amount);
      dailyOutgoingTxCount += Number(row.txs);
    } else if (row.direction === "inbound") {
      dailyIncomingVolume.add(row.token, row.amount);
      dailyIncomingTxCount += Number(row.txs);
    }
  }
  return { dailyOutgoingVolume, dailyIncomingVolume, dailyOutgoingTxCount, dailyIncomingTxCount };
};

const fetch = (options: FetchOptions) => {
  if (ALLIUM_CHAINS[options.chain]) return fetchAllium(options);
  if (RAW_LOG_CHAINS[options.chain]) return fetchRawLogs(options);
  return fetchEvm(options);
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [
    // served by the DefiLlama log indexer
    CHAIN.ETHEREUM, CHAIN.ARBITRUM, CHAIN.BASE, CHAIN.OPTIMISM, CHAIN.BSC, CHAIN.POLYGON, CHAIN.AVAX, CHAIN.LINEA, CHAIN.SCROLL, CHAIN.BLAST,
    CHAIN.MODE, CHAIN.BERACHAIN, CHAIN.MONAD, CHAIN.MEGAETH, CHAIN.SONEIUM, CHAIN.SONIC, CHAIN.UNICHAIN, CHAIN.XLAYER,
    // topic-only getLogs through the chain's RPC
    CHAIN.PLASMA, CHAIN.MANTLE, CHAIN.HYPERLIQUID, CHAIN.ABSTRACT, CHAIN.INK, CHAIN.FLARE, CHAIN.KATANA, CHAIN.APECHAIN, CHAIN.ERA,
    CHAIN.CELO, CHAIN.CORE, CHAIN.FANTOM, CHAIN.FRAXTAL, CHAIN.HEDERA, CHAIN.HEMI, CHAIN.KLAYTN, CHAIN.LENS, CHAIN.LISK, CHAIN.MERLIN,
    CHAIN.PLUME, CHAIN.REYA, CHAIN.SOPHON, CHAIN.STORY, CHAIN.SWELLCHAIN, CHAIN.TAIKO, CHAIN.WC, CHAIN.XDC,
    CHAIN.ZIRCUIT, CHAIN.AURORA, CHAIN.BITLAYER, CHAIN.BOB, CHAIN.CAMP, CHAIN.CRONOS_ZKEVM,
    CHAIN.XDAI, CHAIN.METIS, CHAIN.MANTA, CHAIN.KAVA, CHAIN.MOONBEAM, CHAIN.MOONRIVER, CHAIN.MORPH, CHAIN.OP_BNB, CHAIN.ZORA,
    CHAIN.ARBITRUM_NOVA, CHAIN.ASTAR, CHAIN.ASTAR_ZKEVM, CHAIN.CANTO, CHAIN.CONFLUX, CHAIN.CRONOS, CHAIN.FLOW, CHAIN.FUSE,
    CHAIN.GOAT, CHAIN.GRAVITY, CHAIN.EON, CHAIN.IOTAEVM, CHAIN.VANA, CHAIN.LIGHTLINK_PHOENIX, CHAIN.BEAM,
    CHAIN.PEAQ, CHAIN.REAL, CHAIN.ROBINHOOD, CHAIN.SOMNIA, CHAIN.TAC, CHAIN.TELOS, CHAIN.TOMOCHAIN, CHAIN.ARC, CHAIN.ETHERLINK,
    // zklink nova halted: its last block is 2026-10-29 08:21 UTC and rpc.zklink.io answers 502
    [CHAIN.ZKLINK, { deadFrom: "2026-10-30" }],
    // from Allium
    CHAIN.SOLANA, CHAIN.APTOS,
    // from Allium raw logs
    CHAIN.TRON, CHAIN.SEI,
    // botanix, cyber, xai, zkPolygon, loot, pgn, tenet, xpla, ebi: no CHAIN key; injective, movement: non-EVM, not in Allium's LayerZero rows
  ],
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    OutgoingVolume: "Value of LayerZero OFT tokens sent from each chain, including OFT apps such as USDT0 and Stargate.",
    IncomingVolume: "Value of LayerZero OFT tokens received on each chain, including OFT apps such as USDT0 and Stargate. Aptos has no incoming data.",
    OutgoingTxCount: "Number of LayerZero OFT sends from each chain.",
    IncomingTxCount: "Number of LayerZero OFT receipts on each chain.",
  },
};

export default adapter;
