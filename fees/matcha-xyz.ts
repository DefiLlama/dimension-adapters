import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { addTokensReceived, getEVMTokenTransfers } from "../helpers/token";
import { queryAllium } from "../helpers/allium";
import { isCoreAsset } from "../helpers/prices";

// Solana: Matcha's swap fee (https://help.matcha.xyz/en/articles/3953360-are-there-any-fees-to-make-a-trade, "including Solana")
// is paid to this wallet inside the swap instruction, first on 2026-08-21
// (2kxWG9EedYUwoB5KwNfoRi125hfcog8GSCV5ytdK69HzqZVw4XqTD8xr11L3aTtVVqnZbD3RfRrD5p2YDM4zZrfT, 0.25% in SOL)
const SOLANA_FEE_WALLET = '9N2J4Wz2WN9LXnpu8gyC9q3AC4VAdjJFeJewgEAdgU5H'
// the two routes that pay it: 0x Settler on Solana (e.g. 2SH9GdW5LL1fqtdLuqvNFxotxp1enGvRMrhNKiakcTX6BLx9U795wHNwthiNVwYGJZsVXLV4ZsAHpPKPcR6aPTQ4)
// and Jupiter v6 routes with the fee as platform fee (e.g. BJMPWSNVRR28kJ39Biri6NZSTvec7Kjs3537YafNBhNMBwQfP3kogaAeAS2FpeNu69ohF25wAx8wWEXGf5P3F9L).
// Transfers into the wallet from any other program (airdrops, spam tokens) are not fees.
const SOLANA_SWAP_PROGRAMS = ['Sett1erwx2eqT5A8uvu8GBxDFT2W5TNnhirL7hLmb8m', 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4']

// Matcha's limit order fee, up to 0.25% (orders salted keccak256('0x-matcha')), e.g. ethereum 0xba4a320277fce34d1e6c9c67566fc07461e7db8896244a15f2f00eb193d3fef1
const LIMIT_ORDER_FEE_WALLET = '0x9b858be6e3047d88820f439b240deac2418a2551'
// limit orders settled as 0x v4 native orders until 2025-06, on the 1inch Limit Order Protocol (FeeTaker pays the fee) from 2025-07-10
const ONEINCH_LOP_START = '2025-07-10'
const ZEROX_EXCHANGE_PROXY = '0xdef1c0ded9bec7f1a1670819833240f027b25eff'
const ZEROX_V4_CHAINS: string[] = [CHAIN.ETHEREUM, CHAIN.POLYGON, CHAIN.BSC]
const ONEINCH_FEE_TAKER = '0xc0dfdb9e7a392c3dbbe7c6fbe8fbc1789c9fe05e'
const ONEINCH_LOP_CHAINS: string[] = [CHAIN.ETHEREUM, CHAIN.BASE, CHAIN.ARBITRUM, CHAIN.POLYGON, CHAIN.BSC, CHAIN.OPTIMISM, CHAIN.AVAX]
const LIMIT_ORDER_FILLED_EVENT = 'event LimitOrderFilled(bytes32 orderHash, address maker, address taker, address feeRecipient, address makerToken, address takerToken, uint128 takerTokenFilledAmount, uint128 makerTokenFilledAmount, uint128 takerTokenFeeFilledAmount, uint256 protocolFeePaid, bytes32 pool)'

// the fee is paid in the order's buy token; long-tail ones are often mispriced, so only core assets count
const fetchLimitOrderFees = async (options: FetchOptions) => {
  const fees = options.createBalances()
  if (options.startOfDay >= Date.parse(ONEINCH_LOP_START) / 1e3) {
    if (ONEINCH_LOP_CHAINS.includes(options.chain))
      await addTokensReceived({ options, balances: fees, target: LIMIT_ORDER_FEE_WALLET, fromAdddesses: [ONEINCH_FEE_TAKER], logFilter: (log: any) => isCoreAsset(options.chain, log.token) })
  } else if (ZEROX_V4_CHAINS.includes(options.chain)) {
    const fills = await options.getLogs({ target: ZEROX_EXCHANGE_PROXY, eventAbi: LIMIT_ORDER_FILLED_EVENT })
    fills.forEach((fill: any) => {
      if (fill.feeRecipient.toLowerCase() === LIMIT_ORDER_FEE_WALLET && isCoreAsset(options.chain, fill.takerToken))
        fees.add(fill.takerToken, fill.takerTokenFeeFilledAmount)
    })
  }
  return fees
}

const fetchSolanaFees = async (options: FetchOptions) => {
  const rows = await queryAllium(`
    WITH fees AS (
      SELECT mint, SUM(raw_amount) AS amount
      FROM solana.assets.transfers
      WHERE to_address = '${SOLANA_FEE_WALLET}'
        AND from_address != '${SOLANA_FEE_WALLET}'
        AND outer_program_id IN (${SOLANA_SWAP_PROGRAMS.map((id) => `'${id}'`).join(', ')})
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      GROUP BY mint
    ),
    checks AS (
      -- the table already holds blocks past the window, so a window without fees is not ingestion lag
      SELECT EXISTS (SELECT 1 FROM solana.assets.transfers
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    )
    SELECT checks.indexed, fees.mint, fees.amount
    FROM checks
    LEFT JOIN fees ON TRUE
  `)
  if (!rows.length || !rows[0].indexed)
    throw new Error(`matcha-xyz: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`)

  const dailyFees = options.createBalances()
  rows.forEach((row: any) => {
    // native SOL transfers carry the wrapped SOL mint in this table
    if (row.mint) dailyFees.add(row.mint, row.amount, METRIC.TRADING_FEES)
  })
  return dailyFees
}

const fetch: any = async (options: FetchOptions) => {
  if (options.chain === CHAIN.SOLANA) {
    const dailyFees = await fetchSolanaFees(options)
    return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees }
  }

  const balances = await getEVMTokenTransfers({
    options,
    blacklistTxFromAddresses: ['0x38F5E5b4DA37531a6e85161e337e0238bB27aa90'],
    // the wallet also swaps fees it already collected (USDT, DAI, ...) into USDC through relayed 0x Settler
    // transactions it does not send itself; what comes back in a transaction where the wallet sends a token is not a fee
    blacklistTxsWithTransferFrom: ['0x38F5E5b4DA37531a6e85161e337e0238bB27aa90'],
    toAddresses: ['0x38F5E5b4DA37531a6e85161e337e0238bB27aa90'],
  })
  const dailyFees = options.createBalances();
  dailyFees.addBalances(balances, METRIC.TRADING_FEES);

  dailyFees.addBalances(await fetchLimitOrderFees(options), 'Limit Order Fees');

  return {
    dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees
  }
}

const methodology = {
  Fees: 'Matcha takes a 0.05% - 0.25% fee on certain pairs for matcha auto trades. On Solana, the fees paid into Matcha\'s Solana fee wallet inside 0x Settler and Jupiter v6 swaps. On limit orders, a fee of up to 0.25% charged when an order fills, paid in the token the order buys; only fees paid in core assets (stablecoins, wrapped native coins, BTC, ETH and other majors) are counted.',
  Revenue: 'all fees are collected by matcha',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: 'Matcha takes a 0.05% - 0.25% fee on certain pairs for matcha auto trades. On Solana, the fees paid into Matcha\'s Solana fee wallet inside 0x Settler and Jupiter v6 swaps.',
    'Limit Order Fees': 'Matcha\'s fee of up to 0.25% on filled limit orders, paid in the token the order buys, on 0x v4 native orders until June 2025 and on the 1inch Limit Order Protocol from July 2025. Only fees paid in core assets (stablecoins, wrapped native coins, BTC, ETH and other majors) are counted.',
  },
}

const chainConfig = {
  [CHAIN.ETHEREUM]: { start: '2023-06-07' },
  [CHAIN.BASE]: { start: '2024-03-06' },
  [CHAIN.POLYGON]: { start: '2023-02-23' },
  [CHAIN.ARBITRUM]: { start: '2024-02-12' },
  [CHAIN.BSC]: { start: '2023-09-12' },
  [CHAIN.AVAX]: { start: '2024-11-05' },
  [CHAIN.OPTIMISM]: { start: '2024-04-01' },
  [CHAIN.MONAD]: { start: '2025-11-24' },
  // [CHAIN.LINEA]: { start: '2023-06-01' },
  [CHAIN.PLASMA]: { start: '2025-10-01' },
  // [CHAIN.BERACHAIN]: { start: '2025-02-06' },
  [CHAIN.MANTLE]: { start: '2023-11-01' },
  [CHAIN.SCROLL]: { start: '2024-10-02' },
  [CHAIN.ROBINHOOD]: { start: '2026-07-07' },
  [CHAIN.SOLANA]: { start: '2026-08-21' },
  // [CHAIN.ABSTRACT]: { start: '2023-06-01' },
  // [CHAIN.MODE]: { start: '2023-06-01' },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  dependencies: [Dependencies.ALLIUM],
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology
}

export default adapter;
