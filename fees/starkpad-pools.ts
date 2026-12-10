import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getStarknetBlockRange, getStarknetEvents } from "../helpers/starknet";

// Ekubo Core (https://docs.ekubo.org/integration-guides/reference/contract-addresses)
const EKUBO_CORE = "0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b";
// StarkPadFeeLocker, extension and only LP of every direct launch pool:
// https://voyager.online/contract/0x007e64319cf296e0a4946d63e9060de28412cd174612d0a2e4c44aa4da27fda8
const FEE_LOCKER = "0x7e64319cf296e0a4946d63e9060de28412cd174612d0a2e4c44aa4da27fda8";
// bonding-curve pad, extension of the pools graduated curves migrate into
const PAD = "0x47736b80d5bc29516bb11bca8a473127510b960606597b2e04d15083ebacc89";
const SWAPPED = "0x157717768aca88da4ac4279765f09f4d0151823d573537fbbeb950cdbd9a870";
const PLATFORM_FEE_LOWERED = "0x1689ac6db74c5418db885be79dcfa36b1a2c12c1a451968c207566ef8fd2dc";

const Q128 = 1n << 128n;
const BPS = 10_000n;
const EKUBO_SHARE_BPS = 2000n; // Ekubo Positions keeps 20% of the fees it collects for NFT positions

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

type FeeLockerPool = { token: string; quote: string; poolFee: bigint; platformBps: bigint; taxBps: bigint; lowered: { block: number; fromBps: bigint }[] };

// Pool fee and creator tax are fixed at launch; the platform fee can only be lowered, so terms are read at the
// window end and each in-window PlatformFeeLowered is replayed per swap.
async function getFeeLockerPools(fromBlock: number, toBlock: number) {
  const { call, multiCall } = sdk.chains.starknet;
  const pools = new Map<string, FeeLockerPool>();
  const count = Number(await call({ target: FEE_LOCKER, abi: ABIS.launchCount, block: toBlock }));
  if (!count) return pools;
  const calls = Array.from({ length: count }, (_, i) => ({ params: [i + 1] }));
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
  for (const { keys, data, block_number } of changes)
    byId.get(Number(BigInt(keys[1])))?.lowered.push({ block: block_number, fromBps: BigInt(data[0]) });
  return pools;
}

const platformBpsAt = (pool: FeeLockerPool, block: number) => pool.lowered.find((c) => c.block >= block)?.fromBps ?? pool.platformBps;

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

  // Swapped data: 1 token0, 2 token1, 3 fee, 5 extension, 12-15 delta (amount0 mag, sign, amount1 mag, sign)
  const swaps = (await getStarknetEvents({ fromBlock, toBlock, keys: [[SWAPPED]], address: EKUBO_CORE }))
    .filter(({ data: d }) => d.length >= 16 && [FEE_LOCKER, PAD].includes(hex(d[5])));
  const feeLockerPools = swaps.length ? await getFeeLockerPools(fromBlock, toBlock) : new Map<string, FeeLockerPool>();
  const padTokens = [...new Set(swaps.filter(({ data: d }) => hex(d[5]) === PAD).flatMap(({ data: d }) => [hex(d[1]), hex(d[2])]))];
  const curveLaunches = await getCurveLaunches(padTokens);

  for (const { data: d, block_number } of swaps) {
    const token0 = hex(d[1]);
    const token1 = hex(d[2]);
    const poolFee = BigInt(d[3]);
    const amount0 = BigInt(d[12]);
    const amount1 = BigInt(d[14]);
    const sign0 = BigInt(d[13]);
    if (!amount0 || !amount1 || sign0 === BigInt(d[15])) continue;
    const [tokenIn, amountIn, amountOut] = sign0 === 0n ? [token0, amount0, amount1] : [token1, amount1, amount0];
    const feeIn = ceilDiv(amountIn * poolFee, Q128);

    if (hex(d[5]) === FEE_LOCKER) {
      const pool = feeLockerPools.get(token0) ?? feeLockerPools.get(token1);
      if (!pool || pool.poolFee !== poolFee) throw new Error(`Unknown STARKPad fee-locker pool ${token0}/${token1}`);
      // launched-token fees valued in the quote token at the swap's own price
      const fee = tokenIn === pool.quote ? feeIn : feeIn * amountOut / (amountIn - feeIn);
      const platform = fee * q128Of(platformBpsAt(pool, block_number)) / poolFee;
      const tax = fee * q128Of(pool.taxBps) / poolFee;
      dailyFees.add(pool.quote, fee, METRIC.SWAP_FEES);
      dailyRevenue.add(pool.quote, platform, PLATFORM_SHARE);
      if (tax > 0n) dailySupplySideRevenue.add(pool.quote, tax, CREATOR_TAX);
      dailySupplySideRevenue.add(pool.quote, fee - platform - tax, CREATOR_SIDE);
    } else {
      const launch = curveLaunches.get(token0) ?? curveLaunches.get(token1);
      if (!launch) throw new Error(`Unknown STARKPad curve pool ${token0}/${token1}`);
      const fee = tokenIn === launch.quote ? feeIn : feeIn * amountOut / (amountIn - feeIn);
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
  start: "2026-12-06", // first fee-locker launch, block 19,057,837
  fetch,
  doublecounted: true,
  methodology: {
    Fees: "Swap fees paid by traders in the Ekubo pools STARKPad launches open (direct launches through the STARKPad fee locker, and graduated bonding curves). These fees are also reported by Ekubo. Excludes three pools from STARKPad's earlier v3/v4 lockers.",
    UserFees: "Swap fees paid by traders in STARKPad launch pools on Ekubo.",
    Revenue: "The STARKPad platform fee built into each launch pool's fee (1% on current launches), and STARKPad's share of graduated curve pools' LP fees. Referral rewards (20% of the platform fee on trades by referred traders), which STARKPad pays later in batches from its fee wallet, are not deducted.",
    ProtocolRevenue: "The STARKPad platform fee and LP fee share, sent to the STARKPad fee recipient, before referral rewards paid later from that wallet.",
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
      [PLATFORM_SHARE]: "Platform fee part of the pool fee (fee locker), or STARKPad's share of the graduated-pool LP fees (curve pad), before referral rewards paid later from the fee wallet.",
    },
    ProtocolRevenue: {
      [PLATFORM_SHARE]: "Platform fee part of the pool fee (fee locker), or STARKPad's share of the graduated-pool LP fees (curve pad), sent to the STARKPad fee recipient before referral rewards.",
    },
    SupplySideRevenue: {
      [CREATOR_TAX]: "Creator tax inside the pool fee, paid to the tax receiver or to the token's holders.",
      [CREATOR_SIDE]: "Base pool fee left after platform fee and tax, paid to the creator or deposited as holder rewards (token-side shares burned).",
      [EKUBO_SHARE]: "Ekubo Positions' 20% of fees collected from the curve pad's NFT positions.",
    },
  },
};

export default adapter;
