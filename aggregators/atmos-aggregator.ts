import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getSupraEvents } from "../helpers/supra";

const TRADE_EVENT = "0x35be72e2c5b6b2bb8661127fb5bb242d65f3dc83f2c750adb750fd8cb6dfd4a8::atmos_agg_swap::AggregatedSwapSummary";

// In order of preference. dexUSDC and iUSDC are left out: they are priced at $1 but trade far below it
const PRICED_TOKENS = [
  ADDRESSES.supra.SUPRA,
  "0xa", // SUPRA as a fungible asset
  "0x80f0251b74c76f1c477b9209ade65ffb5cfecd9b259875c3865ad645f6c33a3d", // iSUPRA
  "0xf90b4b9d4a9d87c39fb3140513e52edc3ead5eaddcb9881b02becdeb63c5793d", // supUSDC
  "0x7b6463ca7a54ee37e113c8333db9c0af49de39555ee1cb44837db4c085f8964", // USDT
];

const invalidSpikes = [
  "2026-07-27", // solido protocol exploit
]

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  if (invalidSpikes.includes(options.dateString)) return { dailyVolume };

  const trades = await getSupraEvents(options, TRADE_EVENT);
  trades.forEach(({ src_coin_address, src_coin_amount, dst_coin_address, dst_coin_amount }) => {
    // Round trips back into the same token are wash volume
    if (src_coin_address === dst_coin_address) return;
    const token = PRICED_TOKENS.find((token) => token === src_coin_address || token === dst_coin_address);
    if (token) dailyVolume.add(token, token === src_coin_address ? src_coin_amount : dst_coin_amount);
  });
  return { dailyVolume };
};

const methodology = {
  Volume: "Value of every trade routed through the Atmos aggregator, counted once per trade however many pools it passes through. Trades that end in the token they started with are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUPRA],
  start: '2025-09-23',
  methodology,
};

export default adapter;
