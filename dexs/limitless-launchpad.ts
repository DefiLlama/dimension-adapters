import PromisePool from "@supercharge/promise-pool";
import retry from "async-retry";
import ADDRESSES from "../helpers/coreAssets.json";
import { Adapter, FetchOptions, FetchResultV2 } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getSignaturesForAddress, getTransaction, readBigUInt64LE } from "../helpers/solana";

// Limitless Launchpad (https://limitless.buzz, @uselimitless)
// Bonding-curve token launchpad on Solana and Robinhood Chain (chainId 4663).
// Volume counts gross pre-graduation bonding-curve trades only (post-graduation swaps
// execute on receiving DEX pools and are not double-counted as launchpad volume).
// Fees count actual on-chain bonding-curve trade fees split between protocol treasury
// and token creators (plus native-ETH post-graduation hook fees on Robinhood Chain).

const SOLANA_PROGRAM_ID = "LimitQGBbcHeGJZd3FbQEejiCRuk1rfvwhbv8XCtAoN";

// Anchor event discriminators from the deployed Limitless Launchpad Solana program IDL.
// Both Bought and Sold share a fixed 136-byte layout:
//   [0..8]   discriminator
//   [8..40]  mint (pubkey)
//   [40..72] buyer / seller (pubkey)
//   [72..80] sol_in (Bought) or tokens_in (Sold) (u64 LE)
//   [80..88] tokens_out (Bought) or sol_out (Sold) (u64 LE)
//   [88..96] platform_fee (u64 LE)
//   [96..104] creator_fee (u64 LE)
//   [104..112] rewards_fee (u64 LE)
//   [112..128] cumulative_volume (u128 LE)
//   [128..136] timestamp (i64 LE)
const SOLANA_BOUGHT_DISC = Buffer.from([193, 56, 215, 24, 156, 76, 42, 104]);
const SOLANA_SOLD_DISC = Buffer.from([205, 203, 210, 202, 96, 11, 192, 10]);
const SOLANA_TRADE_EVENT_BYTES = 136;

// Verified Robinhood Chain (chainId 4663) Launchpad factories:
// Legacy factory deployed at block 82866696 (tx 0xf900db811d99dd49d287421fee2abc2c75592d9c141c7a69593cfe468d996b95)
// Self-launch factory deployed at block 94541788 (tx 0x246709bae8d77a76b6344396512bc1dfaaa461f99041635ccead299b208221d9)
const ROBINHOOD_FACTORIES = [
  {
    address: "0xfe69f2fc2d52d970a0880cef66ee7ddf79dfefc0",
    fromBlock: 82866696,
  },
  {
    address: "0xEF51dB657C3224887458d06516A0083036B51c24",
    fromBlock: 94541788,
  },
];

const ZERO_ADDRESS = ADDRESSES.null.toLowerCase();

const LAUNCHED_EVENT =
  "event Launched(address indexed creator, address indexed token, address indexed curve)";
const BOUGHT_EVENT =
  "event Bought(address indexed buyer, uint256 ethIn, uint256 tokensOut, uint256 platformFee, uint256 creatorFee)";
const SOLD_EVENT =
  "event Sold(address indexed seller, uint256 tokensIn, uint256 ethOut, uint256 platformFee, uint256 creatorFee)";
const FEES_ACCRUED_EVENT =
  "event FeesAccrued(bytes32 indexed poolId, address indexed currency, address indexed platformRecipient, address creator, uint256 grossAmount, uint256 platformFee, uint256 creatorFee)";

const LABEL = {
  CURVE_FEES: "Bonding Curve Trade Fees",
  CURVE_FEES_PROTOCOL: "Bonding Curve Trade Fees to Protocol",
  CURVE_FEES_CREATORS: "Bonding Curve Trade Fees to Creators",
  HOOK_FEES: "Post-Graduation Hook Fees",
  HOOK_FEES_PROTOCOL: "Post-Graduation Hook Fees to Protocol",
  HOOK_FEES_CREATORS: "Post-Graduation Hook Fees to Creators",
};

function decodeSolanaProgramTradeEvents(logs: string[]): Array<{
  grossSolLamports: bigint;
  platformFeeLamports: bigint;
  supplySideFeeLamports: bigint;
}> {
  const results: Array<{
    grossSolLamports: bigint;
    platformFeeLamports: bigint;
    supplySideFeeLamports: bigint;
  }> = [];

  // Track exact CPI call stack so only events emitted directly by SOLANA_PROGRAM_ID are counted.
  const stack: string[] = [];
  for (const line of logs) {
    const invokeMatch = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[\d+\]$/.exec(line);
    if (invokeMatch) {
      stack.push(invokeMatch[1]);
      continue;
    }
    if (/^Program [1-9A-HJ-NP-Za-km-z]{32,44} (?:success|failed:.*)$/.test(line)) {
      stack.pop();
      continue;
    }
    if (stack[stack.length - 1] !== SOLANA_PROGRAM_ID) continue;
    if (!line.startsWith("Program data: ")) continue;

    const raw = Buffer.from(line.slice("Program data: ".length), "base64");
    if (raw.length < SOLANA_TRADE_EVENT_BYTES) continue;

    const disc = raw.subarray(0, 8);
    const isBuy = disc.equals(SOLANA_BOUGHT_DISC);
    const isSell = !isBuy && disc.equals(SOLANA_SOLD_DISC);
    if (!isBuy && !isSell) continue;

    const platformFeeLamports = readBigUInt64LE(raw, 88);
    const creatorFeeLamports = readBigUInt64LE(raw, 96);
    const rewardsFeeLamports = readBigUInt64LE(raw, 104);
    const supplySideFeeLamports = creatorFeeLamports + rewardsFeeLamports;
    const totalFeeLamports = platformFeeLamports + supplySideFeeLamports;

    // Bought.sol_in is gross of fees; Sold.sol_out is net of fees so fees are added back for gross volume.
    const grossSolLamports = isBuy
      ? readBigUInt64LE(raw, 72)
      : readBigUInt64LE(raw, 80) + totalFeeLamports;

    results.push({
      grossSolLamports,
      platformFeeLamports,
      supplySideFeeLamports,
    });
  }

  return results;
}

const fetchSolana = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const signatures: string[] = [];
  let before: string | undefined;
  const maxPages = 50;

  for (let page = 0; page < maxPages; page++) {
    const batch = await retry(
      () =>
        getSignaturesForAddress({
          address: SOLANA_PROGRAM_ID,
          limit: 1000,
          before,
        }),
      { retries: 4, minTimeout: 1000, factor: 2 },
    );
    if (!batch.length) break;

    let reachedBeforeWindow = false;
    for (const entry of batch) {
      if (entry.blockTime == null) continue;
      if (entry.blockTime < options.fromTimestamp) {
        reachedBeforeWindow = true;
        break;
      }
      if (entry.blockTime < options.toTimestamp && entry.err === null) {
        signatures.push(entry.signature);
      }
    }

    if (reachedBeforeWindow || batch.length < 1000) break;
    before = batch[batch.length - 1].signature;
  }

  if (signatures.length > 0) {
    // Public Solana RPC strictly rate-limits concurrent getTransaction calls; run sequentially with retry.
    const { errors } = await PromisePool.withConcurrency(1)
      .for(signatures)
      .process(async (signature) => {
        await new Promise((resolve) => setTimeout(resolve, 180));
        const tx = await retry(
          () =>
            getTransaction({
              signature,
              maxSupportedTransactionVersion: 0,
            }),
          { retries: 4, minTimeout: 1200, factor: 2 },
        );
        const logs = tx?.meta?.logMessages;
        if (!tx || tx.meta?.err !== null || !Array.isArray(logs)) return;

        for (const event of decodeSolanaProgramTradeEvents(logs)) {
          const totalFee = event.platformFeeLamports + event.supplySideFeeLamports;
          dailyVolume.add(ADDRESSES.solana.SOL, event.grossSolLamports.toString());
          if (totalFee > 0n) {
            dailyFees.add(ADDRESSES.solana.SOL, totalFee.toString(), LABEL.CURVE_FEES);
          }
          if (event.platformFeeLamports > 0n) {
            dailyRevenue.add(
              ADDRESSES.solana.SOL,
              event.platformFeeLamports.toString(),
              LABEL.CURVE_FEES_PROTOCOL,
            );
          }
          if (event.supplySideFeeLamports > 0n) {
            dailySupplySideRevenue.add(
              ADDRESSES.solana.SOL,
              event.supplySideFeeLamports.toString(),
              LABEL.CURVE_FEES_CREATORS,
            );
          }
        }
      });

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const fetchRobinhood = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const curveSet = new Set<string>();
  for (const factory of ROBINHOOD_FACTORIES) {
    const launchLogs = await options.getLogs({
      target: factory.address,
      eventAbi: LAUNCHED_EVENT,
      fromBlock: factory.fromBlock,
      cacheInCloud: true,
    });
    for (const log of launchLogs) {
      if (log.curve) curveSet.add(String(log.curve).toLowerCase());
    }
  }

  const curves = Array.from(curveSet);
  if (curves.length > 0) {
    const [buyLogs, sellLogs, graduatedFlags] = await Promise.all([
      options.getLogs({ targets: curves, eventAbi: BOUGHT_EVENT }),
      options.getLogs({ targets: curves, eventAbi: SOLD_EVENT }),
      options.api.multiCall({
        abi: "function graduated() view returns (bool)",
        calls: curves,
      }),
    ]);

    for (const log of buyLogs) {
      const ethIn = BigInt(log.ethIn);
      const platformFee = BigInt(log.platformFee);
      const creatorFee = BigInt(log.creatorFee);
      const totalFee = platformFee + creatorFee;

      // Bought.ethIn is gross ETH paid by the buyer (fees included).
      dailyVolume.addGasToken(ethIn);
      if (totalFee > 0n) dailyFees.addGasToken(totalFee, LABEL.CURVE_FEES);
      if (platformFee > 0n) dailyRevenue.addGasToken(platformFee, LABEL.CURVE_FEES_PROTOCOL);
      if (creatorFee > 0n) dailySupplySideRevenue.addGasToken(creatorFee, LABEL.CURVE_FEES_CREATORS);
    }

    for (const log of sellLogs) {
      const ethOut = BigInt(log.ethOut);
      const platformFee = BigInt(log.platformFee);
      const creatorFee = BigInt(log.creatorFee);
      const totalFee = platformFee + creatorFee;

      // Sold.ethOut is net of fees; add fees back for gross trade volume.
      dailyVolume.addGasToken(ethOut + totalFee);
      if (totalFee > 0n) dailyFees.addGasToken(totalFee, LABEL.CURVE_FEES);
      if (platformFee > 0n) dailyRevenue.addGasToken(platformFee, LABEL.CURVE_FEES_PROTOCOL);
      if (creatorFee > 0n) dailySupplySideRevenue.addGasToken(creatorFee, LABEL.CURVE_FEES_CREATORS);
    }

    const graduatedCurves = curves.filter((_, idx) => Boolean(graduatedFlags[idx]));
    if (graduatedCurves.length > 0) {
      const poolKeys = await options.api.multiCall({
        abi: "function graduationPoolKey() view returns (address,address,uint24,int24,address)",
        calls: graduatedCurves,
      });
      const hooks = Array.from(
        new Set(
          poolKeys
            .map((key: any) => (key && key[4] ? String(key[4]).toLowerCase() : ""))
            .filter((addr: string) => addr && addr !== ZERO_ADDRESS),
        ),
      );
      if (hooks.length > 0) {
        const hookFeeLogs = await options.getLogs({
          targets: hooks,
          eventAbi: FEES_ACCRUED_EVENT,
        });
        for (const log of hookFeeLogs) {
          // Count native ETH hook fees only; launched-token fee legs are not priced on CoinGecko.
          if (String(log.currency).toLowerCase() !== ZERO_ADDRESS) continue;
          const platformFee = BigInt(log.platformFee);
          const creatorFee = BigInt(log.creatorFee);
          const totalFee = platformFee + creatorFee;
          if (totalFee > 0n) dailyFees.addGasToken(totalFee, LABEL.HOOK_FEES);
          if (platformFee > 0n) dailyRevenue.addGasToken(platformFee, LABEL.HOOK_FEES_PROTOCOL);
          if (creatorFee > 0n) dailySupplySideRevenue.addGasToken(creatorFee, LABEL.HOOK_FEES_CREATORS);
        }
      }
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume:
    "Gross native-asset trading volume (SOL on Solana, ETH on Robinhood Chain) on Limitless Launchpad bonding curves before token graduation. Post-graduation swaps on receiving DEX pools are excluded.",
  Fees:
    "Total on-chain trading fees paid by traders on Limitless Launchpad bonding curves (1.25% on Solana, 1% on Robinhood Chain) plus native-ETH post-graduation hook fees on Robinhood Chain.",
  UserFees:
    "Total on-chain trading fees paid directly by traders on Limitless Launchpad bonding-curve trades and graduated Robinhood Chain hook swaps.",
  Revenue:
    "Protocol treasury share of on-chain Limitless Launchpad trading fees (0.75% of Solana bonding-curve trades; 0.20% of Robinhood Chain self-launch trades and post-graduation native-ETH hook fees).",
  ProtocolRevenue:
    "Protocol treasury share of on-chain Limitless Launchpad trading fees retained by the protocol.",
  SupplySideRevenue:
    "Creator and rewards share of on-chain Limitless Launchpad trading fees (0.50% to creators on Solana plus any rewards fee; 0.80% to creators on Robinhood Chain self-launch trades and post-graduation native-ETH hook fees).",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.CURVE_FEES]:
      "On-chain trading fees charged on Limitless Launchpad bonding-curve buys and sells.",
    [LABEL.HOOK_FEES]:
      "Native-ETH fees accrued by Limitless Launchpad Uniswap v4 hooks on graduated Robinhood Chain pools.",
  },
  UserFees: {
    [LABEL.CURVE_FEES]:
      "On-chain trading fees paid by traders on Limitless Launchpad bonding-curve buys and sells.",
    [LABEL.HOOK_FEES]:
      "Native-ETH fees paid by traders through Limitless Launchpad Uniswap v4 hooks on graduated Robinhood Chain pools.",
  },
  Revenue: {
    [LABEL.CURVE_FEES_PROTOCOL]:
      "Protocol treasury share of Limitless Launchpad bonding-curve trade fees.",
    [LABEL.HOOK_FEES_PROTOCOL]:
      "Protocol treasury share of native-ETH fees accrued by graduated Robinhood Chain hooks.",
  },
  ProtocolRevenue: {
    [LABEL.CURVE_FEES_PROTOCOL]:
      "Protocol treasury share of Limitless Launchpad bonding-curve trade fees.",
    [LABEL.HOOK_FEES_PROTOCOL]:
      "Protocol treasury share of native-ETH fees accrued by graduated Robinhood Chain hooks.",
  },
  SupplySideRevenue: {
    [LABEL.CURVE_FEES_CREATORS]:
      "Token creator (and Solana rewards pool) share of Limitless Launchpad bonding-curve trade fees.",
    [LABEL.HOOK_FEES_CREATORS]:
      "Token creator share of native-ETH fees accrued by graduated Robinhood Chain hooks.",
  },
};

const adapter: Adapter = {
  version: 2,
  // Solana scans program signatures via RPC; daily pulls avoid 24x redundant RPC signature pagination.
  pullHourly: false,
  adapter: {
    [CHAIN.SOLANA]: {
      fetch: fetchSolana,
      start: "2026-11-17",
    },
    [CHAIN.ROBINHOOD]: {
      fetch: fetchRobinhood,
      start: "2026-11-17",
    },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
