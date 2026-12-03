import { FetchOptions } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";

// The original factory upgraded in place to v6.1. The standalone v6 factory has its own pools.
// https://api.coffer.so/api/defillama/info
const programs = ["8iQtGj9mcUfFUGaiCpPy89swC3s8YTC8FhVZWfgeZhwu", "6DhW1Ek5WLJSnFSpBBGYeVRbRiWtCXHbqyGJ6LcVZgH9"];

// Anchor instruction discriminators from the coffer_pool IDL. Seed deposits are always fee-exempt.
export const IX = {
  swap: "f8c69e91e17587c8",
  join: "b59d59438fb63448",
  exit: "5055d14818ceb16c",
  exitBypassHooks: "6182e9862d4f6f24",
  routeJoin: "c81d70ad5bfad0c2",
};

interface Invocation {
  program: string;
  args: Buffer;
  accounts: string[];
  events: Buffer[];
}

export async function* instructions(options: FetchOptions) {
  const relevant = Object.values(IX);
  const rows = await queryDuneSql(options, `
    WITH calls AS (
      SELECT tx_id, outer_instruction_index, inner_instruction_index, executing_account,
        data, account_arguments, varbinary_substring(data, 1, 8) IN (${relevant.map(d => `0x${d}`).join(", ")}) AS measured
      FROM solana.instruction_calls
      WHERE TIME_RANGE AND tx_success AND executing_account IN (${programs.map(p => `'${p}'`).join(", ")})
    ), by_tx AS (
      SELECT tx_id,
        json_format(CAST(array_agg(ARRAY[executing_account, IF(measured, to_hex(data), ''),
            IF(measured, array_join(account_arguments, ','), '')]
          ORDER BY outer_instruction_index, COALESCE(inner_instruction_index, -1)) AS JSON)) AS calls
      FROM calls
      GROUP BY tx_id
      HAVING count_if(measured) > 0
    )
    SELECT t.id AS tx, CAST(to_unixtime(t.block_time) AS BIGINT) AS timestamp, c.calls,
      json_format(CAST(filter(t.log_messages, l -> regexp_like(l, '^Program (data: |[A-Za-z0-9]+ (invoke|success|failed:))')) AS JSON)) AS logs
    FROM solana.transactions t JOIN by_tx c ON t.id = c.tx_id
    WHERE TIME_RANGE AND t.success
  `);

  for (const row of rows) {
    // All invocations of either factory are kept in execution order, even non-economic calls.
    // The runtime's invoke/return frames attribute each event to its exact instruction, including CPI.
    const calls: Invocation[] = JSON.parse(row.calls).map(([program, data, accounts]: string[]) => ({
      program, args: Buffer.from(data, "hex"), accounts: accounts.split(","), events: [],
    }));
    const stack: { program: string; firstCall: number; call?: Invocation }[] = [];
    let next = 0;
    for (const line of JSON.parse(row.logs) as string[]) {
      const invoke = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
      if (invoke) {
        const program = invoke[1];
        const frame = { program, firstCall: next, call: undefined as Invocation | undefined };
        if (Number(invoke[2]) !== stack.length + 1) throw new Error(`Incomplete Solana call stack in ${row.tx}`);
        if (programs.includes(program)) {
          frame.call = calls[next++];
          if (frame.call?.program !== program) throw new Error(`Coffer instruction/log mismatch in ${row.tx}`);
        }
        stack.push(frame);
      } else if (line.startsWith("Program data: ")) {
        stack[stack.length - 1]?.call?.events.push(Buffer.from(line.slice(14), "base64"));
      } else {
        const exit = /^Program (\w+) (success|failed:.*)$/.exec(line);
        if (!exit) continue;
        const frame = stack.pop();
        if (!frame || frame.program !== exit[1]) throw new Error(`Incomplete Solana call stack in ${row.tx}`);
        // A caught CPI failure also rolls back every successful nested Coffer call in that frame.
        if (exit[2] !== "success") {
          for (let i = frame.firstCall; i < next; i++) calls[i].args = Buffer.alloc(0);
        }
      }
    }
    // A truncated log is usable only if every measured call and its ancestors finished.
    const firstUnresolved = stack[0]?.firstCall ?? next;
    if (calls.slice(firstUnresolved).some(call => call.args.length))
      throw new Error(`Missing Coffer invocation or return logs in ${row.tx}`);
    for (const { args, accounts, events } of calls) {
      if (args.length) yield { d8: args.subarray(0, 8).toString("hex"), args, accounts, events, tx: row.tx, timestamp: Number(row.timestamp) };
    }
  }
}
