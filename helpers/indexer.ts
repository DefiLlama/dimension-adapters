import { queryIndexerSql } from "@defillama/sdk";
import type { FetchOptions } from "../adapters/types";

export type Row = Record<string, any>;

export async function queryClickhouse<T extends Row>(
  sql: string,
  params?: Record<string, unknown>,
  settings?: Record<string, string | number>,
  opts?: { chain?: string },
): Promise<T[]> {
  return queryIndexerSql<T>(sql, params, settings, { chain: opts?.chain });
}

// Gas fee of one row of evm_indexer.transactions, in wei. The two price columns differ only on transactions whose receipt
// says the gas was free, where one of them is 0: X Layer gasless transactions (effective_gas_price is 0, e.g.
// 0xed8ed9cacc5f66b058d1b14aebdab66fffc4f9e407c27aa8358621329228ded9) and Sonic system transactions (gas_price is 0, e.g.
// 0x1c1c9bc48fdf96cc00896d067e23d7f7fdcec6c59c250181d457db2b22f35618).
export const TX_FEE_WEI = 'toDecimal256(gas_used, 0) * toDecimal256(least(gas_price, effective_gas_price), 0)';

const HALT_LOOKUP = 2 * 86400; // longest chain halt the block continuity check can look across, in seconds

// SQL time filter of the window, for any evm_indexer table
export const indexerWindow = ({ startTimestamp, endTimestamp }: FetchOptions) => `timestamp >= toDateTime(${startTimestamp}) AND timestamp < toDateTime(${endTimestamp})`;

// evm_indexer.logs filter for one event of one contract, on the short_ columns its indexes cover
export const indexerLogFilter = (address: string, topic0: string) =>
  `short_address = '${address.toLowerCase().slice(0, 10)}' AND short_topic0 = '${topic0.slice(0, 10)}' AND address = '${address.toLowerCase()}' AND topic0 = '${topic0}'`;

/**
 * Throws unless every block of the window is indexed with all of its transactions (or logs), so indexing lag or a gap is
 * never reported as low activity. Gas is not compared: a few block headers differ slightly from the sum of their receipts.
 * Returns the block base fees of the window (base fee x gas used), in wei.
 */
export async function assertIndexed(options: FetchOptions, table: 'transactions' | 'logs', chainId = Number(options.api.chainId)): Promise<{ base_fees_wei: string }> {
  const { startTimestamp, endTimestamp } = options;
  const inWindow = indexerWindow(options);
  const [row] = await queryClickhouse<Row>(`
    SELECT * FROM
      (SELECT count() AS indexed_rows FROM evm_indexer.${table} WHERE chain = ${chainId} AND ${inWindow}) AS t
      CROSS JOIN (
        SELECT
          sumIf(${table === 'logs' ? 'logs_count' : 'tx_count'}, ${inWindow}) AS header_rows,
          uniqExactIf(height, ${inWindow}) AS indexed_blocks,
          maxIf(height, timestamp < toDateTime(${startTimestamp})) AS prev_block,
          minIf(height, timestamp >= toDateTime(${endTimestamp})) AS next_block,
          toString(sumIf(toDecimal256(ifNull(baseFeePerGas, 0), 0) * gasUsed, ${inWindow})) AS base_fees_wei
        FROM evm_indexer.blocks
        WHERE chain = ${chainId}
          AND timestamp >= toDateTime(${startTimestamp - HALT_LOOKUP})
          AND timestamp < toDateTime(${endTimestamp + HALT_LOOKUP})
      ) AS b
  `);
  const label = `chain ${chainId}, ${new Date(startTimestamp * 1e3).toISOString()} to ${new Date(endTimestamp * 1e3).toISOString()}`;
  if (!row || !Number(row.next_block)) throw new Error(`indexer has no block after the window yet (${label})`);
  const expectedBlocks = Number(row.next_block) - Number(row.prev_block) - 1;
  if (Number(row.indexed_blocks) !== expectedBlocks || Number(row.indexed_rows) !== Number(row.header_rows))
    throw new Error(`indexer incomplete (${label}): ${row.indexed_blocks}/${expectedBlocks} blocks, ${row.indexed_rows}/${row.header_rows} ${table}`);
  return { base_fees_wei: row.base_fees_wei };
}

/**
 * One row of aggregates over the transactions of the window, once `assertIndexed` passes. `select` is the SQL select list
 * over evm_indexer.transactions, `where` narrows the rows. Return sums of wei as strings: toString(sum(...)).
 */
export async function queryChainTransactions(options: FetchOptions, select: string, { chainId = Number(options.api.chainId), where = '1' }: { chainId?: number; where?: string } = {}): Promise<Row> {
  const { base_fees_wei } = await assertIndexed(options, 'transactions', chainId);
  const [row] = await queryClickhouse<Row>(`SELECT ${select} FROM evm_indexer.transactions WHERE chain = ${chainId} AND ${indexerWindow(options)} AND (${where})`);
  return { ...row, base_fees_wei };
}
