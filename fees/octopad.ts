import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const WETH = ADDRESSES.ink.WETH;

// Launchpad factories, stocks() lists one pair contract (hook) per quote token.
// v1 curve sells emit the quote before the 1% fee, v2 pool sells emit it after the fee.
const FACTORIES = [
  { address: "0x5ceE8FBd2613dCd57721f38D1352271340325723", deployBlock: 64069685, sellIsNet: false },
  { address: "0x2acF749f19F153008fB91Fc282AE1f1D74DEeB9E", deployBlock: 64149897, sellIsNet: true },
];
// OctopadTrade, the terminal's router
const TERMINAL = "0xacA5307265308cf89834Dad29Ef72bd738308F0f";
// OCTO/WETH 1% Uniswap v3 pool (token1 = WETH), its only position is locked in OctoV3Pool 0x7d69b1B7AcB14E0e702EAbE0113a095efd491273
const OCTO_POOL = "0x751be6116B2279D4d6E8e449Da5b0Ce54296c166";
// Octopad's treasury contracts, newest first. Each splits the ETH it receives: shareBps of it buys OCTO for the airdrop
// wallet, the rest goes to the team. Before the first one existed, platform ETH went straight to the team.
const TREASURIES = [
  { address: "0x5FF3C207A5c1514c9738Cfc8f31c2b60dc8C3591", deployBlock: 64360226 }, // OctopadTreasury2
  { address: "0xf6B575Fa9562eA06B3D50133D1f1DF2E98941e9c", deployBlock: 64143164 }, // OctopadTreasury
];
// OCTO's original launch on the v1 ETH pair, its creator share is all set to buy back OCTO (buybackBps = 10000)
const OCTO_LAUNCH = { hook: "0xe2186c453e13c2f0560f70df9cdc35aea209e9bf", id: 2 };

const TRADE_FEE = 0.01; // FEE_BPS = 100 in the pair contracts, also the OCTO pool's fee tier
const PROTOCOL_SHARE = 0.7; // CREATOR_SHARE_BPS = 3000 in the pair contracts, PLATFORM_BPS = 7000 in OctoV3Pool
const LISTING_FEE = 0.05; // FILL_FEE_BPS = 500 in the pair contracts

const LABELS = {
  LAUNCH: "Launchpad Trading Fees",
  LAUNCH_PROTOCOL: "Launchpad Trading Fees To Protocol",
  LAUNCH_CREATORS: "Launchpad Trading Fees To Creators",
  LISTING: "Launchpad Listing Fees",
  LISTING_PROTOCOL: "Launchpad Listing Fees To Protocol",
  TERMINAL: "Terminal Trading Fees",
  TERMINAL_PROTOCOL: "Terminal Trading Fees To Protocol",
  OCTO_POOL: "OCTO Pool Swap Fees",
  OCTO_POOL_PROTOCOL: "OCTO Pool Swap Fees To Protocol",
  OCTO_POOL_AIRDROP: "OCTO Pool Swap Fees To Airdrops",
  TREASURY_AIRDROP: "Treasury OCTO Buys For Airdrops",
  OCTO_BUYBACK: "OCTO Buy Back And Burn",
  OCTO_BURN: "OCTO Fee Burn",
};

const abis = {
  stocks: "function stocks() view returns ((address hook, address token, uint96 minRaise, uint96 maxRaise, uint128 priceUsd, uint128 claimAmount, string symbol, string name, bool active, bool mock)[])",
  launches: "function launches(uint256 id) view returns ((address token, address creator, address meta, uint40 createdAt, uint16 creatorFeeSplitBps, bool finalized, uint16 buybackBps, uint16 holderBps, uint128 targetRaise, uint128 raised, uint128 saleSupply, uint128 sold, uint128 x, uint128 y, uint128 volume))",
  launchTraded: "event Traded(uint256 indexed launchId, address indexed trader, bool isBuy, uint256 tokens, uint256 quote)",
  launchFilled: "event LaunchFilled(uint256 indexed launchId, bytes32 poolId)",
  terminalTraded: "event Traded(address indexed trader, address indexed coin, bool buy, uint256 eth, uint256 coins, uint256 fee)",
  poolSwap: "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
};

const getTradeFee = (amount: number, isNet: boolean) => isNet ? amount * TRADE_FEE / (1 - TRADE_FEE) : amount * TRADE_FEE;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const addProtocolRevenue = (token: string, amount: number | string, label: string) => {
    dailyRevenue.add(token, amount, label);
    dailyProtocolRevenue.add(token, amount, label);
  };
  const addOctoBuyback = (token: string, amount: number, label = LABELS.OCTO_BUYBACK) => {
    dailyRevenue.add(token, amount, label);
    dailyHoldersRevenue.add(token, amount, label);
  };

  const [fromBlock, toBlock] = await Promise.all([options.getFromBlock(), options.getToBlock()]);
  // logs with their block, so each fee is split at the treasury share in force when it was paid
  const withBlock = (log: any) => ({ ...log.args, blockNumber: Number(log.blockNumber) });

  const factories = FACTORIES.filter(({ deployBlock }) => toBlock >= deployBlock);
  const stocks = await options.api.multiCall({ abi: abis.stocks, calls: factories.map(({ address }) => address) });
  const pairs = stocks.flatMap((list: any[], i: number) => list.map(({ hook, token }) => ({ hook, token, sellIsNet: factories[i].sellIsNet })));
  const targets = pairs.map(({ hook }) => hook);

  const [tradeLogs, filledLogs, terminalLogs, swapLogs] = await Promise.all([
    targets.length ? options.getLogs({ targets, eventAbi: abis.launchTraded, flatten: false, onlyArgs: false }) : [],
    targets.length ? options.getLogs({ targets, eventAbi: abis.launchFilled, flatten: false, onlyArgs: false }) : [],
    options.getLogs({ target: TERMINAL, eventAbi: abis.terminalTraded, onlyArgs: false }),
    options.getLogs({ target: OCTO_POOL, eventAbi: abis.poolSwap, onlyArgs: false }),
  ]);
  const trades = tradeLogs.map((logs: any[]) => logs.map(withBlock));
  const filled = filledLogs.flatMap((logs: any[], i: number) => logs.map((log: any) => ({ ...pairs[i], ...withBlock(log) })));
  const terminalTrades = terminalLogs.map(withBlock);
  const swaps = swapLogs.map(withBlock);

  // ETH that reaches the treasury: its OCTO-buying share (shareBps) goes to users through airdrops, the rest to the team.
  // The share is read at the window's two ends; only when the treasury or its share changed inside the window is it read
  // again at the block of each fee.
  const treasuryAt = (block: number) => TREASURIES.find(({ deployBlock }) => block >= deployBlock);
  const readShare = async (block: number) => {
    const treasury = treasuryAt(block);
    if (!treasury) return 0;
    return Number(await options.api.call({ target: treasury.address, abi: "uint16:shareBps", block }));
  };
  const [startShare, endShare] = await Promise.all([readShare(fromBlock), readShare(toBlock)]);
  const shares: Record<number, number> = {};
  const changed = treasuryAt(fromBlock) !== treasuryAt(toBlock) || startShare !== endShare;
  if (changed) {
    const blocks = [...new Set([...trades.flat(), ...filled, ...terminalTrades, ...swaps].map(({ blockNumber }) => blockNumber))];
    const values = await Promise.all(blocks.map(readShare));
    blocks.forEach((block, i) => { shares[block] = values[i]; });
  }
  // amounts that arrive exact (bigint) are split in integer math, so the two parts add up to the fee to the wei
  const addTreasuryRevenue = (token: string, amount: number | bigint, label: string, block: number) => {
    const shareBps = token.toLowerCase() !== WETH.toLowerCase() ? 0 : changed ? shares[block] : endShare;
    let toAirdrops: number | string, toTeam: number | string;
    if (typeof amount === "bigint") {
      const part = amount * BigInt(shareBps) / 10000n;
      [toAirdrops, toTeam] = [part.toString(), (amount - part).toString()];
    } else {
      toAirdrops = amount * shareBps / 10000;
      toTeam = amount - toAirdrops;
    }
    addProtocolRevenue(token, toTeam, label);
    if (shareBps) dailySupplySideRevenue.add(token, toAirdrops, LABELS.TREASURY_AIRDROP);
  };

  trades.forEach((logs: any[], i: number) => {
    const { hook, token, sellIsNet } = pairs[i];
    logs.forEach((log) => {
      const fee = getTradeFee(Number(log.quote), !log.isBuy && sellIsNet);
      const creatorFee = fee * (1 - PROTOCOL_SHARE);
      const isOcto = hook.toLowerCase() === OCTO_LAUNCH.hook && Number(log.launchId) === OCTO_LAUNCH.id;

      dailyFees.add(token, fee, LABELS.LAUNCH);
      addTreasuryRevenue(token, fee * PROTOCOL_SHARE, LABELS.LAUNCH_PROTOCOL, log.blockNumber);
      if (isOcto) addOctoBuyback(token, creatorFee);
      else dailySupplySideRevenue.add(token, creatorFee, LABELS.LAUNCH_CREATORS);
    });
  });

  const launches = await options.api.multiCall({ abi: abis.launches, calls: filled.map(({ hook, launchId }: any) => ({ target: hook, params: [launchId.toString()] })) });
  launches.forEach(({ targetRaise }: any, i: number) => {
    const fee = Number(targetRaise) * LISTING_FEE;
    dailyFees.add(filled[i].token, fee, LABELS.LISTING);
    addTreasuryRevenue(filled[i].token, fee, LABELS.LISTING_PROTOCOL, filled[i].blockNumber);
  });

  terminalTrades.forEach((log: any) => {
    dailyFees.add(WETH, log.fee, LABELS.TERMINAL);
    addTreasuryRevenue(WETH, BigInt(log.fee), LABELS.TERMINAL_PROTOCOL, log.blockNumber);
  });

  // A buy pays its fee in ETH: 30% buys OCTO and burns it, 70% goes to the treasury. A sell pays its fee in OCTO (valued
  // here at the swap's ETH side): 30% is burned, 70% goes to the airdrop wallet. Both are collected by OctoV3Pool.
  swaps.forEach((log: any) => {
    const wethIn = Number(log.amount1);
    const fee = getTradeFee(Math.abs(wethIn), wethIn < 0);
    dailyFees.add(WETH, fee, LABELS.OCTO_POOL);
    if (wethIn > 0) {
      addTreasuryRevenue(WETH, fee * PROTOCOL_SHARE, LABELS.OCTO_POOL_PROTOCOL, log.blockNumber);
      addOctoBuyback(WETH, fee * (1 - PROTOCOL_SHARE));
    } else {
      dailySupplySideRevenue.add(WETH, fee * PROTOCOL_SHARE, LABELS.OCTO_POOL_AIRDROP);
      addOctoBuyback(WETH, fee * (1 - PROTOCOL_SHARE), LABELS.OCTO_BURN);
    }
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "1% of every launchpad trade, 5% of the raise when a launch fills its curve, 0.5% of every trade made through Octopad's terminal, and the 1% swap fees of OCTO's Uniswap v3 pool, whose liquidity Octopad owns and has locked.",
  Revenue: "Fees that go to Octopad's team or to OCTO holders through buyback and burn. Not counted: the creator side of launchpad fees (except on OCTO's own launch, whose creator share buys back and burns OCTO), and the OCTO that goes to users through airdrops.",
  ProtocolRevenue: "The ETH Octopad's team keeps: platform fees (70% of launchpad trading fees, listing and terminal fees, 70% of the ETH fees of OCTO's pool) minus the treasury's share that buys OCTO for airdrops (25% today).",
  SupplySideRevenue: "30% of launchpad trading fees to each coin's creator side (OCTO's own launch excepted, see holders revenue); 70% of the OCTO fees of OCTO's pool and the OCTO the treasury buys, both held in Octopad's public airdrop wallet (0xACd69c337D00446cAd3414E4D039683E96B0f162) and given out to users in airdrops.",
  HoldersRevenue: "OCTO bought back and burned with 30% of the ETH fees of OCTO's pool and 30% of OCTO's launchpad fees, and 30% of the OCTO fees of OCTO's pool, burned.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.LAUNCH]: "1% of the quote token (WETH or a tokenized stock) of every buy and sell on Octopad's launchpad pairs.",
    [LABELS.LISTING]: "5% of the raise, taken when a launch fills its curve.",
    [LABELS.TERMINAL]: "0.5% of the ETH side of every trade made through Octopad's terminal.",
    [LABELS.OCTO_POOL]: "1% of every swap in the OCTO/WETH Uniswap v3 pool, valued at the swap's WETH side: buys pay it in ETH, sells pay it in OCTO.",
  },
  Revenue: {
    [LABELS.LAUNCH_PROTOCOL]: "70% of launchpad trading fees, to Octopad's treasury, minus its share that buys OCTO for airdrops.",
    [LABELS.LISTING_PROTOCOL]: "All listing fees, to Octopad's treasury, minus its share that buys OCTO for airdrops.",
    [LABELS.TERMINAL_PROTOCOL]: "All terminal fees, to Octopad's treasury, minus its share that buys OCTO for airdrops.",
    [LABELS.OCTO_POOL_PROTOCOL]: "70% of the ETH fees of OCTO's pool, to Octopad's treasury, minus the treasury's share that buys OCTO for airdrops.",
    [LABELS.OCTO_BUYBACK]: "30% of the ETH fees of OCTO's pool and of OCTO's launchpad trading fees, used to buy back and burn OCTO.",
    [LABELS.OCTO_BURN]: "30% of the OCTO fees of OCTO's pool, burned when collected.",
  },
  ProtocolRevenue: {
    [LABELS.LAUNCH_PROTOCOL]: "70% of launchpad trading fees, to Octopad's treasury, minus its share that buys OCTO for airdrops.",
    [LABELS.LISTING_PROTOCOL]: "All listing fees, to Octopad's treasury, minus its share that buys OCTO for airdrops.",
    [LABELS.TERMINAL_PROTOCOL]: "All terminal fees, to Octopad's treasury, minus its share that buys OCTO for airdrops.",
    [LABELS.OCTO_POOL_PROTOCOL]: "70% of the ETH fees of OCTO's pool, to Octopad's treasury, minus the treasury's share that buys OCTO for airdrops.",
  },
  SupplySideRevenue: {
    [LABELS.LAUNCH_CREATORS]: "30% of launchpad trading fees, to each coin's creator side, except OCTO's own launch, whose creator share buys back and burns OCTO.",
    [LABELS.OCTO_POOL_AIRDROP]: "70% of the OCTO fees of OCTO's pool, sent to Octopad's public airdrop wallet and given out to users in airdrops.",
    [LABELS.TREASURY_AIRDROP]: "The treasury's share of the ETH it receives (shareBps, 25% today), spent buying OCTO for the airdrop wallet.",
  },
  HoldersRevenue: {
    [LABELS.OCTO_BUYBACK]: "30% of the ETH fees of OCTO's pool and of OCTO's launchpad trading fees, used to buy back and burn OCTO.",
    [LABELS.OCTO_BURN]: "30% of the OCTO fees of OCTO's pool, burned when collected.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // v2 launches trade in Uniswap v4 pools and OCTO in a Uniswap v3 pool
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-18",
  methodology,
  breakdownMethodology,
};

export default adapter;
