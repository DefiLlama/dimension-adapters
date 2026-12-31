import request from "graphql-request";
import { Dependencies, type FetchOptions, type SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { queryDuneSql } from "../helpers/dune";
import { addTokensReceived, getSolanaReceived } from "../helpers/token";

const graphUrl = "https://indexer.beezie.io/";

type FetchItemResult = {
  clawMachine: string;
  user: string;
  tokenId: string;
  currency: string;
  swapValue: string;
  price: string;
  timestamp: string;
};

const getQuery = (
  fromTimestamp: number,
  toTimestamp: number,
  endCursor: any,
) => `{
  clawMachineWins(
    where: {
      timestamp_gte: "${fromTimestamp}",
      timestamp_lt: "${toTimestamp}"
    },
    orderBy: "timestamp",
    orderDirection: "desc",
    after: ${endCursor ? `"${endCursor}"` : null},
    limit: 1000
  ) {
    items {
      clawMachine,
      user,
      tokenId,
      currency,
      swapValue,
      price,
      timestamp
    },
    pageInfo {
      endCursor,
      hasNextPage
    },
    totalCount
  }
}`;

const fetchFlow: any = async ({
  createBalances,
  fromTimestamp,
  toTimestamp,
}: FetchOptions) => {
  const dailyVolume = createBalances();

  let hasNextPage = true;
  let endCursor = null;
  while (hasNextPage) {
    const query: string = getQuery(fromTimestamp, toTimestamp, endCursor);
    const res = await request(graphUrl, query);
    if (res?.clawMachineWins?.items?.length > 0) {
      res.clawMachineWins.items.forEach((item: FetchItemResult) =>
        dailyVolume.add(item.currency, item.swapValue),
      );
    }
    hasNextPage = res?.clawMachineWins?.pageInfo?.hasNextPage ?? false;
    endCursor = res?.clawMachineWins?.pageInfo?.endCursor ?? null;
  }
  return { dailyVolume };
};

const abi = {
  clawMachineCreated: "event ClawMachineCreated(address indexed clawMachine)",
  clawMachineV3Created: "event ClawMachineV3Created(address indexed clawMachine)",
  played: "event Played(address indexed user, uint256 indexed amount)",
  playedV3:
    "event Played(address indexed user, uint256 indexed playId, uint256 nonce, uint8 times, uint256 amount, bytes32 seedCommitment)",
  playToken: "function playToken() view returns (address)",
};

const clawMachineFactory = "0x8B50BAB7464764f6d102a9819B7db967256Db14c";
const bidRouter = "0x80d7C04B738eF379971a6b73f25B1A71ea1c820D";
const paymentToken = ADDRESSES.base.USDC;

// Transfers from these addresses to BidRouter are claw swaps (not P2P marketplace).
// 0xaa9cfa... is the factory's clawFinanceWallet: since ClawMachineV3 (2026-07-23)
// it receives full play prices and funds swap-back buybacks through the BidRouter.
const CLAW_MANAGERS = new Set(
  [
    "0xaa9cfaa6cab4d3bfeeab5dee99401df22f855a6b",
    "0x2129836a9ee21cD92129B05453F4Bdbd879566D7",
    "0x46e2Af76235d2fb959cf725f73443042a9aF7080",
    "0x279Dd5eE509783D04F002FDFc3d688a911557305",
    "0x61aA186Be094041F5C8C41c6AadF210532111fDc",
    "0xBa2b26Dd25C57838B7E500c539e0d85293d96FD4",
    "0xa69D72428AfFcCEcAc7C2fa91492480273E41200",
    "0x48C27EF6218Bc4f0714dd00df6941868B1afa54a",
    "0x69daaBeD9750a96F0eE7340b800930366D9dC976",
    "0x3BD1141C1dc3E74197411452DcAd9B1b2b6329F2",
  ].map((a) => a.toLowerCase()),
);

const fetchBase = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  // V1/V2 and V3 machines are announced through different events on the same
  // (upgradeable) factory.
  const [clawMachineCreatedLogs, clawMachineV3CreatedLogs] = await Promise.all([
    options.getLogs({
      target: clawMachineFactory,
      eventAbi: abi.clawMachineCreated,
      fromBlock: 40451500,
      cacheInCloud: true,
    }),
    options.getLogs({
      target: clawMachineFactory,
      eventAbi: abi.clawMachineV3Created,
      fromBlock: 40451500,
      cacheInCloud: true,
    }),
  ]);

  const clawMachines = [
    ...clawMachineCreatedLogs,
    ...clawMachineV3CreatedLogs,
  ].map((log: any) => log.clawMachine);

  const playTokens = await options.api.multiCall({
    abi: abi.playToken,
    calls: clawMachines,
    permitFailure: true,
  });

  const machineToToken = new Map<string, string>();
  const validMachines: string[] = [];
  clawMachines.forEach((machine, i) => {
    if (playTokens[i]) {
      machineToToken.set(machine.toLowerCase(), playTokens[i]);
      validMachines.push(machine);
    }
  });

  // V2 and V3 emit different Played signatures; fetch both. onlyArgs: false so
  // log.address is available to map each play to its machine's play token.
  const [playedLogs, playedV3Logs] = await Promise.all([
    options.getLogs({
      targets: validMachines,
      eventAbi: abi.played,
      onlyArgs: false,
    }),
    options.getLogs({
      targets: validMachines,
      eventAbi: abi.playedV3,
      onlyArgs: false,
    }),
  ]);

  for (const log of [...playedLogs, ...playedV3Logs]) {
    const machine = log.address?.toLowerCase() ?? "";
    const token = machineToToken.get(machine);
    if (!token) continue;

    dailyVolume.add(token, log.args.amount);
  }

  const swapVolume = options.createBalances();
  await addTokensReceived({
    options,
    target: bidRouter,
    balances: swapVolume,
    token: paymentToken,
    fromAdddesses: [...CLAW_MANAGERS],
  });

  const marketplaceVolume = options.createBalances();
  await addTokensReceived({
    options,
    target: bidRouter,
    balances: marketplaceVolume,
    token: paymentToken,
    // Indexer rows use `from_address`; parsed getLogs events use `from`
    logFilter: (log: any) =>
      !CLAW_MANAGERS.has((log.from ?? log.from_address ?? "").toLowerCase()),
  });

  dailyVolume.add(swapVolume);
  dailyVolume.add(marketplaceVolume);

  return { dailyVolume };
};

// --- Solana ---
//
// Beezie on Solana runs its own Anchor programs, so there are no Played logs or
// BidRouter hop to read. Volume comes from two places:
//
// 1. Claw plays — every play transfers USDC to the claw factory's
//    `centralized_pool_wallet`. Verified against mainnet: 10 inflow transfers
//    totalling 75.00 USDC against 10 recorded plays worth $75.00, and 4
//    transfers totalling 25.00 against 4 plays worth $25.00 — inflow count
//    matches play count exactly. The buyback fee stays in the pool as a
//    pool-to-pool transfer, so transfers sent by the pool itself are excluded.
//
// 2. Swaps — a buyback pays the user directly from the pool wallet, so there is
//    no recipient to read. Each buyback's BuybackExecuted event (emit_cpi)
//    carries the gross swap value, read straight from the event.
//
// 3. Marketplace sales — a sale pays the seller directly, an arbitrary wallet,
//    but charges a known 600bps royalty to dedicated wallets, so the traded
//    value is recovered from it. Exact arithmetic rather than an estimate,
//    though it assumes the rate stays 600bps — if the Core royalty percentage is
//    ever retuned, this must be retuned with it.

const SOLANA_USDC = ADDRESSES.solana.USDC;

// Every pool wallet the claw factory has pointed at, newest first. Old ones
// stay so history keeps counting, and pool-to-pool moves between them are
// excluded like any other transfer the pool sends itself.
const SOLANA_CLAW_POOL_WALLETS = [
  "5JBxgSMDiuzFviPvmhScxo8FbJgTkWS6PDy77qsDNmeQ",
  "HxC3wwuMLgb44g8H2g2hYDDNdrWxtyuFiT9TNqUwHR82",
  "3K3MmyppnUDhd2o7qSYL8fmcw44f9gm4MdweFr1kF1xY",
];
// USDC accounts of the pool wallets above, same order.
const SOLANA_CLAW_POOL_USDC_ACCOUNTS = [
  "7WNczFwEYSrQSG7nWfDyJnVTSy3wB8PG8Ky99f4DReva",
  "4GwfrCbTqFq6fGGbunX5jcxTdb2M2EoPYBcU5HZYuJ6Z",
  "6a8h8nwXrvsJMPFbHqaQEQqZ18FzvsJzBiXj2SdTzB4C",
];
// Wallets that top up the pools, each followed by the USDC account(s) it sent
// from. They only send plain transfers, never pay inside a claw-program tx, so
// excluding them drops no plays. Snapshot from a scan of every pool tx since
// 2026-06-28, taken 2026-11-24 (see PR #11312).
const SOLANA_CLAW_POOL_FUNDERS = [
  "2PjQx7qUUYnNPqmyXtP1ScauG3eYbq65rMkju5FEc3gW", // treasury multisig vault (Squads)
  "CPT6zgzC9nQvAXccJJCBfhPotbqXA2Yf9qNU97unFrCU",
  "HPBSt5k8Lrm7zp3SJ7GECDocKn6TDxSP3bygWAKrU4Q5", // treasury
  "AMA8rDnujbnDCe9m7UrS6CrcZGVRH7itJxyFwzadNU2m",
  "6LY1JzAFVZsP2a2xKrtU6znQMQ5h4i7tocWdgrkZzkzF", // exchange hot wallet: withdrawals straight into the pool
  "8g1gYt8tFYP8Yo4Wvz1VpUsfouH1kL79wxeiRvyB4hND",
  "4XgV4PgJsLEL1TrbTvKDxg1njoZuKouFHur4WAcWTt3o",
  "EXj5URFQ1kWrWEbHJpK4kURvzrtA1dtCgCFrUG6Sx8ty", // swap-fee wallet sweeping fees into the pool
  "DCNrRnjXMjyMbdPHaEXfDik8LXZ3UCdvkzQRY6KvSu5E",
  "RNXDmNbPCaSxmsft6My1U5HKj91ZagztxWALq24KMLL", // swap-fee wallet sweeping fees into the pool
  "HEcN54bX5HH2H6V5sQP6TX8ZbFJ7Aa1xr7krB6XTqWuf",
  "ppUYoqfCmntA9MBtH5PjD1HS3WQQUw58PmpzbNA4e4p", // marketplace platform-fee wallet
  "37N2ww3itDNgQBNWzuDCYyv7ssX9uriKC868ibPFwm6S",
  "DVNnFArZavoagFdyHyEYH9gmRRoma2vLW5dsy8Y2q9WR", // marketplace creator-fee wallet
  "GjCxW9PdP5AAa4gR6Gsfb4gA4Jk64Aza4ZqYgKyo3B2t",
  "GbrgaBuLmLH6PN8xE12HCTdZRwh3HxJoC4fVzfezgEnp", // marketplace platform-fee wallet from 2026-12-22
  "D4GbMJzwDZsHkuvj4NnKJFQBiez5Ldh4BiMosw3QsLN6",
  "6ZwUzXdnqkrU5XJWD2TC8bcxmRjrTcxjZPGGKq881iix", // marketplace creator-fee wallet from 2026-12-22
  "32phXC8T9S9C7TrH6GdxcEs6KWfjYvM35mGH7w7y9EaZ",
  "9DervLqafe1AJSgBiLxzf2S88eeYNnJurb8FZUcM919d", // drop program vault (drop sale proceeds)
  "6tRZbWA2j5SwZFPTiKH6oPPj4pqZzMShzbFKg9dY9Ued",
  "485uyGQxqU9FbV4hLmHLJswp8GbfukrgtxmijM4gPhmy", // custody wallet
  "12pdcBF9rzQV6aJ7k3eRo28MTDnw9fU1XjCZVdfwWC6L",
  "BvXzfF1K9VnkopbC2mK3i4X8mNUhdHyUbpbJAUTCMmxz", // moved the HxC3… balance to 5JBx… on 2026-11-16
  "GLkMggn8Vr6dCc1E58ro4kjY1VoYpkRPeC9JgVCDkbZM",
  "E1bQJ8eMMn3zmeSewW3HQ8zmJr7KR75JonbwAtWx2bux", // CCTP: USDC bridged in from Base
  "6xTBTqJMBr5m7BKqVxmW2x11DfqUwtD3TJsqpxELx72L",
];

// BuybackExecuted borsh layout after the 8-byte Anchor event tag and 8-byte
// discriminator: buyback_id u64, machine_id u64, user (32), nft_mints
// Vec<Pubkey> (u32 length at byte 65, then 32 each), collection (32),
// manager_wallet (32), gross u64, net u64, total_fee u64, payment_mint (32).
const SOLANA_CLAW_PROGRAM = "BZCjgSRmWWGijSDrSBEzx47Yx9WTvqrhWCff5kVA7VsM";
const BUYBACK_EXECUTED_EVENT = "0xe445a52e51cb9a1d966d9d0a7c1826bd";

// The Core royalties plugin's platform + creator split on a marketplace sale.
const SOLANA_MARKETPLACE_FEE_BPS = 600;
const SOLANA_MARKETPLACE_FEE_WALLETS = [
  "GbrgaBuLmLH6PN8xE12HCTdZRwh3HxJoC4fVzfezgEnp", // marketplace platform fee, from 2026-12-22
  "6ZwUzXdnqkrU5XJWD2TC8bcxmRjrTcxjZPGGKq881iix", // marketplace creator fee, from 2026-12-22
  "ppUYoqfCmntA9MBtH5PjD1HS3WQQUw58PmpzbNA4e4p", // marketplace platform fee, until 2026-12-22
  "DVNnFArZavoagFdyHyEYH9gmRRoma2vLW5dsy8Y2q9WR", // marketplace creator fee, until 2026-12-22
];

const fetchSolanaSwapVolume = async (options: FetchOptions) => {
  const rows = await queryDuneSql(
    options,
    `
    WITH buybacks AS (
      SELECT
        data,
        CAST(bytearray_to_uint256(bytearray_reverse(bytearray_substring(data, 65, 4))) AS BIGINT) * 32 AS mints_len
      FROM solana.instruction_calls
      WHERE executing_account = '${SOLANA_CLAW_PROGRAM}'
        AND tx_success
        AND bytearray_substring(data, 1, 16) = ${BUYBACK_EXECUTED_EVENT}
        AND TIME_RANGE
    )
    SELECT COALESCE(SUM(CAST(bytearray_to_uint256(bytearray_reverse(bytearray_substring(data, 133 + mints_len, 8))) AS DOUBLE)), 0) AS gross
    FROM buybacks
    WHERE bytearray_substring(data, 157 + mints_len, 32) = from_base58('${SOLANA_USDC}')
  `
  );
  return rows[0]?.gross ?? 0;
};

const fetchSolana = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  // Restricted to USDC — every Beezie settlement on Solana is USDC, so any
  // other token in these wallets is a stray transfer, not traded value.
  await getSolanaReceived({
    options,
    balances: dailyVolume,
    targets: SOLANA_CLAW_POOL_WALLETS,
    mints: [SOLANA_USDC],
    blacklists: [
      ...SOLANA_CLAW_POOL_WALLETS,
      ...SOLANA_CLAW_POOL_USDC_ACCOUNTS,
      ...SOLANA_CLAW_POOL_FUNDERS,
    ],
  });

  dailyVolume.add(SOLANA_USDC, await fetchSolanaSwapVolume(options));

  const marketplaceFees = options.createBalances();
  await getSolanaReceived({
    options,
    balances: marketplaceFees,
    targets: SOLANA_MARKETPLACE_FEE_WALLETS,
    mints: [SOLANA_USDC],
  });
  dailyVolume.addBalances(
    marketplaceFees.clone(10_000 / SOLANA_MARKETPLACE_FEE_BPS)
  );

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    // [CHAIN.FLOW]: {
    // 	start: '2025-01-04',
    // 	fetch: fetchFlow,
    // },
    [CHAIN.BASE]: {
      start: "2026-01-06",
      fetch: fetchBase,
    },
    [CHAIN.SOLANA]: {
      start: "2026-06-28",
      fetch: fetchSolana,
    },
  },
  isExpensiveAdapter: true,
  dependencies: [Dependencies.ALLIUM, Dependencies.DUNE],
};

export default adapter;
