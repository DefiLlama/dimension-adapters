import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getEnv } from "../helpers/env";
import { blockAtOrAfter, getStarknetEvents, starknetCall, StarknetEvent, STARKNET_TRANSFER_SELECTOR } from "../helpers/starknet";
import { postURL } from "../utils/fetchURL";

const starknet = sdk.chains.starknet;
const pad = starknet.addAddressPadding;
const USDC = ADDRESSES.starknet.USDC_CIRCLE;

// v1: one factory per asset deploys an order book for every strike and expiry.
// The managers listed in the supervega.app bundle return these from get_option_factory().
const FACTORIES: Record<string, string> = {
  [ADDRESSES.starknet.STRK]: "0x03630cd5ce9062ed0db9465487a048b28b93fc480592545e0fed7584a22ee621",
  [ADDRESSES.starknet.WBTC]: "0x00f3c9e7690245d01b86349a6126c11b92d022e90e193b950a9b540b07a49ca3",
  [ADDRESSES.starknet.ETH]: "0x053f617d06d2d846431fadfc4e08995ef007c6d2ed7f7ec1d2a8e5ec80b86761",
  "0x05ce53b9b68fb8e9ecab9283a96d97948914733fd6ed8d9a53a276a419497841": "0x05eb23c1775f5975f3b95ff749f10354b2d544bc881ff561276905676bf4297f", // ZEC
  "0x06557d79fc6cdce28c1eba2b1024cb854394a36e44ef4c43a8522c71b321a80e": "0x074853a47e5458a2807d88ca2ebc80016eaf36f21775639a19572334988733e2", // LIT
  "0x0752c64c8430f1a81a8f87e6252a8853cb9428352d585d90b4151cfe3702dcfe": "0x0619451c95df6daf69b0bec7a4bf0c77b7efdb77e639504ad4e3a5a7ff57824e", // SOL
  "0x06c54f811a04d93b6bc3bd55b5fc33fb5ddd5dcd9e47e3e461438089485fb4a8": "0x02c89814c3c3e28406aac9af02118b0d79f06c1fb4ade6a284223c46b617b4e0", // HYPE
};

// Before the factories (June 2026) SuperVega's managers deployed the order books themselves.
// They have no lookup function, so their books are read from the DeploymentCreated events they emitted.
const LEGACY_DEPLOYERS = new Set([
  "0x02b924a55b42def3a5e30826b18912fa03809255050c6f9c7ec4fc4169ad860",
  "0x02f08ea0ef84cdde37a539e0e9bf140857eb4c65db7cd982616d1b0a2406c624",
  "0x03d37645fcfdea023da81390f9099ab93019d1b8d2d6fa7f6887715e488b4856",
  "0x04be13bdca4cc4c3bcf14f0d6a0cc77628f2bbd31caa2381e5f6c0b1bde5f4ee",
  "0x050e9b42224a2c0adbcc7a589c154cb4d4548153fe186d068088cd057c504c8c",
  "0x051d1887e599d51a2d581353561829a094737cbe4b761b002beda8751a004daf",
  "0x065a5830105fcd1fa65516c75318a3ef07cf7af3e14459c367cda3c080c81c7a",
  "0x06da13b947400ef287546cb067ab0fd24478770beb9b603c7cb31f8122b8c9f8",
  "0x0703d905625d83dab4f9c9bcd20e07aae4a88e562d44e7a9afc275e4365e84df",
  "0x074f1cc1b063cffa1959b04f7c2d462c788d66905dc2d6039f64a035262f804f",
  "0x07710a5d576af7ea239ada196482bbcf3511d6843b269ade2e032d7d0ef86d8e",
  "0x07bc234bd86f342b91242d3dc1989585c882cdcce26ff5f9f7c9b76a86607986",
  "0x00a04d3fcb86006fb7a7b268700440711056f5203b096248e4947e327ca6d51f",
].map(pad));
const LEGACY_BLOCKS = { from: 9216684, to: 10474945 }; // first and last deployment by the managers above
const LEGACY_END = Date.UTC(2026, 6, 1) / 1000; // their last market expired on 26 June 2026

// v2: https://supervega.app/api/rfq/config lists the broker, which returns this catalogue; the quotes contract returns the same broker
const QUOTES = "0x043ecb9540ddcac7dfc61cb0dd6566442586522bc0727c89588fc5726fd55c60";
const CATALOGUE = "0x051c43db0a1683923aad95a1149c0e2282e31ff1580da1ca554d2341d5dde948";

// Pays for users' buys, matching the app's "free STRK call" gift. It sends USDC to the buyer in the buy transaction,
// e.g. 0x219608ce20677f663c377f74df5ac26a76d4aef472c770f441dd9d680c24d8d
const GIFT_WALLET = "0x071ad31e863e56f6190864a1a1c6c0fc35822385b777bd0c70e82ac6df3558aa";

// Buys of nearly worthless options just before expiry carry huge notional for no premium, e.g. $197,200 for $0.0003 in
// 0x5d840ef956a753628f78b58380a4c6406c497aff4a628483beef86f2bbb77d1
const MIN_PREMIUM = 10_000n; // $0.01 in USDC units

const selector = starknet.getSelectorFromName;
const u256 = (low: string, high: string) => BigInt(low) + (BigInt(high) << 128n);

const FELT = "core::felt252";
const view = (name: string, outputs: any[], inputs: any[] = []) => ({ name, type: "function", inputs, outputs, state_mutability: "view" });

const abis = {
  decimals: view("decimals", [{ type: "core::integer::u8" }]),
  // Option<OptionTerms> as raw felts. An unknown option returns fewer felts, which makes the call throw.
  optionTerms: view("option_terms",
    ["is_none", "underlying", "kind", "k1", "k2_is_none", "k2", "start_time", "expiry"].map((name) => ({ name, type: FELT })),
    [{ name: "id", type: FELT }]),
};

type Market = { underlying: string; strike: bigint }; // strike in USDC units (6 decimals)
type Buy = Market & { tx: string; buyer: string; amount: bigint; price: bigint };
type BlockRange = { fromBlock: number; toBlock: number };

let legacyStrikes: Promise<Map<string, bigint>> | undefined;
const getLegacyStrikes = () => legacyStrikes ??= (async () => {
  const strikes = new Map<string, bigint>();
  let continuation_token: string | undefined;
  do {
    const { events, continuation_token: next } = await starknetCall("starknet_getEvents", [{
      from_block: { block_number: LEGACY_BLOCKS.from },
      to_block: { block_number: LEGACY_BLOCKS.to },
      keys: [[selector("DeploymentCreated")]],
      chunk_size: 1000,
      ...(continuation_token ? { continuation_token } : {}),
    }]);
    // DeploymentCreated(option_token, order_book, exerciser, strike: u256, expiry)
    for (const { from_address, data } of events)
      if (LEGACY_DEPLOYERS.has(pad(from_address))) strikes.set(pad(data[1]), u256(data[3], data[4]));
    continuation_token = next;
  } while (continuation_token);
  return strikes;
})().catch((error) => {
  legacyStrikes = undefined;
  throw error;
});

// Starknet error codes for a contract that cannot answer, plus our own for an answer with a different number of felts
const NOT_FOUND = 20, NO_ENTRYPOINT = 21, REVERTED = 40, WRONG_SIZE = -1;
const UNKNOWN_CONTRACT = [NOT_FOUND, NO_ENTRYPOINT, REVERTED, WRONG_SIZE];

type Read = { target: string; name: string; size: number; block: number; calldata?: string[] };

// Returns undefined for a contract that fails with one of the allowed codes. Any other error throws.
// The sdk's permitFailure hides timeouts too, which would drop real trades.
async function readContracts(reads: Read[], allowedErrors: number[]) {
  const results: (string[] | undefined)[] = [];
  for (let i = 0; i < reads.length; i += 25) {
    const batch = reads.slice(i, i + 25);
    const response = await postURL(getEnv("STARKNET_RPC"), batch.map(({ target, name, block, calldata = [] }, id) => ({
      jsonrpc: "2.0",
      id,
      method: "starknet_call",
      params: [{ contract_address: target, entry_point_selector: selector(name), calldata }, { block_number: block }],
    })));
    const answers = new Map([response].flat().map((answer: any) => [answer?.id, answer]));
    batch.forEach(({ target, name, size }, id) => {
      const { result, error } = answers.get(id) ?? {};
      if (Array.isArray(result) && result.length === size) results.push(result);
      else if (allowedErrors.includes(Array.isArray(result) ? WRONG_SIZE : error?.code)) results.push(undefined);
      else throw new Error(`SuperVega: ${name} on ${target} failed: ${JSON.stringify(error ?? response)?.slice(0, 200)}`);
    });
  }
  return results;
}

// Returns the markets of the order books that SuperVega's factories or managers created. Anyone can deploy a copy, so others are ignored.
async function getMarkets(fills: StarknetEvent[], { fromTimestamp }: FetchOptions) {
  const lastTrade = new Map(fills.map(({ from_address, block_number }) => [pad(from_address), block_number]));
  const books = [...lastTrade].map(([book, block]) => ({ book, block }));

  const tokens = await readContracts(books.map(({ book, block }) => ({ target: book, name: "get_option_token", size: 1, block })), UNKNOWN_CONTRACT);
  const options = books.flatMap((book, i) => {
    const token = pad(tokens[i]?.[0] ?? 0);
    return starknet.isStarknetAddress(token) ? [{ ...book, token }] : [];
  });
  const details = await readContracts(options.flatMap(({ token, block }) => [
    { target: token, name: "get_underlying", size: 1, block },
    { target: token, name: "get_strike", size: 2, block },
    { target: token, name: "get_expiry", size: 1, block },
  ]), UNKNOWN_CONTRACT);
  const candidates = options.flatMap(({ book, block }, i) => {
    const [underlying, strike, expiry] = details.slice(i * 3, i * 3 + 3);
    // Out of range values cannot come from SuperVega, and would make the factory call fail
    const valid = underlying && strike?.every((felt) => BigInt(felt) < 1n << 128n) && expiry?.every((felt) => BigInt(felt) < 1n << 64n);
    return valid ? [{ book, block, underlying: pad(underlying[0]), strike: strike!, expiry: expiry! }] : [];
  });
  const underlyings = new Map(candidates.map(({ book, underlying }) => [book, underlying]));

  // The factory must return the same book for that strike and expiry. Read at the trade's block because a strike can be redeployed later.
  const isLegacy = fromTimestamp < LEGACY_END;
  const listed = candidates.filter(({ underlying }) => FACTORIES[underlying]);
  const deployments = await readContracts(
    listed.map(({ underlying, strike, expiry, block }) =>
      ({ target: FACTORIES[underlying], name: "get_deployment", size: 3, block, calldata: [...strike, ...expiry] })),
    isLegacy ? [NOT_FOUND] : [], // the factories did not exist yet in May 2026
  );
  const strikes = new Map<string, bigint>();
  listed.forEach(({ book, strike }, i) => {
    const deployment = deployments[i]; // option_token, order_book, exerciser
    if (deployment && pad(deployment[1]) === book) strikes.set(book, u256(strike[0], strike[1]));
  });

  if (isLegacy && strikes.size < books.length) {
    const legacy = await getLegacyStrikes();
    for (const { book } of books) if (!strikes.has(book) && legacy.has(book)) strikes.set(book, legacy.get(book)!);
  }

  const ignored = books.filter(({ book }) => !strikes.has(book)).map(({ book }) => book);
  if (ignored.length) console.log(`SuperVega: ignored OrderFilled contracts not created by SuperVega: ${ignored.join(", ")}`);

  return new Map<string, Market>([...strikes].map(([book, strike]) => {
    const underlying = underlyings.get(book);
    if (!underlying || !strike) throw new Error(`SuperVega: no asset or strike for order book ${book}`);
    return [book, { underlying, strike }];
  }));
}

// OrderFilled(maker, taker, price: u256, amount: u256, fee: u256)
async function getOrderBookBuys(range: BlockRange, options: FetchOptions): Promise<Buy[]> {
  const events = await getStarknetEvents({ ...range, keys: [[selector("OrderFilled")]] });
  // Other Starknet protocols emit an OrderFilled with a different number of fields
  const fills = events.filter(({ keys, data }) => keys.length === 3 && data.length === 6);
  const markets = await getMarkets(fills, options);
  return fills.flatMap(({ from_address, transaction_hash, keys, data }) => {
    const market = markets.get(pad(from_address));
    if (!market) return [];
    return [{ ...market, tx: pad(transaction_hash), buyer: pad(keys[2]), price: u256(data[0], data[1]), amount: u256(data[2], data[3]) }];
  });
}

// OfferTaken(taker, rfq_id, seller, option_id, amount, offered_amount, price, tip, ref_price, delta_bps)
async function getQuoteBuys(range: BlockRange): Promise<Buy[]> {
  const events = await getStarknetEvents({ ...range, address: QUOTES, keys: [[selector("OfferTaken")]] });
  if (!events.length) return [];

  const ids = [...new Set(events.map(({ data }) => data[0]))];
  const terms = await starknet.multiCall({ abi: abis.optionTerms, target: CATALOGUE, calls: ids.map((id) => ({ params: [id] })) });
  const markets = new Map<string, Market>(ids.map((id, i) => {
    const { underlying, kind, k1, k2 } = terms[i];
    // Kinds: 0 and 1 are call spreads, 2 is a put spread. The payoff starts at the lower strike for calls, the upper one for puts.
    if (!["0", "1", "2"].includes(kind)) throw new Error(`SuperVega: unknown kind ${kind} for option ${id}`);
    const strike = BigInt(kind === "2" ? k2 : k1) / 10n ** 12n; // 18 to 6 decimals
    if (!strike) throw new Error(`SuperVega: no strike for option ${id}`);
    return [id, { underlying: pad(underlying), strike }];
  }));
  return events.map(({ transaction_hash, keys, data }) => ({
    ...markets.get(data[0])!,
    tx: pad(transaction_hash),
    buyer: pad(keys[1]),
    amount: BigInt(data[1]),
    price: BigInt(data[3]),
  }));
}

const fetch = async (options: FetchOptions) => {
  const dailyNotionalVolume = options.createBalances();
  const dailyPremiumVolume = options.createBalances();

  // endTimestamp is exclusive, toTimestamp is the last second of the window
  const fromBlock = await blockAtOrAfter(options.startTimestamp);
  const toBlock = await blockAtOrAfter(options.endTimestamp, fromBlock) - 1;
  const range = { fromBlock, toBlock };
  const buys = [...await getOrderBookBuys(range, options), ...await getQuoteBuys(range)];
  if (!buys.length) return { dailyNotionalVolume, dailyPremiumVolume };

  const giftTransfers = await getStarknetEvents({ ...range, address: USDC, keys: [[STARKNET_TRANSFER_SELECTOR], [GIFT_WALLET]] });
  const gifts = new Set(giftTransfers.map(({ transaction_hash, keys }) => `${pad(transaction_hash)}-${pad(keys[2])}`));

  const assets = [...new Set(buys.map(({ underlying }) => underlying))];
  const decimals: string[] = await starknet.multiCall({ abi: abis.decimals, calls: assets });
  const units = new Map(assets.map((asset, i) => [asset, 10n ** BigInt(decimals[i])]));

  for (const { tx, buyer, underlying, amount, price, strike } of buys) {
    const unit = units.get(underlying)!;
    const premium = (price * amount) / unit;
    if (premium < MIN_PREMIUM || gifts.has(`${tx}-${buyer}`)) continue;
    dailyPremiumVolume.add(USDC, premium);
    dailyNotionalVolume.add(USDC, (strike * amount) / unit);
  }

  return { dailyNotionalVolume, dailyPremiumVolume };
};

const exclusions = "Excludes buys funded by a gift wallet and buys with almost no premium.";

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.STARKNET],
  start: "2026-05-06",
  methodology: {
    NotionalVolume: `Amount of the underlying asset in each option bought on SuperVega, times the option's strike price. For options with two strikes, the lower one is used for calls and the upper one for puts. ${exclusions}`,
    PremiumVolume: `USDC paid by buyers for options on SuperVega. ${exclusions}`,
  },
};

export default adapter;
