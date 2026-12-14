import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";
import { sleep } from "../../utils/utils";

// Trades execute off-chain against the venue (the XLP pool since 2026-10-06); only deposits and withdrawals are on-chain.
// Every trade behind the volume: https://10x.gg/api/backend/public/perp-trades?from=&to=&limit=5000
// Collateral vaults, published at https://10x.gg/reserves:
//   Solana: 7LeRjqMKY33MHshugaA49Ys1i2ssHBsux82XVQxnaGTj
//   EVM chains: 0xE83e45257B623892C504c31201E0C02fD2DD7d08
// XLP pool vault (Solana): 7w525d6RhJLtrCvqnFz47XyTaKaBLwdHDKWaeYKmKSyg, published at https://10x-docs.gitbook.io/10x-docs/xlp-pool
const API = "https://10x.gg/api/backend/public/perp-volume";

// The API only accepts whole UTC hours, and a window can arrive as HH:59:59.
const toHour = (timestamp: number) => {
  const hour = Math.round(timestamp / 3600) * 3600;
  if (Math.abs(hour - timestamp) > 1) throw new Error(`10x: ${timestamp} is not on a whole hour`);
  return new Date(hour * 1000).toISOString();
};

// The API allows 60 requests a minute, so a refill can need over a minute of retries.
// Any other 4xx (409: the window is not finished) will not change on a retry.
const getVolume = async (url: string) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await httpGet(url);
    } catch (error: any) {
      const refused = /status code 4(?!29)\d\d/.test(error?.message ?? "");
      if (refused || attempt === 15) throw error;
      await sleep(5000);
    }
  }
};

const fetch = async (options: FetchOptions) => {
  const from = toHour(options.startTimestamp);
  const to = toHour(options.endTimestamp);
  const res = await getVolume(`${API}?from=${from}&to=${to}`);
  const dailyVolume = parseFloat(res?.volumeUsd);
  if (res?.from !== from || res?.to !== to || !Number.isFinite(dailyVolume))
    throw new Error(`10x: unexpected response for ${from} to ${to}`);

  return { dailyVolume };
};

const methodology = {
  Volume:
    "USD size of every real-money perpetual trade a trader chose to make (opens, increases, partial and full closes, including their own take-profit and stop-loss orders), each counted once, with closes sized at the entry price. Excludes liquidations, other closes forced by the platform, and spot swaps.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  start: "2026-09-22", // every trade has an exact size from this day on
  methodology,
};

export default adapter;
