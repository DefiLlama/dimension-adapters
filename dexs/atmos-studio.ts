import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getSupraEvents } from "../helpers/supra";

const TRADE_EVENT = "0xa4a4a31116e114bf3c4f4728914e6b43db73279a4421b0768993e07248fe2234::atmos_pump::Traded";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const trades = await getSupraEvents(options, TRADE_EVENT);
  trades.forEach(({ supra_amount }) => dailyVolume.add(ADDRESSES.supra.SUPRA, supra_amount));
  return { dailyVolume };
};

const methodology = {
  Volume: "SUPRA paid or received in every buy and sell on the Atmos Token Studio bonding curves.",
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
