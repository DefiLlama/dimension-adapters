import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getStarknetBlockRange, getStarknetEvents } from "../helpers/starknet";

// Swap fees of the Ekubo pools STARKPad launches open. Ekubo already counts these swaps, so this listing is
// doublecounted and kept apart from the bonding-curve fees in fees/starkpad.ts.
// Ekubo Core on Starknet mainnet (https://docs.ekubo.org/integration-guides/reference/contract-addresses):
// https://voyager.online/contract/0x00000005dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b
const EKUBO_CORE = "0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b";
// StarkPadFeeLocker: the extension and only LP of every direct STARKPad launch pool, so its position earns the
// whole pool fee. The pool fee is fixed in the pool key; platform fee and creator tax are carved out of it on chain
// (fee_locker.cairo `_collect`): platform = fees * q128(platform_bps) / pool_fee, tax = fees * q128(tax_bps) / pool_fee.
// https://voyager.online/contract/0x007e64319cf296e0a4946d63e9060de28412cd174612d0a2e4c44aa4da27fda8
const FEE_LOCKER = "0x7e64319cf296e0a4946d63e9060de28412cd174612d0a2e4c44aa4da27fda8";
// Bonding-curve pad: the extension of the pools graduated curves migrate into (full-range Positions NFT kept by the pad).
const PAD = "0x47736b80d5bc29516bb11bca8a473127510b960606597b2e04d15083ebacc89";
const SWAPPED = "0x157717768aca88da4ac4279765f09f4d0151823d573537fbbeb950cdbd9a870"; // selector of Ekubo Core Swapped
// selector of the fee locker's PlatformFeeLowered { #[key] id: u64, from_bps: u16, to_bps: u16 } (keys: selector, id; data: from_bps, to_bps)
const PLATFORM_FEE_LOWERED = "0x1689ac6db74c5418db885be79dcfa36b1a2c12c1a451968c207566ef8fd2dc";

const Q128 = 1n << 128n;
const BPS = 10_000n;
const EKUBO_SHARE_BPS = 2000n; // Ekubo Positions keeps 20% of the fees it collects for NFT positions (curve-pad pools only)

const PLATFORM_SHARE = "Pool Platform Fee To Treasury";
const CREATOR_TAX = "Creator Tax To Creators";
const CREATOR_SIDE = "Pool Fees To Creators And Holders";
const EKUBO_SHARE = "Ekubo Fee Share";

const abi = (name: string, inputs: string[], outputs: string[]) => ({
  name, type: "function", customInput: "address",
  inputs: inputs.map((name) => ({ name, type: "felt" })),
  outputs: outputs.map((name) => ({ name, type: "felt" })),
});
const ABIS = {
  launchCount: abi("launch_count", [], ["count"]),
  position: abi("position", ["id"], ["token", "quote", "token0", "token1", "fee", "tickSpacing", "extension"]),
  terms: abi("terms", ["id"], ["poolFee", "platformFeeBps", "launchPlatformFeeBps", "taxBps", "burnBps", "holdersBps"]),
  getLaunch: abi("get_launch", ["token"], ["exists", "creator", "quote", "createdAt", "protocolFeeBps", "creatorFeeBps", "lpCreatorShareBps"]),
};

const hex = (value: string | bigint) => `0x${BigInt(value).toString(16)}`;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const q128Of = (bps: bigint) => bps * Q128 / BPS;

// platformBps is the rate at the window's last block; `lowered` lists the rate changes inside the window, oldest first
type FeeLockerPool = { token: string; quote: string; poolFee: bigint; platformBps: bigint; taxBps: bigint; lowered: { block: number; fromBps: bigint }[] };

/**
 * Every fee-locker launch as of `toBlock`, keyed by its launched token.
 * The pool fee and the creator tax never change after launch (the contract has no setter). The platform fee can
 * only be lowered by the owner (`lower_platform_fee`, which first collects what accrued at the old rate and then
 * emits PlatformFeeLowered), so terms are read at the window's last block and the in-window changes are kept:
 * each swap is then split at the rate that was in force in its own block, also when an old window is refilled.
 */
async function getFeeLockerPools(fromBlock: number, toBlock: number) {
  const { call, multiCall } = sdk.chains.starknet;
  const pools = new Map<string, FeeLockerPool>();
  const count = Number(await call({ target: FEE_LOCKER, abi: ABIS.launchCount, block: toBlock }));
  if (!count) return pools;
  const calls = Array.from({ length: count }, (_, i) => ({ params: [i + 1] })); // launch ids start at 1
  const positions: any[] = await multiCall({ target: FEE_LOCKER, abi: ABIS.position, calls, block: toBlock });
  const terms: any[] = await multiCall({ target: FEE_LOCKER, abi: ABIS.terms, calls, block: toBlock });
  const byId = new Map<number, FeeLockerPool>();
  positions.forEach((p, i) => {
    const pool: FeeLockerPool = {
      token: hex(p.token), quote: hex(p.quote), poolFee: BigInt(terms[i].poolFee),
      platformBps: BigInt(terms[i].platformFeeBps), taxBps: BigInt(terms[i].taxBps), lowered: [],
    };
    pools.set(pool.token, pool);
    byId.set(i + 1, pool);
  });
  const changes = await getStarknetEvents({ fromBlock, toBlock, keys: [[PLATFORM_FEE_LOWERED]], address: FEE_LOCKER });
  for (const { keys, data, block_number } of changes) {
    if (keys.length < 2 || data.length < 2) continue;
    byId.get(Number(BigInt(keys[1])))?.lowered.push({ block: block_number, fromBps: BigInt(data[0]) });
  }
  return pools;
}

/** Platform rate in force at `block`: the rate before the first later change in the window, else the window-end rate.
 *  A change in the swap's own block is taken as later than the swap (events of two contracts carry no shared index). */
const platformBpsAt = (pool: FeeLockerPool, block: number) => pool.lowered.find((c) => c.block >= block)?.fromBps ?? pool.platformBps;

/** Quote token and LP creator share of curve launches seen in the window's pad pools. */
async function getCurveLaunches(tokens: string[]) {
  const launches = new Map<string, { quote: string; lpCreatorShareBps: bigint }>();
  if (!tokens.length) return launches;
  const infos: any[] = await sdk.chains.starknet.multiCall({ target: PAD, abi: ABIS.getLaunch, calls: tokens.map((t) => ({ params: [t] })) });
  tokens.forEach((t, i) => {
    if (BigInt(infos[i].exists) !== 1n) return;
    launches.set(t, { quote: hex(infos[i].quote), lpCreatorShareBps: BigInt(infos[i].lpCreatorShareBps) });
  });
  return launches;
}

const fetch = async (options: FetchOptions) => {
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  if (toBlock < fromBlock) return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };

  // Ekubo does not key Swapped by pool: read Core's swaps and keep those whose pool extension is ours.
  // Swapped data (21 felts; i129 = mag, sign and u256 = low, high):
  //   0 locker | pool_key: 1 token0, 2 token1, 3 fee, 4 tick_spacing, 5 extension
  //   params: 6-7 amount, 8 is_token1, 9-10 sqrt_ratio_limit, 11 skip_ahead
  //   delta: 12 amount0.mag, 13 amount0.sign, 14 amount1.mag, 15 amount1.sign
  //   16-17 sqrt_ratio_after, 18-19 tick_after, 20 liquidity_after
  // Only the fields up to the delta are read, hence the d.length >= 16 guard.
  const swaps = (await getStarknetEvents({ fromBlock, toBlock, keys: [[SWAPPED]], address: EKUBO_CORE }))
    .filter(({ data: d }) => d.length >= 16 && [FEE_LOCKER, PAD].includes(hex(d[5])));
  if (!swaps.length) return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };

  const feeLockerPools = await getFeeLockerPools(fromBlock, toBlock);
  const padTokens = [...new Set(swaps.filter(({ data: d }) => hex(d[5]) === PAD).flatMap(({ data: d }) => [hex(d[1]), hex(d[2])]))];
  const curveLaunches = await getCurveLaunches(padTokens);

  for (const { data: d, block_number } of swaps) {
    const token0 = hex(d[1]);
    const token1 = hex(d[2]);
    const poolFee = BigInt(d[3]);
    const extension = hex(d[5]);
    const amount0 = BigInt(d[12]);
    const amount1 = BigInt(d[14]);
    const sign0 = BigInt(d[13]);
    if (!amount0 || !amount1 || sign0 === BigInt(d[15])) continue;
    // a positive delta (sign 0) is what the trader paid in; Ekubo charges the fee on that side
    const [tokenIn, amountIn, amountOut] = sign0 === 0n ? [token0, amount0, amount1] : [token1, amount1, amount0];
    const feeIn = ceilDiv(amountIn * poolFee, Q128);

    if (extension === FEE_LOCKER) {
      // the launched token is one side, the launch's quote the other; the fee locker refuses any other pool
      const pool = feeLockerPools.get(token0) ?? feeLockerPools.get(token1);
      if (!pool || pool.poolFee !== poolFee) throw new Error(`Unknown STARKPad fee-locker pool ${token0}/${token1}`);
      // sells pay the fee in the launched token: value it in the quote token at the swap's own price
      const fee = tokenIn === pool.quote ? feeIn : feeIn * amountOut / (amountIn - feeIn);
      const platform = fee * q128Of(platformBpsAt(pool, block_number)) / poolFee;
      const tax = fee * q128Of(pool.taxBps) / poolFee;
      const base = fee - platform - tax;
      dailyFees.add(pool.quote, fee, METRIC.SWAP_FEES);
      dailyRevenue.add(pool.quote, platform, PLATFORM_SHARE);
      if (tax > 0n) dailySupplySideRevenue.add(pool.quote, tax, CREATOR_TAX);
      dailySupplySideRevenue.add(pool.quote, base, CREATOR_SIDE);
    } else {
      const launch = curveLaunches.get(token0) ?? curveLaunches.get(token1);
      if (!launch) throw new Error(`Unknown STARKPad curve pool ${token0}/${token1}`);
      const fee = tokenIn === launch.quote ? feeIn : feeIn * amountOut / (amountIn - feeIn);
      // the pad's full-range position is the only one it allows; Positions keeps 20% at collection,
      // the pad splits the rest: lp_creator_share_bps to the creator (or holders), the remainder to STARKPad
      const ekubo = fee * EKUBO_SHARE_BPS / BPS;
      const collected = fee - ekubo;
      const creator = collected * launch.lpCreatorShareBps / BPS;
      dailyFees.add(launch.quote, fee, METRIC.SWAP_FEES);
      dailyRevenue.add(launch.quote, collected - creator, PLATFORM_SHARE);
      dailySupplySideRevenue.add(launch.quote, creator, CREATOR_SIDE);
      dailySupplySideRevenue.add(launch.quote, ekubo, EKUBO_SHARE);
    }
  }

  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-12-06", // first fee-locker launch: block 19,057,837 (2026-12-06 01:15 UTC)
  fetch,
  doublecounted: true,
  methodology: {
    Fees: "Swap fees paid by traders in the Ekubo pools STARKPad launches open (direct launches through the STARKPad fee locker, and graduated bonding curves). These fees are also reported by Ekubo. Excludes three pools from STARKPad's earlier v3/v4 lockers.",
    UserFees: "Swap fees paid by traders in STARKPad launch pools on Ekubo.",
    Revenue: "The STARKPad platform fee built into each launch pool's fee (1% on current launches), and STARKPad's share of graduated curve pools' LP fees.",
    ProtocolRevenue: "The STARKPad platform fee and LP fee share, sent to the STARKPad fee recipient.",
    SupplySideRevenue: "The rest of the pool fee: the creator's tax and base share (paid to the creator or deposited as rewards for the token's holders), and Ekubo's share of fees collected through Positions.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Ekubo pool fee on the input side of each swap, computed from the swap's input delta and the fee in the pool key; launched-token fees valued at the swap's own price.",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders in STARKPad launch pools.",
    },
    Revenue: {
      [PLATFORM_SHARE]: "Platform fee part of the pool fee (fee locker), or STARKPad's share of the graduated-pool LP fees (curve pad).",
    },
    ProtocolRevenue: {
      [PLATFORM_SHARE]: "Platform fee part of the pool fee (fee locker), or STARKPad's share of the graduated-pool LP fees (curve pad).",
    },
    SupplySideRevenue: {
      [CREATOR_TAX]: "Creator tax inside the pool fee, paid to the tax receiver or to the token's holders.",
      [CREATOR_SIDE]: "Base pool fee left after platform fee and tax, paid to the creator or deposited as holder rewards (token-side shares burned).",
      [EKUBO_SHARE]: "Ekubo Positions' 20% of fees collected from the curve pad's NFT positions.",
    },
  },
};

export default adapter;
