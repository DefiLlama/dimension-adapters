import { queryIndexerSql } from "@defillama/sdk";

export type Row = Record<string, any>;

export async function queryClickhouse<T extends Row>(
  sql: string,
  params?: Record<string, unknown>,
  settings?: Record<string, string | number>,
  opts?: { chain?: string },
): Promise<T[]> {
  return queryIndexerSql<T>(sql, params, settings, { chain: opts?.chain });
}
