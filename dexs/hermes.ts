import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// house vault every market trades against; it approves each market with MarketSet
const VAULT = "0xcEAfAa85599F5C9b808a24DCF4E91B28ccdAc909";
const VAULT_DEPLOY_BLOCK = 16321681;
const USDC_UNIT = 1e6;

// 2026-12-12 01:00-08:00 UTC: bots drained the house vault from 34.5K to 0.7K USDC
const EXPLOIT_BLOCKS: [number, number][] = [[22820883, 23048493]];

const MARKET_SET = "event MarketSet(address market, bool allowed)";
const OPENED = "event Opened(uint256 indexed id, uint256 indexed orderId, address indexed owner, bool isLong, uint256 collateral, uint256 size, uint256 entryPrice, uint256 fee, uint256 profitCap, uint256 entryTax)";
const CLOSED = "event Closed(uint256 indexed id, uint256 indexed orderId, address indexed owner, uint256 exitPrice, int256 pnl, uint256 fees, uint256 paid, uint256 winTax)";
const POSITION = "function positions(uint256) view returns (address owner, bool isLong, uint64 openedAt, uint256 margin, uint256 size, uint256 entryPrice)";

const isExploit = (block: number) => EXPLOIT_BLOCKS.some(([from, to]) => block >= from && block <= to);

export async function getMarkets(options: FetchOptions): Promise<string[]> {
  const logs = await options.getLogs({ target: VAULT, eventAbi: MARKET_SET, fromBlock: VAULT_DEPLOY_BLOCK, cacheInCloud: true });
  return [...new Set<string>(logs.map((l: any) => l.market))];
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const markets = await getMarkets(options);

  const opened = await options.getLogs({ targets: markets, eventAbi: OPENED, onlyArgs: false });
  opened
    .filter((l: any) => !isExploit(Number(l.blockNumber)))
    .forEach((l: any) => dailyVolume.addUSDValue(Number(l.args.size) / USDC_UNIT));

  // Closed has no size: read the position one block before it closed, then carry its size to the exit price
  const closed = await options.getLogs({ targets: markets, eventAbi: CLOSED, onlyArgs: false, flatten: false });
  const closesByBlock = new Map<number, { market: string; id: string; exitPrice: number }[]>();
  closed.forEach((logs: any[], i: number) => logs.forEach((l: any) => {
    if (isExploit(Number(l.blockNumber))) return;
    const block = Number(l.blockNumber) - 1;
    const closes = closesByBlock.get(block) ?? [];
    closes.push({ market: markets[i], id: String(l.args.id), exitPrice: Number(l.args.exitPrice) });
    closesByBlock.set(block, closes);
  }));

  for (const [block, closes] of closesByBlock) {
    const api = new sdk.ChainApi({ chain: options.chain, block });
    const positions = await api.multiCall({ abi: POSITION, calls: closes.map((c) => ({ target: c.market, params: [c.id] })) });
    positions.forEach((p: any, i: number) => {
      const size = Number(p.size) / USDC_UNIT;
      if (!(size > 0)) throw new Error(`hermes: position ${closes[i].id} on ${closes[i].market} not found at block ${block}`);
      dailyVolume.addUSDValue(size * closes[i].exitPrice / Number(p.entryPrice));
    });
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-12-06",
  methodology: {
    Volume: "Notional of every filled position plus the notional of every position closed by its trader (including the automatic close at the 25x max payout), valued at the exit price. Excludes liquidations, emergency settlements and the house vault drain of 2026-12-12 01:00-08:00 UTC.",
  },
};

export default adapter;
