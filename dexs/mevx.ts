import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { SOLANA_FLAT_TRANSFER_LAMPORTS } from "../helpers/solana";

// ref https://dune.com/queries/4179280/7034657
const chainConfig: Record<string, { start: string; duneChain: string; wallets: string[] }> = {
  [CHAIN.SOLANA]: {
    start: "2024-07-26",
    duneChain: "solana",
    wallets: [
      "3kxSQybWEeQZsMuNWMRJH4TxrhwoDwfv41TNMLRzFP5A",
      "BS3CyJ9rRC4Tp8G7f86r6hGvuu3XdrVGNVpbNM9U5WRZ",
      "4Lpvp1q69SHentfYcMBUrkgvppeEx6ovHCSYjg4UYXiq",
      "4DGMLhJqTBAB9xs1FodvXrfbdo5YqPSfDRaK1KZFXd1V",
    ],
  },
  [CHAIN.BSC]: {
    start: "2025-04-05",
    duneChain: "bnb",
    wallets: [
      "0xE22B05eEBfd497adF4f54c033e028500e5AC19d8",
      "0x0422B4799A2ea25E9bd72210daA87F2B03CeF18B",
    ],
  },
  // routers deployed by 0x2803e6... (as on BSC) pay the fee in ETH to 0xE22B05... inside each swap tx
  [CHAIN.BASE]: {
    start: "2025-04-06", // first fee from router 0xa4ad341f...
    duneChain: "base",
    wallets: [
      "0xE22B05eEBfd497adF4f54c033e028500e5AC19d8",
      "0x0422B4799A2ea25E9bd72210daA87F2B03CeF18B",
    ],
  },
  [CHAIN.ETHEREUM]: {
    start: "2025-04-08", // first fees from routers 0x001359f8... and 0x9b69c7bc...
    duneChain: "ethereum",
    wallets: [
      "0xE22B05eEBfd497adF4f54c033e028500e5AC19d8",
      "0x0422B4799A2ea25E9bd72210daA87F2B03CeF18B",
    ],
  },
};

const formatSolanaAddresses = (addresses: string[]) => addresses.map((address) => `'${address}'`).join(", ");
const formatEvmAddresses = (addresses: string[]) => addresses.map((address) => address.toLowerCase()).join(", ");

const fetchSolana = async (options: FetchOptions) => {
  const { wallets } = chainConfig[CHAIN.SOLANA];
  const [row] = await queryDuneSql(options, `
    WITH trades AS (
      SELECT d.tx_id, d.amount_usd
      FROM dex_solana.trades d
      WHERE TIME_RANGE
        AND d.trader_id NOT IN (${formatSolanaAddresses(wallets)})
        AND EXISTS (
          SELECT 1
          FROM solana.account_activity a
          WHERE TIME_RANGE
            AND a.tx_id = d.tx_id
            AND a.tx_success
            AND a.address IN (${formatSolanaAddresses(wallets)})
            AND a.balance_change NOT IN (${SOLANA_FLAT_TRANSFER_LAMPORTS})
        )
    )
    SELECT COALESCE(SUM(amount_usd), 0) AS volume
    FROM trades
  `);

  return Number(row?.volume);
};

const evmChains = Object.keys(chainConfig).filter((chain) => chain !== CHAIN.SOLANA);
const evmWallets = formatEvmAddresses(chainConfig[CHAIN.BSC].wallets);
const evmDuneChains = evmChains.map((chain) => `'${chainConfig[chain].duneChain}'`).join(", ");

const queryEvmVolumes = (options: FetchOptions) => queryDuneSql(options, `
    WITH trades AS (
      -- dex.trades has one row per pool hop: keep one leg per (tx_hash, tx_from), the user's wallet that signs the bot swap
      SELECT d.blockchain, d.amount_usd,
        ROW_NUMBER() OVER (PARTITION BY d.blockchain, d.tx_hash, d.tx_from ORDER BY d.amount_usd DESC NULLS LAST) AS rn
      FROM dex.trades d
      WHERE TIME_RANGE
        AND d.blockchain IN (${evmDuneChains})
        AND d.tx_from NOT IN (${evmWallets})
        AND (d.taker IS NULL OR d.taker NOT IN (${evmWallets}))
        AND EXISTS (
          SELECT 1
          FROM tokens.transfers t
          WHERE TIME_RANGE
            AND t.blockchain = d.blockchain
            AND t.tx_hash = d.tx_hash
            AND (t."from" IN (${evmWallets}) OR t."to" IN (${evmWallets}))
        )
    )
    SELECT c.blockchain, COALESCE(SUM(trades.amount_usd), 0) AS volume
    FROM (VALUES ${evmChains.map((chain) => `('${chainConfig[chain].duneChain}')`).join(", ")}) AS c(blockchain)
    LEFT JOIN trades ON trades.blockchain = c.blockchain AND trades.rn = 1
    GROUP BY 1
  `);

// one Dune query per window shared by the EVM chains (instead of prefetch, which also runs on Solana-only refills)
const evmVolumesByWindow: Record<string, Promise<any[]>> = {};

const fetchEvm = async (options: FetchOptions) => {
  const { duneChain } = chainConfig[options.chain];
  const rows = await (evmVolumesByWindow[`${options.startTimestamp}-${options.endTimestamp}`] ??= queryEvmVolumes(options));
  const row = rows.find((r: any) => r.blockchain === duneChain);
  if (!row) throw new Error(`No Dune volume row for ${duneChain}`);

  return Number(row.volume);
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const tenHoursAgo = Date.now() - (10 * 60 * 60 * 1000);
  if ((options.toTimestamp * 1000) > tenHoursAgo) {
    throw new Error("End timestamp is less than 10 hours ago, skipping due to dune indexing delay");
  }

  const volume = options.chain === CHAIN.SOLANA ? await fetchSolana(options) : await fetchEvm(options);

  dailyVolume.addUSDValue(volume);
  return { dailyVolume };
};

const methodology = {
  Volume: "Total USD swap volume routed through Mevx. Swaps made elsewhere that only send its Solana fee wallets a tiny flat SOL amount are excluded.",
};

const adapter: SimpleAdapter = {
  version: 1,
  adapter: chainConfig,
  fetch,
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  doublecounted: true,
  methodology,
};

export default adapter;
