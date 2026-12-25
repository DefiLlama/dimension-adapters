import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getQubytDexTrades } from "../fees/qubyt-dex";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  for (const t of await getQubytDexTrades(options)) dailyVolume.add(t.quote, t.volume.toString());
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-12-11",
  fetch,
  methodology: {
    Volume: "Quote side (STRK, USDC, ETH or USDT) of every swap on Qubyt DEX, fees included: coin launch pools created by the QubytDexLauncher contracts (v1, v2, v3) and pairs created by QubytFactory.",
  },
};

export default adapter;
