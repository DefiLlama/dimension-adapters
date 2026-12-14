import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getStarknetBlockRange, getStarknetEvents } from "../helpers/starknet";
import ADDRESSES from "../helpers/coreAssets.json";

// Qubyt DEX, Qubyt's own exchange on Starknet. Source: https://github.com/Qubytfun/qubyt-contracts/tree/main/dex
// 1. Coin launch pools (QubytLaunchPool): one x*y=k pool per coin, created by QubytDexLauncher, quote side STRK.
// 2. Factory pairs (QubytPair, Uniswap V2 style) created through QubytFactory.
const LAUNCHER = "0x254a3b61e824c8493275cf7d6520a9e6d0e87efb698cb484e33bef0ed3e3264";
const FACTORY = "0x67f3070544f1370c169f8b6979e1d08be12870129a460c3a13c4efc5e1439f6";

const SWAP = "0xe316f0d9d2a3affa97de1d99bb2aac0538e2666d0d8545545ead241ef0ccab"; // selector of Swap (pools and pairs)

const PIPS = 1_000_000n; // pool and pair fees are in millionths
const BPS = 10_000n;
const GRAD_LP_BPS = 2000n; // after graduation 20% of a launch pool's fees go into its own liquidity for good

// QubytFeeRouter.distribute: 50% treasury, 50% buyback and burn of QBYT
const TREASURY_SHARE = "Swap Fees To Treasury";
const BUYBACK_SHARE = "Swap Fees To QBYT Buybacks";
const CREATOR_SIDE = "Creator Side Share";
const LOCKED_LIQUIDITY = "Fees To Locked Liquidity";
const LP_SHARE = "Swap Fees To LPs";

const abi = (name: string, inputs: string[], outputs: string[]) => ({
  name, type: "function", customInput: "address",
  inputs: inputs.map((name) => ({ name, type: "felt" })),
  outputs: outputs.map((name) => ({ name, type: "felt" })),
});
const ABIS = {
  launchCount: abi("launch_count", [], ["count"]),
  launchAt: abi("launch_at", ["index"], ["token"]),
  getLaunch: abi("get_launch", ["token"], [
    "token", "creator", "quote", "pool", "fee", "protocolBps", "creatorBps", "holderBps", "burnBps",
    "virtualQuoteLow", "virtualQuoteHigh", "gradMcapLow", "gradMcapHigh", "createdAt", "launchIndex",
  ]),
  graduation: abi("graduation", ["token"], ["seenAt", "graduatedAt", "liquidityAddedLow", "liquidityAddedHigh"]),
  pairsLength: abi("all_pairs_length", [], ["count"]),
  pairAt: abi("all_pairs", ["index"], ["pair"]),
  token0: abi("token0", [], ["token"]),
  token1: abi("token1", [], ["token"]),
  fee: abi("fee", [], ["fee"]),
  feeTo: abi("fee_to", [], ["feeTo"]),
};

const hex = (value: string | bigint) => `0x${BigInt(value).toString(16)}`;
const u256 = (d: string[], i: number) => BigInt(d[i]) + (BigInt(d[i + 1]) << 128n);

// a pair's volume is counted on its side with one of these
const { STRK, USDC_CIRCLE, ETH, USDT } = ADDRESSES.starknet;
const PRICED = new Set([STRK, USDC_CIRCLE, ETH, USDT].map(hex));

export type QubytDexTrade = {
  kind: "launch" | "pair";
  quote: string; // token the volume and fees are counted in
  volume: bigint; // gross of fees
  fee: bigint;
  protocolBps: bigint; // launch pools: Qubyt's share of the fee
  graduated: boolean; // launch pools: graduated by the end of this period
  protocolOn: boolean; // pairs: the factory's fee_to is set, so 1/6 of the fee is minted to it
};

async function getLaunchPools(options: FetchOptions) {
  const { call, multiCall } = sdk.chains.starknet;
  const count = Number(await call({ target: LAUNCHER, abi: ABIS.launchCount }));
  if (!count) return [];
  const tokens = (await multiCall({
    target: LAUNCHER, abi: ABIS.launchAt, calls: Array.from({ length: count }, (_, i) => ({ params: [i] })),
  })).map((token: any) => hex(token));
  const calls = tokens.map((token: string) => ({ params: [token] }));
  const infos: any[] = await multiCall({ target: LAUNCHER, abi: ABIS.getLaunch, calls });
  const grads: any[] = await multiCall({ target: LAUNCHER, abi: ABIS.graduation, calls });
  return infos.map((info, i) => ({
    pool: hex(info.pool),
    quote: hex(info.quote),
    protocolBps: BigInt(info.protocolBps),
    // fees are split when they are collected, which is after they accrue, and graduation is checked at that
    // moment: so the status at the end of the period is the closest one to what the contract will apply
    graduated: Number(grads[i].graduatedAt) > 0 && options.toTimestamp >= Number(grads[i].graduatedAt),
  }));
}

async function getPairs() {
  const { call, multiCall } = sdk.chains.starknet;
  const count = Number(await call({ target: FACTORY, abi: ABIS.pairsLength }));
  if (!count) return [];
  const pairs = (await multiCall({
    target: FACTORY, abi: ABIS.pairAt, calls: Array.from({ length: count }, (_, i) => ({ params: [i] })),
  })).map((pair: any) => hex(pair));
  const pairCalls = (abi: any) => multiCall({ abi, calls: pairs.map((target: string) => ({ target })) });
  const [token0s, token1s] = await Promise.all([pairCalls(ABIS.token0), pairCalls(ABIS.token1)]);
  return pairs.map((pair: string, i: number) => ({ pair, token0: hex(token0s[i]), token1: hex(token1s[i]) }));
}

/** Every swap on Qubyt DEX in the period, valued in its quote side. */
export async function getQubytDexTrades(options: FetchOptions): Promise<QubytDexTrade[]> {
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  const trades: QubytDexTrade[] = [];

  for (const { pool, quote, protocolBps, graduated } of await getLaunchPools(options)) {
    const events = await getStarknetEvents({ fromBlock, toBlock, keys: [[SWAP]], address: pool });
    for (const { data: d } of events) {
      // Swap { #[key] sender, #[key] to, is_buy, quote_in, token_in, quote_out, token_out, fee } (amounts u256)
      if (d.length !== 11) continue;
      const isBuy = BigInt(d[0]) === 1n;
      const fee = u256(d, 9);
      // the fee is taken in the quote: part of quote_in on a buy, withheld from quote_out on a sell
      const volume = isBuy ? u256(d, 1) : u256(d, 5) + fee;
      trades.push({ kind: "launch", quote, volume, fee, protocolBps, graduated, protocolOn: false });
    }
  }

  const { call } = sdk.chains.starknet;
  let protocolOn: boolean | undefined;
  for (const { pair, token0, token1 } of await getPairs()) {
    const swaps = await getStarknetEvents({ fromBlock, toBlock, keys: [[SWAP]], address: pair });
    if (!swaps.length) continue;
    // the factory owner can change a pair's fee and turn the protocol fee off (fee_to = 0): read both at the window end
    protocolOn ??= BigInt(await call({ target: FACTORY, abi: ABIS.feeTo, block: toBlock })) !== 0n;
    const feePips = BigInt(await call({ target: pair, abi: ABIS.fee, block: toBlock }));
    const quoteIs0 = PRICED.has(token0) || !PRICED.has(token1);
    for (const { data: d } of swaps) {
      // Swap { #[key] sender, amount0_in, amount1_in, amount0_out, amount1_out, #[key] to } (amounts u256)
      if (d.length !== 8) continue;
      const [in0, in1, out0, out1] = [u256(d, 0), u256(d, 2), u256(d, 4), u256(d, 6)];
      const quoteIn = quoteIs0 ? in0 : in1;
      const quoteOut = quoteIs0 ? out0 : out1;
      // the fee is charged on the input; when the quote went out, value the input at the swap's own price
      const volume = quoteIn > 0n ? quoteIn : quoteOut * PIPS / (PIPS - feePips);
      trades.push({
        kind: "pair", quote: quoteIs0 ? token0 : token1, volume, fee: volume * feePips / PIPS, protocolBps: 0n, graduated: false,
        protocolOn,
      });
    }
  }
  return trades;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const { kind, quote, fee, protocolBps, graduated, protocolOn } of await getQubytDexTrades(options)) {
    if (!fee) continue;
    dailyFees.add(quote, fee.toString(), METRIC.SWAP_FEES);
    if (kind === "pair") {
      // 1/6 of the growth in sqrt(k) is minted to the factory's fee_to (the treasury) as LP tokens, while fee_to is set
      const protocol = protocolOn ? fee / 6n : 0n;
      dailyRevenue.add(quote, protocol.toString(), TREASURY_SHARE);
      dailyProtocolRevenue.add(quote, protocol.toString(), TREASURY_SHARE);
      dailySupplySideRevenue.add(quote, (fee - protocol).toString(), LP_SHARE);
      continue;
    }
    // QubytDexLauncher.collect_fees: Qubyt's share, then 20% to locked liquidity once graduated, the rest to the creator side
    const platform = fee * protocolBps / BPS;
    const locked = graduated ? fee * GRAD_LP_BPS / BPS : 0n;
    const creator = fee - platform - locked;
    const treasury = platform / 2n;
    const buyback = platform - treasury;
    dailyRevenue.add(quote, treasury.toString(), TREASURY_SHARE);
    dailyRevenue.add(quote, buyback.toString(), BUYBACK_SHARE);
    dailyProtocolRevenue.add(quote, treasury.toString(), TREASURY_SHARE);
    dailyHoldersRevenue.add(quote, buyback.toString(), BUYBACK_SHARE);
    dailySupplySideRevenue.add(quote, creator.toString(), CREATOR_SIDE);
    if (locked > 0n) dailySupplySideRevenue.add(quote, locked.toString(), LOCKED_LIQUIDITY);
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-12-11",
  fetch,
  methodology: {
    Fees: "Swap fees paid on Qubyt DEX: coin launch pools (1-5%, chosen by the creator, taken in STRK) and factory pairs (0.01-1% per pair).",
    UserFees: "Swap fees paid by traders.",
    Revenue: "Qubyt's share: 40% of launch pool fees (half to the treasury, half to QBYT buybacks) and 1/6 of factory pair fees (to the treasury, as LP tokens).",
    ProtocolRevenue: "Treasury part of Qubyt's share.",
    HoldersRevenue: "Half of Qubyt's share of launch pool fees, reserved for buying back and burning QBYT.",
    SupplySideRevenue: "Launch pools: the creator side (creator, coin holders, coin buyback and burn) and, after graduation, 20% added to the pool's locked liquidity. Factory pairs: 5/6 of fees to liquidity providers.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.SWAP_FEES]: "Fee emitted in each launch pool Swap event; pair fee rate applied to each pair swap's input." },
    UserFees: { [METRIC.SWAP_FEES]: "Fee emitted in each launch pool Swap event; pair fee rate applied to each pair swap's input." },
    Revenue: {
      [TREASURY_SHARE]: "Half of Qubyt's 40% of launch pool fees, plus 1/6 of factory pair fees, to the treasury.",
      [BUYBACK_SHARE]: "Half of Qubyt's 40% of launch pool fees, reserved for buying back and burning QBYT.",
    },
    ProtocolRevenue: { [TREASURY_SHARE]: "Half of Qubyt's 40% of launch pool fees, plus 1/6 of factory pair fees, to the treasury." },
    HoldersRevenue: { [BUYBACK_SHARE]: "Half of Qubyt's 40% of launch pool fees, reserved for buying back and burning QBYT." },
    SupplySideRevenue: {
      [CREATOR_SIDE]: "Rest of a launch pool's fees, split at launch between the creator, coin holders and coin buyback and burn.",
      [LOCKED_LIQUIDITY]: "After a coin graduates, 20% of its pool fees, added to the pool's liquidity for good.",
      [LP_SHARE]: "5/6 of factory pair fees, kept in the pair for its liquidity providers.",
    },
  },
};

export default adapter;
