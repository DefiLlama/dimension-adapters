import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { METRIC } from "../../helpers/metrics";
import { addOneToken } from "../../helpers/prices";
import { base58Encode } from "../../helpers/solana";

// Pool programs: the original one (upgraded in place to v6.1) and the standalone v6 one. https://api.coffer.so/api/defillama/info
const PROGRAMS = ["8iQtGj9mcUfFUGaiCpPy89swC3s8YTC8FhVZWfgeZhwu", "6DhW1Ek5WLJSnFSpBBGYeVRbRiWtCXHbqyGJ6LcVZgH9"];

// Anchor discriminators from the coffer_pool IDL; event layouts: https://github.com/coffer-so/sdk/blob/main/src/parsers/events.ts
const IX = {
  swap: "f8c69e91e17587c8",
  join: "b59d59438fb63448",
  exit: "5055d14818ceb16c",
  exitBypassHooks: "6182e9862d4f6f24",
  routeJoin: "c81d70ad5bfad0c2",
};
const EVENT = {
  swap: "516ce3becdd00ac4", swapV2: "b95be92f6be69593",
  join: "9a1add6cee40d9a1", joinV2: "32430f2490367820",
  exit: "e169d8277c74a9bd", exitV2: "e67f3f261c2e9d07",
};
const SWAP_EVENTS = [EVENT.swap, EVENT.swapV2];
const LIQUIDITY_EVENTS = [EVENT.join, EVENT.joinV2, EVENT.exit, EVENT.exitV2];

const LABELS = {
  SwapFeesToTreasury: "Swap Fees To Treasury",
  SwapFeesToLPs: "Swap Fees To LPs",
  SwapFeesToPoolCreators: "Swap Fees To Pool Creators",
  DepositWithdrawFeesToLPs: "Deposit/Withdraw Fees To LPs",
};

interface CofferInstruction {
  tx: string;
  timestamp: number;
  program: string;
  data: Buffer;
  accounts: string[];
  events: Buffer[];
  finished: boolean;
}

// Attributes each "Program data" event to the Coffer invocation on top of the log's invoke stack, CPIs included.
async function getCofferInstructions(options: FetchOptions): Promise<CofferInstruction[]> {
  const rows = await queryDuneSql(options, `
    WITH calls AS (
      SELECT tx_id, outer_instruction_index, inner_instruction_index, executing_account, data, account_arguments,
        varbinary_substring(data, 1, 8) IN (${Object.values(IX).map(d => `0x${d}`).join(", ")}) AS measured
      FROM solana.instruction_calls
      WHERE TIME_RANGE AND tx_success AND executing_account IN (${PROGRAMS.map(p => `'${p}'`).join(", ")})
    ), by_tx AS (
      SELECT tx_id,
        json_format(CAST(array_agg(ARRAY[executing_account, IF(measured, to_hex(data), ''), IF(measured, array_join(account_arguments, ','), '')]
          ORDER BY outer_instruction_index, COALESCE(inner_instruction_index, -1)) AS JSON)) AS calls
      FROM calls
      GROUP BY tx_id
      HAVING count_if(measured) > 0
    )
    SELECT t.id AS tx, CAST(to_unixtime(t.block_time) AS BIGINT) AS timestamp, c.calls,
      json_format(CAST(filter(t.log_messages, l -> regexp_like(l, '^Program (data: |[A-Za-z0-9]+ (invoke|success))')) AS JSON)) AS logs
    FROM solana.transactions t JOIN by_tx c ON t.id = c.tx_id
    WHERE TIME_RANGE AND t.success
  `);

  const instructions: CofferInstruction[] = [];
  for (const row of rows) {
    const calls: CofferInstruction[] = JSON.parse(row.calls).map(([program, data, accounts]: string[]) => ({
      tx: row.tx, timestamp: Number(row.timestamp), program, data: Buffer.from(data, "hex"), accounts: accounts.split(","), events: [], finished: false,
    }));
    const stack: (CofferInstruction | undefined)[] = [];
    let next = 0;
    for (const line of JSON.parse(row.logs) as string[]) {
      const invoke = /^Program (\w+) invoke/.exec(line);
      if (invoke) {
        const isCoffer = PROGRAMS.includes(invoke[1]);
        const call = isCoffer ? calls[next++] : undefined;
        if (isCoffer && call?.program !== invoke[1]) throw new Error(`Coffer instruction/log mismatch in ${row.tx}`);
        stack.push(call);
      } else if (line.startsWith("Program data: ")) {
        stack[stack.length - 1]?.events.push(Buffer.from(line.slice(14), "base64"));
      } else {
        const call = stack.pop();
        if (call) call.finished = true;
      }
    }
    instructions.push(...calls.filter(call => call.data.length));
  }
  return instructions;
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const addVolume = (tokenIn: string, amountIn: bigint, tokenOut: string, amountOut: bigint) =>
    addOneToken({ balances: dailyVolume, token0: tokenIn, amount0: amountIn, token1: tokenOut, amount1: amountOut });
  const addSwapFees = (mint: string, total: bigint, treasury: bigint, creator = 0n) => {
    dailyFees.add(mint, total, METRIC.SWAP_FEES);
    dailyRevenue.add(mint, treasury, LABELS.SwapFeesToTreasury);
    dailySupplySideRevenue.add(mint, creator, LABELS.SwapFeesToPoolCreators);
    dailySupplySideRevenue.add(mint, total - treasury - creator, LABELS.SwapFeesToLPs);
  };
  const addLiquidityFee = (mint: string, fee: bigint) => {
    dailyFees.add(mint, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
    dailySupplySideRevenue.add(mint, fee, LABELS.DepositWithdrawFeesToLPs);
  };

  for (const { tx, timestamp, data, accounts, events, finished } of await getCofferInstructions(options)) {
    const instruction = data.subarray(0, 8).toString("hex");
    const expectedEvents = instruction === IX.swap ? SWAP_EVENTS : LIQUIDITY_EVENTS;
    if (!finished || !events.some(event => expectedEvents.includes(event.subarray(0, 8).toString("hex"))))
      throw new Error(`Missing or unknown Coffer events in ${tx}`);

    // Liquidity instructions list 5 fixed accounts, a [user token account, vault] pair per pool token, then the pool mints.
    const poolMint = (tokenCount: number, index: number) => accounts[5 + 2 * tokenCount + index];
    // Route-join args: token_in_index (u8), then allocations Vec<u64> with one entry per pool token.
    const routeTokenCount = instruction === IX.routeJoin ? data.readUInt32LE(9) : 0;

    for (const event of events) {
      const kind = event.subarray(0, 8).toString("hex");
      const u64 = (offset: number) => event.readBigUInt64LE(offset);
      const vecU64 = (start: number, index: number) => u64(start + 4 + 8 * index);

      if (kind === EVENT.swap) {
        const tokenIn = base58Encode(event.subarray(72, 104));
        const tokenOut = base58Encode(event.subarray(104, 136));
        addVolume(tokenIn, u64(136), tokenOut, u64(144));
        addSwapFees(tokenIn, u64(152), u64(160));
        if (event.length >= 184) {
          // Legacy releases with an output-side surge fee put it on either side of the event timestamp; surge went to the treasury.
          const clock = BigInt(timestamp);
          if (u64(168) !== clock && u64(176) !== clock) throw new Error(`Unknown legacy Swap layout in ${tx}`);
          const surge = u64(168) === clock ? u64(176) : u64(168);
          addSwapFees(tokenOut, surge, surge);
        }
      } else if (kind === EVENT.swapV2) {
        const tokenIn = routeTokenCount ? poolMint(routeTokenCount, event[72]) : accounts[1];
        const tokenOut = routeTokenCount ? poolMint(routeTokenCount, event[73]) : accounts[2];
        addVolume(tokenIn, u64(74), tokenOut, u64(134));
        addSwapFees(tokenIn, u64(110), u64(118), u64(126));
        addSwapFees(tokenOut, u64(142), u64(150), u64(158));
      } else if (kind === EVENT.joinV2) {
        // After pool, user and is_seed: token_amounts, credited_amounts, surge_buy_in (Vec<u64>), then lp_amount and deposit_fee_lp.
        const tokenCount = event.readUInt32LE(73);
        const vecSize = 4 + 8 * tokenCount;
        const lpMinted = u64(73 + 3 * vecSize);
        const depositFeeLp = u64(73 + 3 * vecSize + 8);
        if (!depositFeeLp) continue;
        // The deposit fee is LP withheld from the depositor, valued pro rata in the amounts credited to the vaults.
        for (let i = 0; i < tokenCount; i++)
          addLiquidityFee(poolMint(tokenCount, i), vecU64(73 + vecSize, i) * depositFeeLp / (lpMinted + depositFeeLp));
      } else if (kind === EVENT.exitV2) {
        // After pool, user, requested_lp and lp_amount: token_amounts, surge_amounts, withdraw_fee_amounts (Vec<u64>).
        const tokenCount = event.readUInt32LE(88);
        const withdrawFees = 88 + 2 * (4 + 8 * tokenCount);
        for (let i = 0; i < tokenCount; i++)
          addLiquidityFee(poolMint(tokenCount, i), vecU64(withdrawFees, i));
      }
    }
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const feesBreakdown = {
  [METRIC.SWAP_FEES]: "Base fees on swap input and surge fees on swap output, paid by traders.",
  [METRIC.DEPOSIT_WITHDRAW_FEES]: "Fees charged on v6.1 deposits (valued in the deposited assets) and withdrawals.",
};
const revenueBreakdown = {
  [LABELS.SwapFeesToTreasury]: "The Coffer treasury's share of base and surge swap fees.",
};

const adapter: SimpleAdapter = {
  version: 1,
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  chains: [CHAIN.SOLANA],
  fetch,
  start: "2026-05-01",
  methodology: {
    Volume: "Input amount of every swap on Coffer pools, including the swaps inside routed single-token deposits.",
    Fees: "Swap and surge fees paid by traders plus deposit and withdrawal fees paid by liquidity providers. Excludes LP-token transfer fees and token issuer transfer fees.",
    UserFees: "Swap and surge fees paid by traders plus deposit and withdrawal fees paid by liquidity providers.",
    Revenue: "The Coffer treasury's share of swap and surge fees.",
    ProtocolRevenue: "The Coffer treasury's share of swap and surge fees.",
    SupplySideRevenue: "Swap and surge fees kept by liquidity providers and pool creators, plus all deposit and withdrawal fees, which stay in the pools for liquidity providers.",
  },
  breakdownMethodology: {
    Fees: feesBreakdown,
    UserFees: feesBreakdown,
    Revenue: revenueBreakdown,
    ProtocolRevenue: revenueBreakdown,
    SupplySideRevenue: {
      [LABELS.SwapFeesToLPs]: "Liquidity providers' share of base and surge swap fees.",
      [LABELS.SwapFeesToPoolCreators]: "The pool creator's share of base and surge swap fees.",
      [LABELS.DepositWithdrawFeesToLPs]: "Deposit and withdrawal fees, which stay in the pool for liquidity providers.",
    },
  },
};

export default adapter;
