import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { base58Encode } from "../../helpers/solana";
import { instructions, IX } from "./dune";

// Anchor/Borsh event layouts: https://github.com/coffer-so/sdk/blob/main/src/parsers/events.ts
const EVENT = {
  swap: "516ce3becdd00ac4", swapV2: "b95be92f6be69593",
  join: "9a1add6cee40d9a1", joinV2: "32430f2490367820",
  exit: "e169d8277c74a9bd", exitV2: "e67f3f261c2e9d07",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  function swapFee(mint: string, total: bigint, treasury: bigint, creator = 0n) {
    if (treasury + creator > total) throw new Error("Coffer swap fee shares exceed the fee");
    dailyFees.add(mint, total, METRIC.SWAP_FEES);
    dailyRevenue.add(mint, treasury, METRIC.PROTOCOL_FEES);
    dailySupplySideRevenue.add(mint, total - treasury - creator, METRIC.LP_FEES);
    dailySupplySideRevenue.add(mint, creator, METRIC.CREATOR_FEES);
  }

  for await (const { d8, args, accounts, events, tx, timestamp } of instructions(options)) {
    const route = d8 === IX.routeJoin;
    // swap_route_join_v1 executes a swap for each nonzero allocation except the input slot, then one join.
    const n = route ? args.readUInt32LE(9) : 0;
    let expectedSwaps = d8 === IX.swap ? 1 : 0;
    for (let i = 0; i < n; i++) {
      if (i !== args[8] && args.readBigUInt64LE(13 + i * 8) > 0n) expectedSwaps++;
    }
    let expectedLiquidityEvents = d8 === IX.swap ? 0 : 1;
    // A liquidity instruction's 5 fixed accounts precede [user ATA, vault] per slot, then the mint list.
    const poolMint = (count: number, index: number) => accounts[5 + 2 * count + index];
    for (const data of events) {
      const discriminator = data.subarray(0, 8).toString("hex");
      const u64 = (offset: number) => data.readBigUInt64LE(offset);
      if (discriminator === EVENT.swap) {
        const input = base58Encode(data.subarray(72, 104));
        const output = base58Encode(data.subarray(104, 136));
        dailyVolume.add(input, u64(136));
        swapFee(input, u64(152), u64(160));
        if (data.length >= 184) {
          // Older releases placed the output-side surge fee on either side of Clock.unix_timestamp.
          const clock = BigInt(timestamp);
          if (u64(168) !== clock && u64(176) !== clock) throw new Error(`Unknown legacy Swap layout in ${tx}`);
          const surge = u64(168) === clock ? u64(176) : u64(168);
          swapFee(output, surge, surge);
        }
        expectedSwaps--;
      } else if (discriminator === EVENT.swapV2) {
        const input = route ? poolMint(n, data[72]) : accounts[1];
        const output = route ? poolMint(n, data[73]) : accounts[2];
        dailyVolume.add(input, u64(74));
        swapFee(input, u64(110), u64(118), u64(126));
        swapFee(output, u64(142), u64(150), u64(158));
        expectedSwaps--;
      } else if (discriminator === EVENT.joinV2 || discriminator === EVENT.exitV2) {
        const join = discriminator === EVENT.joinV2;
        // The three Borsh Vec<u64>s start after 'is_seed' on join or the requested and burned LP on exit.
        const first = join ? 73 : 88;
        const count = data.readUInt32LE(first);
        const vectorBytes = 4 + 8 * count;
        const second = first + vectorBytes;
        const third = second + vectorBytes;
        const tail = third + vectorBytes;
        const minted = join ? u64(tail) : 0n;
        const withheld = join ? u64(tail + 8) : 0n;
        for (let i = 0; i < count; i++) {
          const index = 4 + 8 * i;
          // Deposit fee is withheld LP. Value it pro rata in the assets actually credited to the vaults.
          let fee: number | bigint;
          if (join) {
            if (!withheld) continue;
            fee = Number(u64(second + index)) * (Number(withheld) / Number(minted + withheld));
          } else {
            fee = u64(third + index);
          }
          const mint = poolMint(count, i);
          dailyFees.add(mint, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
          dailySupplySideRevenue.add(mint, fee, METRIC.LP_FEES);
        }
        expectedLiquidityEvents--;
      } else if (discriminator === EVENT.join || discriminator === EVENT.exit) {
        expectedLiquidityEvents--; // legacy joins/exits have no pool fee
      }
    }
    if (expectedSwaps !== 0 || expectedLiquidityEvents !== 0) {
      throw new Error(`Incomplete Coffer events in transaction ${tx}`);
    }
  }
  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const feeSources = {
  [METRIC.SWAP_FEES]: "Base fees on swap input and surge fees on output, at the pool's effective rates.",
  [METRIC.DEPOSIT_WITHDRAW_FEES]: "v6.1 deposit fees valued in credited assets and withdrawal fees retained in the pool.",
};
const treasury = { [METRIC.PROTOCOL_FEES]: "The treasury's share of base and surge fees." };

export default {
  version: 1,
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  chains: [CHAIN.SOLANA],
  start: "2026-05-01",
  fetch,
  methodology: {
    Volume: "Gross input to each executed swap leg on either Coffer pool program, including routed swaps.",
    Fees: "Pool swap, surge, deposit and withdrawal fees from finalized on-chain events. Excludes LP-token transfers between wallets, issuer transfer fees, and subsequent fee claims.",
    UserFees: "Swap and liquidity fees paid by users of Coffer pools.",
    Revenue: treasury[METRIC.PROTOCOL_FEES],
    ProtocolRevenue: treasury[METRIC.PROTOCOL_FEES],
    SupplySideRevenue: "Pool fees earned by liquidity providers and pool creators.",
  },
  breakdownMethodology: {
    Fees: feeSources, UserFees: feeSources, Revenue: treasury, ProtocolRevenue: treasury,
    SupplySideRevenue: {
      [METRIC.LP_FEES]: "LP share of swap and surge fees plus deposit and withdrawal fees.",
      [METRIC.CREATOR_FEES]: "The pool creator's share of base and surge fees.",
    },
  },
} satisfies SimpleAdapter;
