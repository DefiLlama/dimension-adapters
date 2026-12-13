import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// HERMES (hermesliquid.xyz): 500x-1000x perpetuals on Elysium (Kinetiq's Arbitrum Orbit L3) against one house vault,
// priced from Hyperliquid. Each market is its own PerpMarket contract with USDC collateral (6 decimals); every trade is
// one trader against the house vault, so a position's opening notional and its closing notional are each counted once
// (no maker side to double count). Orders are two-step (a request, then the keeper's fill at a signed price): only
// fills emit Opened, so requests that were never filled are not volume.
// The markets, from the project's deployment record (UUPS proxies: the addresses never change; new markets are added
// to this list):
// [market, the block it was deployed at] (a market added later reads as absent before its block)
export const MARKET_BLOCKS: [string, number][] = [
  ["0xb595d64cf1E62529306befe0B458D4B44Aa8CA6D", 16321681], // HYPE
  ["0xf1D0F707A595E33Fb1ACD0c4Cca6cB0FC08d2A33", 16321681], // BTC
  ["0xB21BBF7e77f131E5252821de6b70e8B007341818", 16321681], // ETH
  ["0xe8424D980B87127dB7697CEB88e26C0e54740a05", 16321681], // NEAR
  ["0xd3C38973990F6c7875058E4393CDb9d5A835D188", 16321681], // ZEC
  ["0xcB5bC3c3f2947A77cfEAe7EE579F079790AD40C4", 16321681], // SOL
  ["0x8DadDeC86bc71AC141E673433e0D4F4E54C9F006", 20365380], // GOLD
  ["0x87E9A1DaAC23EFe591eD580Ac4217A3A99429E1a", 20472311], // NVDA
  ["0x84F1E3f438d6DB50e690E1AaBe687b7aD9a12f1B", 21218891], // ANT
  ["0xDC89B0120849c800123cd8826C1a3b6AFB25b93c", 21218911], // MU
  ["0xd493FB17fF22b76D7e22d1F8cBdCA178C1D28DeA", 21218938], // GOOGL
  ["0xc8343BF1dB673F0f7f0421828ECBCd0d2D47A3AA", 21218958], // SPCX
  ["0x876d6e46CbfD0a7101E08Fd0a2Fc2e5110a6a2b0", 21218977], // AAPL
  ["0xFAF55e8Bec7071A2fE73E221E1BF3CAB2f76494c", 21893528], // BRENTOIL
  ["0x7cB18a9F50c511375136C2A937e6f4e9EE7445d0", 21893546], // SILVER
  ["0x7251C781365C42B271442B12Db7229E10f99D34D", 21893566], // CL
  ["0x0f14C1419502b45D74480e9f72d6265A4B975fBd", 21953437], // NATGAS
  ["0xe177c3d12C0332A553e9e05D5DFF77d60D91D242", 22510616], // XYZ100
  ["0x9966A2C3D38E75AffB2CD03222f8C28160064659", 22510633], // SP500
];
export const MARKETS = MARKET_BLOCKS.map(([m]) => m);

const OPENED = "event Opened(uint256 indexed id, uint256 indexed orderId, address indexed owner, bool isLong, uint256 collateral, uint256 size, uint256 entryPrice, uint256 fee, uint256 profitCap, uint256 entryTax)";
const CLOSED = "event Closed(uint256 indexed id, uint256 indexed orderId, address indexed owner, uint256 exitPrice, int256 pnl, uint256 fees, uint256 paid, uint256 winTax)";
// a position as stored (read one block before it ended, to get its size and entry price)
const POSITION = "function positions(uint256) view returns (address owner, bool isLong, uint64 openedAt, uint256 margin, uint256 size, uint256 entryPrice, uint256 reservation, (uint16 feeBps, uint16 spreadBps, uint32 borrowPpmHour, uint16 maintenanceBps, uint16 profitCapX, uint16 entryTaxBps, uint16 winTaxBps, uint32 maxDelay, uint32 maxReportAge, uint32 liquidatorReward, uint16 rebateBps) terms, uint256 collateral)";
const USDC = 1e6;

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  // opening notional: every fill in the window, at its size (USDC)
  const opened = await options.getLogs({ targets: MARKETS, eventAbi: OPENED, flatten: false });
  opened.forEach((logs: any[]) => logs.forEach((l: any) => dailyVolume.addUSDValue(Number(l.size) / USDC)));

  // closing notional: each position its trader closed in the window (Closed: their close request filled, or the keeper's
  // close at the 25x max payout, a take-profit), at its size carried to the exit price (size x exit / entry). Not
  // counted: liquidations (not trading volume) and closes on the emergency settlement path (anyone may call it once the
  // oracle is dead). The event does not carry the size: the position is read from its market one block before it
  // closed (one multicall per block)
  const closed = await options.getLogs({ targets: MARKETS, eventAbi: CLOSED, onlyArgs: false, flatten: false });
  const byBlock = new Map<number, { target: string; id: string; exit: bigint }[]>();
  MARKETS.forEach((target, i) => {
    const ends = closed[i].map((l: any) => ({ l, exit: l.args.exitPrice }));
    for (const { l, exit } of ends) {
      const block = Number(l.blockNumber) - 1;
      const group = byBlock.get(block) ?? [];
      group.push({ target, id: String(l.args.id), exit: BigInt(exit) });
      byBlock.set(block, group);
    }
  });
  for (const [block, group] of byBlock) {
    // a ChainApi pinned to that block (the window's own api reads at its own block, where the position is gone)
    const ps = await new sdk.ChainApi({ chain: options.chain, block }).multiCall({ abi: POSITION, calls: group.map((g) => ({ target: g.target, params: [g.id] })) });
    group.forEach((g, i) => {
      const p = ps[i]; // the SDK returns this struct as a plain array: size is field 4, entryPrice field 5
      const size = Number(p?.size ?? p?.[4]) / USDC, entry = Number(p?.entryPrice ?? p?.[5]);
      if (!(size > 0 && entry > 0)) throw new Error(`hermes: market ${g.target} position ${g.id} not found one block (${block}) before it ended`);
      dailyVolume.addUSDValue(size * (Number(g.exit) / entry));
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
    Volume: "Notional of every position filled (its size in USDC) plus the notional of every position its trader closed, at its exit price (including the automatic close at the 25x max payout). Liquidations and emergency settlements are not counted. Each trade is one trader against the house vault, counted once. Open interest: open-interest/hermes-oi.ts.",
  },
};

export default adapter;
