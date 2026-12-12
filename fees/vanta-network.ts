import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { portalStream } from "../helpers/subscanFees";
import { httpGet } from "../utils/fetchURL";

// 5CXSLbyK5SRB9ZoRJzEqhs2bP3DQTwVaXp7WWLCBTDyNmKfK, "Vanta Trading Buyback Wallet" on https://www.vantanetwork.io/tokenomics
const BUYBACK_COLDKEY = "0x146362eeb76f67345993ee90a46ccf13201ad7d7a243c8c18858dec81834d935";
// 5EYCAe5jLQhn6ofDSvsR2vtmwcG73BkhrbXebnBcQcND2Bdh, the SN8 subnet pool account ("modlsubtensr" + netuid 8)
const SN8_POOL = "0x6d6f646c73756274656e73720800000000000000000000000000000000000000";
const MIN_BLOCK_TIME = 12; // seconds, so stepping back (head time - start) / 12 blocks from the head lands at or before start

const LABELS = {
  evaluationFees: "Evaluation Fees",
  evaluationFeesToProtocol: "Evaluation Fees To Protocol",
};

const fetch = async (options: FetchOptions) => {
  const { number: head } = await httpGet("https://portal.sqd.dev/datasets/bittensor/finalized-head");
  const [headBlock] = await portalStream("bittensor", { fromBlock: head, toBlock: head, includeAllBlocks: true, fields: { block: { timestamp: true } } });
  const headTime = headBlock.header.timestamp / 1000;
  if (headTime < options.endTimestamp) throw new Error(`vanta-network: SQD portal head ${head} is behind ${options.endTimestamp}`);

  let rao = 0n;
  const fromBlock = head - Math.ceil((headTime - options.startTimestamp) / MIN_BLOCK_TIME);
  let next = fromBlock;
  for (let done = false; !done;) {
    const blocks = await portalStream("bittensor", {
      fromBlock: next,
      toBlock: head,
      includeAllBlocks: true,
      fields: { block: { number: true, timestamp: true }, event: { args: true } },
      events: [{ name: ["Balances.Transfer"] }],
    });
    if (next === fromBlock && blocks[0].header.timestamp / 1000 > options.startTimestamp)
      throw new Error(`vanta-network: block ${fromBlock} is after the window start`);
    for (const { header, events = [] } of blocks) {
      const time = header.timestamp / 1000;
      if (time >= options.endTimestamp) { done = true; break; }
      if (time < options.startTimestamp) continue;
      for (const { args } of events)
        if (args.from === BUYBACK_COLDKEY && args.to === SN8_POOL) rao += BigInt(args.amount);
    }
    next = blocks[blocks.length - 1].header.number + 1;
  }
  const tao = Number(rao) / 1e9;

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.addCGToken("bittensor", tao, LABELS.evaluationFees);
  dailyRevenue.addCGToken("bittensor", tao, LABELS.evaluationFeesToProtocol);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
};

const adapter: SimpleAdapter = {
  version: 1, // the SQD portal runs ~2h behind the chain, so hourly runs would fail
  chains: [CHAIN.BITTENSOR],
  fetch,
  start: "2026-09-25",
  methodology: {
    Fees: "Evaluation fees traders pay for Vanta Trading accounts (card or USDC). Since 2026-09-25 Vanta converts all of it to TAO and buys SN8 alpha, so fees are the TAO the Vanta Trading buyback wallet pays into the SN8 subnet pool, counted on the day of each buy. Failed buys and alpha transferred into the wallet are not counted.",
    Revenue: "All evaluation fees traders pay for Vanta Trading accounts. Vanta keeps them and locks the SN8 alpha it buys as collateral for its own SN8 miner.",
    ProtocolRevenue: "All evaluation fees traders pay for Vanta Trading accounts, kept by Vanta as SN8 alpha locked as collateral for its own SN8 miner.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.evaluationFees]: "Evaluation fees traders pay for Vanta Trading accounts, measured as the TAO the buyback wallet 5CXSLbyK5SRB9ZoRJzEqhs2bP3DQTwVaXp7WWLCBTDyNmKfK pays into the SN8 subnet pool.",
    },
    Revenue: {
      [LABELS.evaluationFeesToProtocol]: "All evaluation fees, kept by Vanta as SN8 alpha locked as collateral for its own SN8 miner.",
    },
    ProtocolRevenue: {
      [LABELS.evaluationFeesToProtocol]: "All evaluation fees, kept by Vanta as SN8 alpha locked as collateral for its own SN8 miner.",
    },
  },
};

export default adapter;
