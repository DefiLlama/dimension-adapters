import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getEnv } from "../helpers/env";
import { httpPost } from "../utils/fetchURL";

// Gloam's shielded pool (ShieldPoolPayments). Robinhood Chain, Tempo, Base and Ethereum share one
// address; Elysium and BNB Chain share another (the same deployer at the same nonce).
// Source: https://github.com/gloamtrade/gloam/blob/main/contracts/src/ShieldPoolCore.sol
// Deploy txs: Robinhood Chain 0x585d7310a3b2c29d024ea1dd80ab6b58730df933c470f3ec928fa035d05917bd,
// Tempo 0x2a04959f8980c49506305c72ec68bed261af02d49b8701cad0aeb9c500f4814b
const POOL = "0x39e28cde55cab798874746ac52cb4b5cc99a0194";
const ELYSIUM_POOL = "0x89d3042390204f57b8b4f8949d3c2203e4002164";

// Gloam names (GloamNames) on Robinhood Chain: an @name for a Gloam address, paid for each year in
// $GLOAM, which the contract sends to the Gloam treasury in the same transaction. One registry serves
// every chain. Source: https://github.com/gloamtrade/gloam/blob/main/contracts/src/GloamNames.sol
// Deploy tx 0xfb36dd019d816de8d55c2881ad2266bb9804e9af6ef69b9bbdf18e88f5227918 (block 119798738)
const NAMES = "0x62c435ce6886fa91e3b0e91500c6dc9219723457";
const NAME_REGISTRATION = "Name registration fees";
const NAME_RENEWAL = "Name renewal fees";

// Starknet: Gloam runs private accounts on Starknet's own privacy pool (STRK20,
// 0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a), which is not Gloam's, so
// it is not in TVL. Every move Gloam's relay sends for a user (add, pay, cash out, and a cash out to
// another chain) pays the relay a fixed fee in USDC (0.25 now), withdrawn to the relay inside the
// move's proof or paid from the one-time account of a cross-chain cash out. The relay holds no other
// USDC, so every USDC transfer it receives is a fee. Live terms: https://www.gloam.trade/api/starknet/relay
const STARKNET_RELAY = "0x4599d3c3b2563458752733b983e57d3df55decfbc66f33d432ca8f5db3ae4ec";
const STARKNET_USDC = "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
const STARKNET_TRANSFER = "0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9"; // selector of Transfer
const RELAY_FEES = "Relay fees";

async function starknetCall(method: string, params: unknown) {
  let lastError: unknown;
  for (const endpoint of [getEnv("STARKNET_RPC"), "https://starknet-rpc.publicnode.com"]) {
    if (!endpoint) continue;
    try {
      const response = await httpPost(endpoint, { jsonrpc: "2.0", id: 1, method, params });
      if (response.error) throw new Error(JSON.stringify(response.error));
      return response.result;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Starknet ${method} failed: ${lastError}`);
}

const starknetTimes = new Map<number, number>();
async function starknetBlockTime(height: number): Promise<number> {
  if (!starknetTimes.has(height)) {
    const block = await starknetCall("starknet_getBlockWithTxHashes", [{ block_number: height }]);
    starknetTimes.set(height, block.timestamp);
  }
  return starknetTimes.get(height)!;
}

/** The first Starknet block at or after a timestamp (Starknet has no timestamp-to-block call). */
async function starknetBlockAtOrAfter(timestamp: number, low = 0): Promise<number> {
  let high = Number(await starknetCall("starknet_blockNumber", [])) + 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((await starknetBlockTime(mid)) < timestamp) low = mid + 1;
    else high = mid;
  }
  return low;
}

async function starknetRelayFees(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const fromBlock = await starknetBlockAtOrAfter(options.fromTimestamp);
  const toBlock = (await starknetBlockAtOrAfter(options.toTimestamp, fromBlock)) - 1;
  if (toBlock < fromBlock) return dailyFees;
  let continuation_token: string | undefined;
  do {
    const result = await starknetCall("starknet_getEvents", [{
      from_block: { block_number: fromBlock },
      to_block: { block_number: toBlock },
      address: STARKNET_USDC,
      keys: [[STARKNET_TRANSFER], [], [STARKNET_RELAY]], // Transfer(from, to = the relay, amount)
      chunk_size: 1000,
      ...(continuation_token ? { continuation_token } : {}),
    }]);
    for (const event of result.events) {
      const amount = BigInt(event.data[0]) + (BigInt(event.data[1] ?? 0) << 128n);
      dailyFees.addCGToken("usd-coin", Number(amount) / 1e6, RELAY_FEES);
    }
    continuation_token = result.continuation_token;
  } while (continuation_token);
  return dailyFees;
}

// $GLOAM on Robinhood Chain, priced through its CoinGecko id (https://www.coingecko.com/en/coins/gloam).
const GLOAM = "0xdcd885f5c60b3ad49f6d58718696417314e8724d";

// unshield() keeps withdrawFeeBps (50 bps = 0.5% now, capped at 1% in the contract) of every
// cash-out in the pool as feesOwed[asset] and emits WithdrawFee. collectFees() later sends it to the
// fee recipient, so fees are counted when they are charged, not when they are collected.
const abis = {
  withdrawFee: "event WithdrawFee(bytes32 indexed nullifier, address indexed asset, uint256 fee)",
  nameRegistered:
    "event NameRegistered(bytes32 indexed node, string name, address indexed holder, bytes32 keyX, bytes32 keyY, uint64 expires, uint256 paid)",
  nameRenewed: "event NameRenewed(bytes32 indexed node, uint64 expires, uint256 paid)",
};

const chainConfig: Record<string, { start: string; pool?: string }> = {
  [CHAIN.ROBINHOOD]: { start: "2026-10-21", pool: POOL }, // deploy block 94194599
  [CHAIN.TEMPO]: { start: "2026-10-21", pool: POOL }, // deploy block 45172561
  [CHAIN.BASE]: { start: "2026-10-26", pool: POOL }, // deploy block 53109632
  [CHAIN.ETHEREUM]: { start: "2026-10-26", pool: POOL }, // deploy block 26276183
  [CHAIN.ELYSIUM]: { start: "2026-11-09", pool: ELYSIUM_POOL }, // deploy block 3248495
  [CHAIN.BSC]: { start: "2026-11-19", pool: ELYSIUM_POOL }, // deploy block 134431196
  [CHAIN.STARKNET]: { start: "2026-11-27" }, // relay fees, read in starknetRelayFees
};

const fetch = async (options: FetchOptions) => {
  if (options.chain === CHAIN.STARKNET) {
    const dailyFees = await starknetRelayFees(options);
    return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
  }
  const dailyFees = options.createBalances();
  const logs = await options.getLogs({ target: chainConfig[options.chain].pool!, eventAbi: abis.withdrawFee });
  for (const log of logs) {
    if (log.asset.toLowerCase() === GLOAM) dailyFees.addCGToken("gloam", Number(log.fee) / 1e18, METRIC.DEPOSIT_WITHDRAW_FEES);
    else dailyFees.add(log.asset, log.fee, METRIC.DEPOSIT_WITHDRAW_FEES);
  }

  if (options.chain === CHAIN.ROBINHOOD) {
    const [registered, renewed] = await Promise.all([
      options.getLogs({ target: NAMES, eventAbi: abis.nameRegistered }),
      options.getLogs({ target: NAMES, eventAbi: abis.nameRenewed }),
    ]);
    for (const log of registered) dailyFees.addCGToken("gloam", Number(log.paid) / 1e18, NAME_REGISTRATION);
    for (const log of renewed) dailyFees.addCGToken("gloam", Number(log.paid) / 1e18, NAME_RENEWAL);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const methodology = {
  Fees: "A 0.5% fee on every cash-out from the Gloam shielded pool, the yearly $GLOAM price of Gloam names (@names), and on Starknet a fixed relay fee on each move Gloam's relay sends. Deposits and private payments on the Gloam pool are free.",
  UserFees: "Users pay the 0.5% cash-out fee, taken from the amount they cash out, the price of the names they register or renew, and the Starknet relay fee.",
  Revenue: "All cash-out fees and name payments go to the Gloam treasury; Starknet relay fees go to Gloam's relay.",
  ProtocolRevenue: "All cash-out fees and name payments go to the Gloam treasury; Starknet relay fees go to Gloam's relay.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "0.5% of every cash-out (unshield) from the pool, read from WithdrawFee events.",
    [NAME_REGISTRATION]: "$GLOAM paid to register a Gloam name (50 / 15 / 5 GLOAM a year for 3 / 4 / 5+ characters), read from NameRegistered events.",
    [NAME_RENEWAL]: "$GLOAM paid to renew a Gloam name, read from NameRenewed events.",
    [RELAY_FEES]: "A fixed USDC fee (0.25 now) on each Starknet move Gloam's relay sends for a user (add, pay, cash out), read from USDC transfers to the relay.",
  },
  UserFees: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "0.5% of every cash-out, paid by the user cashing out.",
    [NAME_REGISTRATION]: "Paid by whoever registers the name.",
    [NAME_RENEWAL]: "Paid by whoever renews the name.",
    [RELAY_FEES]: "Paid by the user whose move the relay sends.",
  },
  Revenue: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "All cash-out fees are kept by the protocol.",
    [NAME_REGISTRATION]: "All name payments go to the Gloam treasury.",
    [NAME_RENEWAL]: "All name payments go to the Gloam treasury.",
    [RELAY_FEES]: "Kept by Gloam's Starknet relay, which pays the proving and STRK gas for those moves.",
  },
  ProtocolRevenue: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "All cash-out fees go to the Gloam treasury 0xB3900ac9350903218e4c7597bAb0f008F01B30B8.",
    [NAME_REGISTRATION]: "Sent by the GloamNames contract to the Gloam treasury 0xB3900ac9350903218e4c7597bAb0f008F01B30B8 in the same transaction.",
    [NAME_RENEWAL]: "Sent by the GloamNames contract to the Gloam treasury 0xB3900ac9350903218e4c7597bAb0f008F01B30B8 in the same transaction.",
    [RELAY_FEES]: "Paid to Gloam's Starknet relay 0x04599d3c3b2563458752733b983e57d3df55decfbc66f33d432ca8f5db3ae4ec.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
