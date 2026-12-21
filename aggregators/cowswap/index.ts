import { Dependencies, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";

const abis = {
  "Trade": "event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)", // gnosis
}

const NATIVE = new Set([
  ADDRESSES.null.toLowerCase(),
  ADDRESSES.GAS_TOKEN_2.toLowerCase(),
]);

const fetch = async ({ createBalances, getLogs, }: FetchOptions) => {
  const dailyVolume = createBalances()

  const logs = await getLogs({ target: '0x9008d19f58aabd9ed0d60971565aa8510560ab41', eventAbi: abis.Trade, })
  logs.forEach((log: any) => {
    if (NATIVE.has(log.buyToken.toLowerCase())) dailyVolume.addGasToken(log.buyAmount)
    else dailyVolume.add(log.buyToken, log.buyAmount)
  })
  return { dailyVolume }
};

// CoW Protocol's Solana settlement program: begin_settle moves each order's sell token from the user to the solver,
// e.g. https://solscan.io/tx/4fZGBGayry4DFpm9eTBtXTgn6FbkQCczCMkTJvYJZz83gq3BptZgHCae7U8QpVCCx2bGuY86ERytSYVRo2jyWQ2D
const SOLANA_SETTLEMENT = 'Moook87DzJ25dELx3LXJ3dnu5a4ERVFwKo1PWWF4p7Y'

const fetchSolana = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const rows = await queryDuneSql(options, `
    SELECT t.token_mint_address AS mint, SUM(t.amount) AS amount
    FROM tokens_solana.transfers t
    JOIN cow_protocol_solana.cow_settlement_call_begin_settle s
      ON t.tx_id = s.call_tx_id AND t.outer_instruction_index = s.call_outer_instruction_index
    WHERE s.call_executing_account = '${SOLANA_SETTLEMENT}'
      AND s.call_block_date >= date(from_unixtime(${options.startTimestamp}))
      AND s.call_block_date <= date(from_unixtime(${options.endTimestamp}))
      AND s.call_block_time >= from_unixtime(${options.startTimestamp})
      AND s.call_block_time < from_unixtime(${options.endTimestamp})
      AND t.block_date >= date(from_unixtime(${options.startTimestamp}))
      AND t.block_date <= date(from_unixtime(${options.endTimestamp}))
      AND t.block_time >= from_unixtime(${options.startTimestamp})
      AND t.block_time < from_unixtime(${options.endTimestamp})
    GROUP BY 1
  `)
  rows.forEach((row: any) => dailyVolume.add(row.mint, row.amount))
  return { dailyVolume }
};

// runAdapter drops every chain's record when one chain throws, so Dune's Solana indexing delay is checked once, before
// any chain runs, rather than in the Solana leg after the other chains have done their work.
const prefetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options)
}

const adapter: any = {
  version: 1, // the Solana leg reads Dune, which finishes a Solana day hours after it ends, so one daily run
  fetch,
  prefetch,
  adapter: {
    [CHAIN.ETHEREUM]: { start: '2023-05-31', },
    [CHAIN.XDAI]: { start: '2023-05-31', },
    [CHAIN.ARBITRUM]: { start: '2024-04-26', },
    [CHAIN.BASE]: { start: '2024-12-10', },
    [CHAIN.POLYGON]: { start: '2023-12-10', },
    [CHAIN.AVAX]: { start: '2025-03-10', },
    [CHAIN.LENS]: { start: '2025-06-16', },
    [CHAIN.BSC]: { start: '2025-09-04', },
    [CHAIN.LINEA]: { start: '2025-10-23', },
    [CHAIN.PLASMA]: { start: '2025-12-05', },
    [CHAIN.INK]: { start: '2026-02-06', },
    [CHAIN.ROBINHOOD]: { start: '2026-11-10', },
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: '2026-10-09', },
  },
  dependencies: [Dependencies.DUNE],
  doublecounted: true, // solvers route CoW orders through other tracked aggregators, e.g. Jupiter on Solana
};

export default adapter;
