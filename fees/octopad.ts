import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Octopad (https://octopad.trade): a meme token launchpad on Ink, plus a trading terminal for every coin on Ink.
// Contracts are verified on https://explorer.inkonchain.com

// Launchpad factories (v1 bonding curves, v2 Uniswap v4 hook pools). Each pairs launches with one quote token (WETH or
// a tokenized stock) and deploys one pair contract (hook) per quote token, listed by stocks().
const PADS = [
  "0x5ceE8FBd2613dCd57721f38D1352271340325723", // v1
  "0x2acF749f19F153008fB91Fc282AE1f1D74DEeB9E", // v2
];
// Blocks the factories were deployed at. A factory is only skipped for windows that end before it existed; once it is
// deployed, a failed stocks() read throws instead of silently dropping its pairs from the window.
const PAD_BLOCKS = [64069685, 64149897];
// How each pad's Traded event reports the quote of a sell. v1 launches trade on a bonding curve, which records the
// gross quote before its 1% fee (Pairs.sell). v2 launches trade in a Uniswap v4 pool from the first block, and the
// hook's afterSwap records what the seller received, after the 1% pool fee; on buys both record the gross quote paid.
const SELL_IS_NET = [false, true];
// OctopadTrade: the terminal's router for any coin on Ink. 0.5% of the ETH side of each trade goes to Octopad's treasury.
const TRADE = "0xacA5307265308cf89834Dad29Ef72bd738308F0f";
// OctoV3Pool: holds the locked Uniswap v3 liquidity of OCTO (Octopad's own token) and splits the pool's fees.
const OCTO_LOCK = "0x7d69b1B7AcB14E0e702EAbE0113a095efd491273";
const OCTO = "0x367bfCdB81580D338da4460c2E4C8A67E388A722";
const WETH = "0x4200000000000000000000000000000000000006";

// Every launchpad trade pays 1% (FEE_BPS = 100 in both pair contracts; v2's launch tax on buys in a coin's first seconds
// goes to that coin's buyback pool and is left out here): 70% to the platform, 30% to the coin's creator
// side (paid to the creator, or used for that coin's buyback and holder rewards, as the creator chose at launch).
const LAUNCH_FEE = 0.01;
const PLATFORM_SHARE = 0.7;

const LABELS = {
  LAUNCH: "Launchpad Trading Fees",
  LAUNCH_PROTOCOL: "Launchpad Trading Fees To Protocol",
  LAUNCH_CREATORS: "Launchpad Trading Fees To Creators",
  TERMINAL: "Terminal Trading Fees",
  TERMINAL_PROTOCOL: "Terminal Trading Fees To Protocol",
  OCTO_POOL: "OCTO Pool Swap Fees",
  OCTO_POOL_PROTOCOL: "OCTO Pool Swap Fees To Protocol",
  OCTO_BUYBACK: "OCTO Buy Back And Burn",
  OCTO_BURN: "OCTO Fee Burn",
};

const abis = {
  stocks: "function stocks() view returns ((address hook, address token, uint96 minRaise, uint96 maxRaise, uint128 priceUsd, uint128 claimAmount, string symbol, string name, bool active, bool mock)[])",
  launchTraded: "event Traded(uint256 indexed launchId, address indexed trader, bool isBuy, uint256 tokens, uint256 quote)",
  terminalTraded: "event Traded(address indexed trader, address indexed coin, bool buy, uint256 eth, uint256 coins, uint256 fee)",
  collected: "event Collected(address indexed by, uint256 eth, uint256 octo, uint256 toTreasury, uint256 setAside, uint256 burned, uint256 toVault)",
  boughtBack: "event BoughtBack(address indexed by, uint256 eth, uint256 octo)",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  // launchpad: 1% of the quote side of every trade on each pair contract
  const toBlock = await options.getToBlock();
  const live = PADS.map((_, i) => i).filter((i) => toBlock >= PAD_BLOCKS[i]);
  const lists = live.length ? await options.api.multiCall({ abi: abis.stocks, calls: live.map((i) => PADS[i]) }) : [];
  const stocks = lists.flatMap((list: any, j: number) => list.map((s: any) => ({ ...s, sellIsNet: SELL_IS_NET[live[j]] })));
  const hooks = stocks.map((s: any) => s.hook);
  const launchLogs = hooks.length ? await options.getLogs({ targets: hooks, eventAbi: abis.launchTraded, flatten: false }) : [];
  launchLogs.forEach((logs: any[], i: number) => {
    const { token: quote, sellIsNet } = stocks[i];
    logs.forEach((log: any) => {
      // a net sell quote is (1 - fee) of the gross, so the fee is quote * fee / (1 - fee)
      const fee = !log.isBuy && sellIsNet ? Number(log.quote) * LAUNCH_FEE / (1 - LAUNCH_FEE) : Number(log.quote) * LAUNCH_FEE;
      dailyFees.add(quote, fee, LABELS.LAUNCH);
      dailyRevenue.add(quote, fee * PLATFORM_SHARE, LABELS.LAUNCH_PROTOCOL);
      dailyProtocolRevenue.add(quote, fee * PLATFORM_SHARE, LABELS.LAUNCH_PROTOCOL);
      dailySupplySideRevenue.add(quote, fee * (1 - PLATFORM_SHARE), LABELS.LAUNCH_CREATORS);
    });
  });

  // terminal: the fee each trade paid to the treasury, in ETH
  const terminalLogs = await options.getLogs({ target: TRADE, eventAbi: abis.terminalTraded });
  terminalLogs.forEach((log: any) => {
    dailyFees.add(WETH, log.fee, LABELS.TERMINAL);
    dailyRevenue.add(WETH, log.fee, LABELS.TERMINAL_PROTOCOL);
    dailyProtocolRevenue.add(WETH, log.fee, LABELS.TERMINAL_PROTOCOL);
  });

  // OCTO pool: Octopad owns the pool's only liquidity position, so its 1% swap fees are Octopad's. Fees are counted when
  // anyone calls OctoV3Pool.collect(), which pulls everything the position earned since the last call and emits Collected;
  // a swap's fee shows up on the day it is collected, not the day of the swap. collect() splits the ETH fees 70% to the
  // treasury and 30% into the contract's buyback pool, and the OCTO fees 70% to the airdrop vault and 30% burned at once.
  const collectLogs = await options.getLogs({ target: OCTO_LOCK, eventAbi: abis.collected });
  collectLogs.forEach((log: any) => {
    dailyFees.add(WETH, log.eth, LABELS.OCTO_POOL);
    dailyFees.add(OCTO, log.octo, LABELS.OCTO_POOL);
    dailyRevenue.add(WETH, log.toTreasury, LABELS.OCTO_POOL_PROTOCOL);
    dailyRevenue.add(OCTO, log.toVault, LABELS.OCTO_POOL_PROTOCOL);
    dailyProtocolRevenue.add(WETH, log.toTreasury, LABELS.OCTO_POOL_PROTOCOL);
    dailyProtocolRevenue.add(OCTO, log.toVault, LABELS.OCTO_POOL_PROTOCOL);
    dailyRevenue.add(WETH, log.setAside, LABELS.OCTO_BUYBACK);
    dailyRevenue.add(OCTO, log.burned, LABELS.OCTO_BURN);
    dailyHoldersRevenue.add(OCTO, log.burned, LABELS.OCTO_BURN);
  });

  // The ETH set aside is revenue when collected (above), so fees = revenue + supply side in every window. collect() only
  // reserves it: it is spent later, a capped piece at a time, buying OCTO into the dead address. Each piece emits
  // BoughtBack, and holders revenue counts that ETH on the day it is actually spent.
  const buybackLogs = await options.getLogs({ target: OCTO_LOCK, eventAbi: abis.boughtBack });
  buybackLogs.forEach((log: any) => {
    dailyHoldersRevenue.add(WETH, log.eth, LABELS.OCTO_BUYBACK);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "1% of every launchpad trade, the 0.5% terminal fee on trades of any Ink coin made through Octopad, and the 1% swap fees of OCTO's Uniswap v3 pool, whose only liquidity position Octopad owns and has locked.",
  Revenue: "70% of launchpad fees, all terminal fees, 70% of the OCTO pool's ETH fees and all of its OCTO fees, plus the 30% of its ETH fees set aside to buy OCTO back, all counted when the fees are collected.",
  ProtocolRevenue: "70% of launchpad fees, all terminal fees, 70% of the OCTO pool's ETH fees (to the treasury) and 70% of its OCTO fees (to the airdrop vault).",
  SupplySideRevenue: "30% of launchpad fees, to each coin's creator side (the creator, or that coin's own buyback and holder rewards).",
  HoldersRevenue: "ETH the OCTO pool spends buying OCTO back into the dead address (from 30% of its ETH fees, counted when the buyback executes), and 30% of its OCTO fees, burned when collected.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.LAUNCH]: "1% of the quote token (WETH or a tokenized stock) of every buy and sell on Octopad's launchpad pair contracts.",
    [LABELS.TERMINAL]: "0.5% of the ETH side of every trade made through OctopadTrade, Octopad's terminal router for any coin on Ink.",
    [LABELS.OCTO_POOL]: "1% swap fees of the OCTO/WETH Uniswap v3 pool, counted when OctoV3Pool, which owns the pool's locked position, collects them (Collected event).",
  },
  Revenue: {
    [LABELS.LAUNCH_PROTOCOL]: "70% of launchpad trading fees, to Octopad's treasury.",
    [LABELS.TERMINAL_PROTOCOL]: "All terminal fees, to Octopad's treasury.",
    [LABELS.OCTO_POOL_PROTOCOL]: "70% of the OCTO pool's ETH fees to the treasury and 70% of its OCTO fees to the airdrop vault.",
    [LABELS.OCTO_BUYBACK]: "30% of the OCTO pool's ETH fees, set aside in OctoV3Pool's buyback pool when collected, to buy OCTO back into the dead address.",
    [LABELS.OCTO_BURN]: "30% of the OCTO pool's OCTO fees, sent to the dead address when collected.",
  },
  ProtocolRevenue: {
    [LABELS.LAUNCH_PROTOCOL]: "70% of launchpad trading fees, to Octopad's treasury.",
    [LABELS.TERMINAL_PROTOCOL]: "All terminal fees, to Octopad's treasury.",
    [LABELS.OCTO_POOL_PROTOCOL]: "70% of the OCTO pool's ETH fees to the treasury and 70% of its OCTO fees to the airdrop vault.",
  },
  SupplySideRevenue: {
    [LABELS.LAUNCH_CREATORS]: "30% of launchpad trading fees, to each coin's creator side.",
  },
  HoldersRevenue: {
    [LABELS.OCTO_BUYBACK]: "ETH spent buying OCTO back into the dead address, counted per executed buyback (BoughtBack event).",
    [LABELS.OCTO_BURN]: "30% of the OCTO pool's OCTO fees, sent to the dead address when collected.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-18",
  methodology,
  breakdownMethodology,
};

export default adapter;
