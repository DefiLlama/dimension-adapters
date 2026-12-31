import request, { gql } from "graphql-request";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const url = "https://gmx-solana-sqd.squids.live/gmx-solana-base:prod/api/graphql";
const SCALE = 1e20; // squid sizes are USD with 20 decimals
const PAGE_SIZE = 50000;

interface TradeEvent {
  user: string;
  position: string;
  flags: string;
  beforeSizeInUsd: string;
  afterSizeInUsd: string;
}

interface Wallet {
  volume: number;
  longVolume: number;
  shortVolume: number;
  positionSize: Map<string, number>; // closed positions stay in at size 0, so the key count is the positions touched
  exposure: number;
  peakExposure: number;
}

const tradesQuery = gql`
  query trades($from: DateTime!, $to: DateTime!, $limit: Int!, $offset: Int!) {
    tradeEvents(
      where: { timestamp_gte: $from, timestamp_lt: $to }
      orderBy: id_ASC
      limit: $limit
      offset: $offset
    ) {
      user
      position
      flags
      beforeSizeInUsd
      afterSizeInUsd
    }
  }
`;

const getTradeEvents = async (from: string, to: string) => {
  const events: TradeEvent[] = [];
  while (true) {
    const { tradeEvents } = await request(url, tradesQuery, { from, to, limit: PAGE_SIZE, offset: events.length });
    events.push(...tradeEvents);
    if (tradeEvents.length < PAGE_SIZE) return events;
  }
};

const newWallet = (): Wallet => ({
  volume: 0,
  longVolume: 0,
  shortVolume: 0,
  positionSize: new Map(),
  exposure: 0,
  peakExposure: 0,
});

const addTrade = (wallet: Wallet, event: TradeEvent) => {
  const before = Number(event.beforeSizeInUsd) / SCALE;
  const after = Number(event.afterSizeInUsd) / SCALE;
  const isLong = (Number(event.flags) & 1) === 1;

  const held = wallet.positionSize.get(event.position);
  if (held === undefined) wallet.exposure += before; // opened on an earlier day
  wallet.peakExposure = Math.max(wallet.peakExposure, wallet.exposure);
  wallet.exposure += after - (held ?? before);
  wallet.peakExposure = Math.max(wallet.peakExposure, wallet.exposure);
  wallet.positionSize.set(event.position, after);

  const volume = Math.abs(after - before);
  wallet.volume += volume;
  if (isLong) wallet.longVolume += volume;
  else wallet.shortVolume += volume;
};

// GT points farmers trade many times the size they ever hold open, either hedged or spread over many positions (issue #7120)
const isVolumeFarmer = (wallet: Wallet) => {
  const turnover = wallet.volume / wallet.peakExposure;
  const imbalance = Math.abs(wallet.longVolume - wallet.shortVolume) / wallet.volume;
  const positions = wallet.positionSize.size;
  return (turnover >= 20 && (imbalance <= 0.15 || positions >= 8)) || (turnover >= 10 && positions >= 20);
};

const fetch = async (options: FetchOptions) => {
  const from = new Date(options.startOfDay * 1000).toISOString();
  const to = new Date(options.endTimestamp * 1000).toISOString();

  const events = await getTradeEvents(from, to);
  if (!events.length) throw new Error(`gmx-sol: no trade events for ${options.dateString}`);

  const wallets = new Map<string, Wallet>();
  for (const event of events) {
    if (!wallets.has(event.user)) wallets.set(event.user, newWallet());
    addTrade(wallets.get(event.user)!, event);
  }

  let dailyVolume = 0;
  wallets.forEach((wallet) => {
    if (!isVolumeFarmer(wallet)) dailyVolume += wallet.volume;
  });

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  fetch,
  version: 1,
  chains: [CHAIN.SOLANA],
  start: '2025-02-12',
  methodology: {
    Volume: "Notional volume of perpetual trades, taken as the change in position size on each trade. Wallets farming GT points are excluded: those that trade 20x or more of their peak open size in a day while keeping longs and shorts balanced or using 8 or more positions, and those that trade 10x or more across 20 or more positions.",
  },
};

export default adapter;
