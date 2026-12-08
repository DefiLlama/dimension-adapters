import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

/*
 * Canborsa: perpetual futures exchange on Canton Network.
 *
 * Collateral is deposited to and withdrawn from the Canborsa custody party on Canton
 * (canborsa-vault-1::122056522877d74ffc2938195dfea95c1bea9bd9174968a81294591429d6a5cdc49d);
 * orders are matched off-ledger, users trade against the venue.
 *
 * Source: public, unauthenticated market feed, https://app.canborsa.com/api-docs
 *   GET /api/open/v1/perpetuals/volume?start&end — volume of every trade in [start, end),
 *   boundaries on the hour, liquidations returned separately and not counted here.
 */

const API = "https://app.canborsa.com/api/open/v1/perpetuals";

type VolumeResponse = {
  start: string;
  end: string;
  volumeUsd: string;
  trades: number;
  liquidationVolumeUsd: string;
  liquidationTrades: number;
};

const HOUR = 3600;

// The API sums whole hours, [start, end) on the hour. A bound is accepted on the hour or as the last second
// before it (HH:59:59, the inclusive form); any other bound would shift the window, so it is refused.
const toHour = (timestamp: number) => {
  if (timestamp % HOUR === 0) return new Date(timestamp * 1000).toISOString();
  if ((timestamp + 1) % HOUR === 0) return new Date((timestamp + 1) * 1000).toISOString();
  throw new Error(`canborsa: the API sums whole hours, ${new Date(timestamp * 1000).toISOString()} is not on the hour`);
};

const fetch = async (options: FetchOptions) => {
  const start = toHour(options.startTimestamp);
  const end = toHour(options.endTimestamp);

  if (start >= end) throw new Error(`canborsa: empty window ${start}..${end}`);
  const res: VolumeResponse = await fetchURL(`${API}/volume?start=${start}&end=${end}`);

  // The API echoes the period it summed: a mismatch is an error, never a zero.
  if (res?.start !== start || res?.end !== end || res?.volumeUsd === undefined) {
    throw new Error(`canborsa: unexpected volume response for ${start}..${end}: ${JSON.stringify(res)}`);
  }

  return { dailyVolume: Number(res.volumeUsd) };
};

const methodology = {
  Volume:
    "USD notional of every perpetual trade: the position size at each open, increase, partial and full close, at the fill price. Each fill is one trade between the user and the venue, counted once. Liquidations are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  // The API sums any whole-hour [start, end), so DefiLlama can pull hour by hour.
  pullHourly: true,
  fetch,
  chains: [CHAIN.CANTON],
  start: "2026-06-11", // first perpetual trade on mainnet
  methodology,
};

export default adapter;
