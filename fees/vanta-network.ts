import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { portalStream } from "../helpers/subscanFees";
import { httpGet } from "../utils/fetchURL";

// 5CXSLbyK5SRB9ZoRJzEqhs2bP3DQTwVaXp7WWLCBTDyNmKfK, "Vanta Trading Buyback Wallet" on https://www.vantanetwork.io/tokenomics
const BUYBACK_COLDKEY = "0x146362eeb76f67345993ee90a46ccf13201ad7d7a243c8c18858dec81834d935";
// 5EYCAe5jLQhn6ofDSvsR2vtmwcG73BkhrbXebnBcQcND2Bdh, the SN8 subnet pool account ("modlsubtensr" + netuid 8)
const SN8_POOL = "0x6d6f646c73756274656e73720800000000000000000000000000000000000000";
// Public on-chain trader payout ledger (Base USDC from payout wallet 0xdfbe85153cefe647fd3dfcc1273d2c6c062c1ab3 + Bittensor SN8 alpha)
const PAYOUTS_CSV_URL = "https://www.vantatrading.io/verify/payouts.csv";
const EST_BLOCK_TIME = 12; // ~12s nominal block time; stepped back below if the estimate lands after startTimestamp

const LABELS = {
  evaluationFees: "Evaluation Fees",
  traderPayouts: "Trader Payouts",
  evaluationFeesToProtocol: "Evaluation Fees To Protocol",
};

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

async function fetchTraderPayoutsUsd(startTimestamp: number, endTimestamp: number): Promise<number> {
  const csv: string = await httpGet(PAYOUTS_CSV_URL);
  if (typeof csv !== "string" || !csv.trim()) throw new Error("vanta-network: empty payouts.csv response");
  const lines = csv.trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  const col = (name: string) => {
    const idx = headers.indexOf(name);
    if (idx === -1) throw new Error(`vanta-network: missing column "${name}" in payouts.csv`);
    return idx;
  };
  const iDate = col("date_paid");
  const iAmount = col("amount_usd");
  const iStatus = col("status");
  const iTx = col("tx_hash");
  const iSubaccount = col("subaccount_id");

  const seen = new Set<string>();
  let totalUsd = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const row = parseCsvLine(lines[i]);
    // Count only on-chain payouts with a verifiable tx hash (excludes bank/Stripe and withheld rows)
    if (row[iStatus] !== "onchain" || !row[iTx]) continue;
    const rawDate = row[iDate].trim();
    const iso = rawDate.includes("T") && !/(Z|[+-]\d{2}:?\d{2})$/.test(rawDate) ? `${rawDate}Z` : rawDate;
    const ts = Math.floor(Date.parse(iso) / 1000);
    if (!Number.isFinite(ts) || ts < startTimestamp || ts >= endTimestamp) continue;
    const amountUsd = Number(row[iAmount]);
    if (!Number.isFinite(amountUsd)) continue;
    // Deduplicate on (tx_hash, subaccount_id, amount_usd, ts) since one tx can pay multiple subaccounts
    const key = `${row[iTx]}|${row[iSubaccount]}|${amountUsd}|${ts}`;
    if (seen.has(key)) continue;
    seen.add(key);
    totalUsd += amountUsd;
  }
  return totalUsd;
}

const fetch = async (options: FetchOptions) => {
  const { number: head } = await httpGet("https://portal.sqd.dev/datasets/bittensor/finalized-head");
  const [headBlock] = await portalStream("bittensor", { fromBlock: head, toBlock: head, includeAllBlocks: true, fields: { block: { timestamp: true } } });
  const headTime = headBlock.header.timestamp / 1000;
  if (headTime < options.endTimestamp) throw new Error(`vanta-network: SQD portal head ${head} is behind ${options.endTimestamp}`);

  let rao = 0n;
  let fromBlock = Math.max(0, head - Math.ceil((headTime - options.startTimestamp) / EST_BLOCK_TIME));
  while (fromBlock > 0) {
    const [block] = await portalStream("bittensor", { fromBlock, toBlock: fromBlock, includeAllBlocks: true, fields: { block: { timestamp: true } } });
    const blockTime = block.header.timestamp / 1000;
    if (blockTime <= options.startTimestamp) break;
    fromBlock = Math.max(0, fromBlock - Math.max(1, Math.ceil((blockTime - options.startTimestamp) / EST_BLOCK_TIME)));
  }
  let next = fromBlock;
  for (let done = false; !done;) {
    const blocks = await portalStream("bittensor", {
      fromBlock: next,
      toBlock: head,
      includeAllBlocks: true,
      fields: { block: { number: true, timestamp: true }, event: { args: true } },
      events: [{ name: ["Balances.Transfer"] }],
    });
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
  const payoutsUsd = await fetchTraderPayoutsUsd(options.startTimestamp, options.endTimestamp);

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  dailyFees.addCGToken("bittensor", tao, LABELS.evaluationFees);
  dailySupplySideRevenue.addUSDValue(payoutsUsd, LABELS.traderPayouts);
  dailyRevenue.addCGToken("bittensor", tao, LABELS.evaluationFeesToProtocol);
  dailyRevenue.subtract(dailySupplySideRevenue, LABELS.evaluationFeesToProtocol);

  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // the SQD portal runs ~2h behind the chain, so hourly runs would fail
  allowNegativeValue: true, // buybacks occur weekly while trader payouts occur daily (and are partly funded by SN8 emissions), so dailyRevenue = dailyFees - dailySupplySideRevenue can be negative
  chains: [CHAIN.BITTENSOR],
  fetch,
  start: "2026-09-25",
  methodology: {
    Fees: "Evaluation fees traders pay for Vanta Trading accounts (card or USDC). Since 2026-09-25 Vanta converts all of it to TAO and buys SN8 alpha, so fees are the TAO the Vanta Trading buyback wallet pays into the SN8 subnet pool, counted on the day of each buy. Failed buys and alpha transferred into the wallet are not counted.",
    SupplySideRevenue: "On-chain trader payouts paid by Vanta Trading in USDC on Base and SN8 alpha on Bittensor (bank/Stripe payouts excluded as not verifiable on-chain).",
    Revenue: "Evaluation fees minus on-chain trader payouts. Vanta keeps net proceeds as SN8 alpha locked as collateral for its own SN8 miner.",
    ProtocolRevenue: "Evaluation fees minus on-chain trader payouts, kept by Vanta as SN8 alpha locked as collateral for its own SN8 miner.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.evaluationFees]: "Evaluation fees traders pay for Vanta Trading accounts, measured as the TAO the buyback wallet 5CXSLbyK5SRB9ZoRJzEqhs2bP3DQTwVaXp7WWLCBTDyNmKfK pays into the SN8 subnet pool.",
    },
    SupplySideRevenue: {
      [LABELS.traderPayouts]: "On-chain trader payouts in USDC on Base and SN8 alpha on Bittensor from Vanta's public payout ledger.",
    },
    Revenue: {
      [LABELS.evaluationFeesToProtocol]: "Evaluation fees minus on-chain trader payouts, kept by Vanta as SN8 alpha locked as collateral for its own SN8 miner.",
    },
    ProtocolRevenue: {
      [LABELS.evaluationFeesToProtocol]: "Evaluation fees minus on-chain trader payouts, kept by Vanta as SN8 alpha locked as collateral for its own SN8 miner.",
    },
  },
};

export default adapter;
