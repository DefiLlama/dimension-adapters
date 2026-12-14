import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getStarknetBlockRange, getStarknetEvents } from "../helpers/starknet";
import ADDRESSES from "../helpers/coreAssets.json";

// Two instances of the same non-upgradeable launcher contract: STRK/ETH/USDC/strkBTC/ZEC pairs, and QBYT pairs.
// Source: https://github.com/Qubytfun/qubyt-contracts (src/launcher.cairo)
const LAUNCHERS = [
  "0x7a8463abb62b8dbd2c9852ec82c9711122897eaf2b55800e22a63db03c81c06",
  "0x15ad1a0a686ec1d86706be04c615f4abfe31d8f926052b6909a911006977be3",
];
// Qubyt DEX launcher: same Launched tail (creation_fee, dev_buy_amount, dev_buy_tokens), its pools are under Qubyt DEX
const DEX_LAUNCHER = "0x254a3b61e824c8493275cf7d6520a9e6d0e87efb698cb484e33bef0ed3e3264";
const EKUBO_CORE = "0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b";
const STRK = ADDRESSES.starknet.STRK;

const LAUNCHED = "0x17b82d412a5152195545bf11821b5e90723e2341eb3c7af3d98c34dbb171cc5"; // selector of Launched
const SWAPPED = "0x157717768aca88da4ac4279765f09f4d0151823d573537fbbeb950cdbd9a870"; // selector of Ekubo Core Swapped

const Q128 = 1n << 128n;
const BPS = 10_000n;
const TICK_SPACING = 19802n; // math.cairo TICK_SPACING, the same for every Qubyt pool
const EKUBO_SHARE_BPS = 2000n; // Ekubo Positions keeps 20% of the swap fees it collects

const TREASURY_SHARE = "Swap Fees To Treasury";
const BUYBACK_SHARE = "Swap Fees To QBYT Buybacks";
const CREATION_FEES = "Token Creation Fees";
const CREATION_TREASURY = "Creation Fees To Treasury";
const CREATION_BUYBACK = "Creation Fees To QBYT Buybacks";
const CREATOR_SIDE = "Creator Side Share";
const LOCKED_LIQUIDITY = "Fees To Locked Liquidity";
const EKUBO_SHARE = "Ekubo Fee Share";

const abi = (name: string, inputs: string[], outputs: string[]) => ({
  name, type: "function", customInput: "address",
  inputs: inputs.map((name) => ({ name, type: "felt" })),
  outputs: outputs.map((name) => ({ name, type: "felt" })),
});
const ABIS = {
  launchCount: abi("launch_count", [], ["count"]),
  launchAt: abi("launch_at", ["index"], ["token"]),
  getLaunch: abi("get_launch", ["token"], [
    "token", "creator", "quote", "positionId", "tokenIsToken0", "lowerMag", "lowerSign", "upperMag", "upperSign",
    "feeBps", "protocolBps", "creatorBps", "holderBps", "burnBps", "createdAt", "launchIndex",
  ]),
  graduation: abi("graduation", ["token"], [
    "seenAt", "graduatedAt", "lpPositionId", "pendingTokenLow", "pendingTokenHigh", "pendingQuoteLow", "pendingQuoteHigh",
    "lpTokenLow", "lpTokenHigh", "lpQuoteLow", "lpQuoteHigh", "lpLiquidity",
  ]),
};

const hex = (value: string | bigint) => `0x${BigInt(value).toString(16)}`;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

type Launch = { quote: string; feeBps: bigint; protocolBps: bigint; graduatedAt: number };

/** Every token launched on Qubyt, keyed by address. Fee rate and split are frozen in the launcher at launch. */
async function getLaunches() {
  const { call, multiCall } = sdk.chains.starknet;
  const launches = new Map<string, Launch>();
  for (const launcher of LAUNCHERS) {
    const count = Number(await call({ target: launcher, abi: ABIS.launchCount }));
    if (!count) continue;
    const tokens = (await multiCall({
      target: launcher, abi: ABIS.launchAt, calls: Array.from({ length: count }, (_, i) => ({ params: [i] })),
    })).map((token: any) => hex(token));
    const calls = tokens.map((token: string) => ({ params: [token] }));
    const infos: any[] = await multiCall({ target: launcher, abi: ABIS.getLaunch, calls });
    const grads: any[] = await multiCall({ target: launcher, abi: ABIS.graduation, calls });
    tokens.forEach((token: string, i: number) => launches.set(token, {
      quote: hex(infos[i].quote),
      feeBps: BigInt(infos[i].feeBps),
      protocolBps: BigInt(infos[i].protocolBps),
      graduatedAt: Number(grads[i].graduatedAt),
    }));
  }
  return launches;
}

/** Swap fees of Qubyt-launched Ekubo pools. Exported separately because Ekubo already counts these swaps. */
export const fetchPoolFees = async (options: FetchOptions) => {
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  const launches = await getLaunches();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Ekubo does not key Swapped by pool, so read Core's swaps and keep the ones in Qubyt pools
  const swaps = await getStarknetEvents({ fromBlock, toBlock, keys: [[SWAPPED]], address: EKUBO_CORE });
  for (const { data: d } of swaps) {
    const token0 = hex(d[1]);
    const token1 = hex(d[2]);
    // In a QBYT pair both sides are Qubyt launches: the pool belongs to the one quoted in the other.
    const launch = [[token0, token1], [token1, token0]]
      .map(([token, quote]) => ({ info: launches.get(token), quote }))
      .find(({ info, quote }) => info?.quote === quote)?.info;
    if (!launch) continue;
    const poolFee = Q128 * launch.feeBps / BPS;
    // anyone can open another Ekubo pool for the same pair: only the launcher's pool key counts
    if (BigInt(d[3]) !== poolFee || BigInt(d[4]) !== TICK_SPACING || BigInt(d[5]) !== 0n) continue;

    const amount0 = BigInt(d[12]);
    const amount1 = BigInt(d[14]);
    const sign0 = BigInt(d[13]);
    if (!amount0 || !amount1 || sign0 === BigInt(d[15])) continue;
    // a positive delta (sign 0) is what the trader paid in; Ekubo charges the fee on that side
    const [tokenIn, amountIn, amountOut] = sign0 === 0n ? [token0, amount0, amount1] : [token1, amount1, amount0];
    const feeIn = ceilDiv(amountIn * poolFee, Q128);
    // sells pay the fee in the launched token: value it in the quote token at the swap's own price
    const fee = tokenIn === launch.quote ? feeIn : feeIn * amountOut / (amountIn - feeIn);

    const ekubo = fee * EKUBO_SHARE_BPS / BPS;
    const collected = fee - ekubo;
    const platformGross = collected * launch.protocolBps / BPS;
    const creatorGross = collected - platformGross;
    // after graduation half of every bucket is added to the pool's permanently locked liquidity
    const graduated = launch.graduatedAt > 0 && options.fromTimestamp >= launch.graduatedAt;
    const platform = graduated ? platformGross - platformGross / 2n : platformGross;
    const creator = graduated ? creatorGross - creatorGross / 2n : creatorGross;
    const locked = collected - platform - creator;
    // QubytFeeRouter.distribute: 50% treasury, 50% buyback and burn of QBYT
    const treasury = platform / 2n;
    const buyback = platform - treasury;

    const quote = launch.quote;
    dailyFees.add(quote, fee.toString(), METRIC.SWAP_FEES);
    dailyRevenue.add(quote, treasury.toString(), TREASURY_SHARE);
    dailyRevenue.add(quote, buyback.toString(), BUYBACK_SHARE);
    dailyProtocolRevenue.add(quote, treasury.toString(), TREASURY_SHARE);
    dailyHoldersRevenue.add(quote, buyback.toString(), BUYBACK_SHARE);
    dailySupplySideRevenue.add(quote, creator.toString(), CREATOR_SIDE);
    dailySupplySideRevenue.add(quote, ekubo.toString(), EKUBO_SHARE);
    if (locked > 0n) dailySupplySideRevenue.add(quote, locked.toString(), LOCKED_LIQUIDITY);
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

/** Launch fees, paid in STRK to QubytFeeRouter. */
const fetch = async (options: FetchOptions) => {
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  for (const launcher of [...LAUNCHERS, DEX_LAUNCHER]) {
    const events = await getStarknetEvents({ fromBlock, toBlock, keys: [[LAUNCHED]], address: launcher });
    for (const { data } of events) {
      // Launched ends with three u256: creation_fee, dev_buy_amount, dev_buy_tokens
      const fee = BigInt(data[data.length - 6]) + (BigInt(data[data.length - 5]) << 128n);
      const treasury = fee / 2n;
      const buyback = fee - treasury;
      dailyFees.add(STRK, fee.toString(), CREATION_FEES);
      dailyRevenue.add(STRK, treasury.toString(), CREATION_TREASURY);
      dailyRevenue.add(STRK, buyback.toString(), CREATION_BUYBACK);
      dailyProtocolRevenue.add(STRK, treasury.toString(), CREATION_TREASURY);
      dailyHoldersRevenue.add(STRK, buyback.toString(), CREATION_BUYBACK);
    }
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue: 0 };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-12-06",
  fetch,
  methodology: {
    Fees: "STRK fee paid to launch a token. Swap fees of the launched Ekubo pools are reported separately under Qubyt Pools.",
    UserFees: "STRK fee paid to launch a token.",
    Revenue: "All launch fees.",
    ProtocolRevenue: "Half of the launch fees, sent to the treasury.",
    HoldersRevenue: "Half of the launch fees, reserved for buying back and burning QBYT.",
    SupplySideRevenue: "None: launch fees are not shared with creators or liquidity providers.",
  },
  breakdownMethodology: {
    Fees: { [CREATION_FEES]: "Launch fee emitted in the launcher's Launched event." },
    UserFees: { [CREATION_FEES]: "Launch fee emitted in the launcher's Launched event." },
    Revenue: {
      [CREATION_TREASURY]: "50% of launch fees, sent to the treasury.",
      [CREATION_BUYBACK]: "50% of launch fees, reserved for buying back and burning QBYT.",
    },
    ProtocolRevenue: { [CREATION_TREASURY]: "50% of launch fees, sent to the treasury." },
    HoldersRevenue: { [CREATION_BUYBACK]: "50% of launch fees, reserved for buying back and burning QBYT." },
  },
};

export default adapter;
