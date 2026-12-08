import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getStarknetBlockRange, getStarknetEvents } from "../helpers/starknet";

// STARKPad bonding-curve pad (pump.fun-style curve, graduates into a full-range Ekubo position the pad keeps).
// Mainnet deployment, block 16,440,740: https://voyager.online/contract/0x047736b80d5bc29516bb11bca8a473127510b960606597b2e04d15083ebacc89
// Fee rates are stamped per launch and emitted per trade, so nothing below is a hardcoded rate.
const PAD = "0x047736b80d5bc29516bb11bca8a473127510b960606597b2e04d15083ebacc89";
// selector of the pad's Trade event (starknet_keccak("Trade"))
const TRADE = "0x2e0a012a863e6b614014d113e7285b06e30d2999e42e6e03ba2ef6158b0a8f1";

const PLATFORM_FEES = "Curve Platform Fees";
const LAUNCH_PREMIUM = "Anti-Snipe Launch Premium";
const PLATFORM_TO_TREASURY = "Curve Platform Fees To Treasury";
const PREMIUM_TO_TREASURY = "Launch Premium To Treasury";
const CREATOR_SHARE = "Curve Creator Fees To Creators";

const abi = (name: string, inputs: string[], outputs: string[]) => ({
  name, type: "function", customInput: "address",
  inputs: inputs.map((name) => ({ name, type: "felt" })),
  outputs: outputs.map((name) => ({ name, type: "felt" })),
});
// get_launch(token) -> Launch struct; only `quote` is read
const GET_LAUNCH = abi("get_launch", ["token"], ["exists", "creator", "quote"]);

const hex = (value: string | bigint) => `0x${BigInt(value).toString(16)}`;
const u256 = (low: string, high: string) => BigInt(low) + (BigInt(high) << 128n);

export type CurveTrade = {
  quote: string; isBuy: boolean;
  quoteAmount: bigint; curveQuote: bigint; protocolFee: bigint; creatorFee: bigint; premiumFee: bigint;
};

/** Every curve trade in the window, with the launch's quote token (STRK today). */
export async function getCurveTrades(options: FetchOptions): Promise<CurveTrade[]> {
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  if (toBlock < fromBlock) return [];
  const events = await getStarknetEvents({ fromBlock, toBlock, keys: [[TRADE]], address: PAD });
  if (!events.length) return [];

  const tokens = [...new Set(events.map((e) => hex(e.keys[1])))];
  const launches: any[] = await sdk.chains.starknet.multiCall({
    target: PAD, abi: GET_LAUNCH, calls: tokens.map((token) => ({ params: [token] })),
  });
  const quoteOf = new Map(tokens.map((token, i) => [token, hex(launches[i].quote)]));

  // Trade data: recipient, is_buy, quote_amount, token_amount, curve_quote, protocol_fee, creator_fee,
  // premium_fee, 4 reserves (u256 = low, high), timestamp. keys: selector, token, user.
  return events.map(({ keys, data: d }) => {
    if (d.length !== 23) throw new Error(`Unexpected STARKPad Trade layout (${d.length} felts)`);
    const quote = quoteOf.get(hex(keys[1]));
    if (!quote || BigInt(quote) === 0n) throw new Error(`Unknown STARKPad launch ${keys[1]}`);
    return {
      quote,
      isBuy: BigInt(d[1]) === 1n,
      quoteAmount: u256(d[2], d[3]), // buys: total paid incl. fees; sells: net received
      curveQuote: u256(d[6], d[7]), // buys: curve cost; sells: gross out of the curve
      protocolFee: u256(d[8], d[9]),
      creatorFee: u256(d[10], d[11]),
      premiumFee: u256(d[12], d[13]),
    };
  });
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const t of await getCurveTrades(options)) {
    // protocol fee and anti-snipe premium are paid to STARKPad's fee recipient in the same call (curve_pad.cairo _pay)
    dailyFees.add(t.quote, t.protocolFee, PLATFORM_FEES);
    dailyRevenue.add(t.quote, t.protocolFee, PLATFORM_TO_TREASURY);
    if (t.premiumFee > 0n) {
      dailyFees.add(t.quote, t.premiumFee, LAUNCH_PREMIUM);
      dailyRevenue.add(t.quote, t.premiumFee, PREMIUM_TO_TREASURY);
    }
    // creator fee goes to the token's creator wallet, or accrues to its holders when the share is community-owned
    dailyFees.add(t.quote, t.creatorFee, METRIC.CREATOR_FEES);
    dailySupplySideRevenue.add(t.quote, t.creatorFee, CREATOR_SHARE);
  }

  return {
    dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Trading fees paid by users on STARKPad bonding curves: the platform fee (1% at launch of the pad), the creator fee (0.3%) and, in the first seconds of a launch, an optional anti-snipe premium. Fees in the Ekubo pool a token graduates into are reported under STARKPad Pools.",
  UserFees: "Trading fees paid by users on STARKPad bonding curves, including the creator fee and any anti-snipe premium.",
  Revenue: "The platform fee and anti-snipe premium on bonding-curve trades, kept by STARKPad.",
  ProtocolRevenue: "The platform fee and anti-snipe premium on bonding-curve trades, sent to the STARKPad fee recipient.",
  SupplySideRevenue: "The creator fee on bonding-curve trades, paid to the token creator or to the token's holders when its creator share is community-owned.",
};

const breakdownMethodology = {
  Fees: {
    [PLATFORM_FEES]: "Platform fee on every curve buy and sell, emitted as protocol_fee in the pad's Trade event.",
    [LAUNCH_PREMIUM]: "Optional anti-snipe premium a creator can set for the first seconds of a launch, emitted as premium_fee.",
    [METRIC.CREATOR_FEES]: "Creator fee on every curve buy and sell, emitted as creator_fee.",
  },
  UserFees: {
    [PLATFORM_FEES]: "Platform fee paid by traders on the curve.",
    [LAUNCH_PREMIUM]: "Anti-snipe premium paid by early buyers.",
    [METRIC.CREATOR_FEES]: "Creator fee paid by traders on the curve.",
  },
  Revenue: {
    [PLATFORM_TO_TREASURY]: "Platform fee transferred to the STARKPad fee recipient.",
    [PREMIUM_TO_TREASURY]: "Anti-snipe premium transferred to the STARKPad fee recipient.",
  },
  ProtocolRevenue: {
    [PLATFORM_TO_TREASURY]: "Platform fee transferred to the STARKPad fee recipient.",
    [PREMIUM_TO_TREASURY]: "Anti-snipe premium transferred to the STARKPad fee recipient.",
  },
  SupplySideRevenue: {
    [CREATOR_SHARE]: "Creator fee paid to the token creator, or accrued to the token's holders when community-owned.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-10-16",
  fetch,
  methodology,
  breakdownMethodology,
};

export default adapter;
