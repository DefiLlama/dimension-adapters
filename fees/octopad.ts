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
// OCTO's original launch on the v1 ETH pair, its creator share is all set to buy back OCTO (buybackBps = 10000)
const OCTO_LAUNCH = { hook: "0xe2186c453e13c2f0560f70df9cdc35aea209e9bf", id: 2 };

const TRADE_FEE = 0.01; // FEE_BPS = 100 in the pair contracts, also the OCTO pool's fee tier
const PROTOCOL_SHARE = 0.7; // CREATOR_SHARE_BPS = 3000 in the pair contracts, PLATFORM_BPS = 7000 in OctoV3Pool
const LISTING_FEE = 0.05; // FILL_FEE_BPS = 500 in the pair contracts
// Share of the ETH received by OctopadTreasury2 (0x5FF3C207A5c1514c9738Cfc8f31c2b60dc8C3591, deployed at startBlock) that Octopad
// spends on stocks for OCTO holders. Set by the team, not by a contract: https://octopad.trade/llms-full.txt
const STOCK_DROP = { share: 0.25, startBlock: 64360226 };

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
  OCTO_BUYBACK: "OCTO Buy Back And Burn",
  OCTO_BURN: "OCTO Fee Burn",
  STOCK_DROP: "Stock Drops To OCTO Holders",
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

  const toBlock = await options.getToBlock();

  const addProtocolRevenue = (token: string, amount: number, label: string) => {
    dailyRevenue.add(token, amount, label);
    dailyProtocolRevenue.add(token, amount, label);
  };
  const addHoldersRevenue = (token: string, amount: number, label: string) => {
    dailyRevenue.add(token, amount, label);
    dailyHoldersRevenue.add(token, amount, label);
  };
  const addTreasuryRevenue = (token: string, amount: number, label: string) => {
    const hasStockDrop = token === WETH && toBlock >= STOCK_DROP.startBlock;
    const stockDrop = hasStockDrop ? amount * STOCK_DROP.share : 0;
    addProtocolRevenue(token, amount - stockDrop, label);
    if (hasStockDrop) addHoldersRevenue(token, stockDrop, LABELS.STOCK_DROP);
  };

  const factories = FACTORIES.filter(({ deployBlock }) => toBlock >= deployBlock);
  const stocks = await options.api.multiCall({ abi: abis.stocks, calls: factories.map(({ address }) => address) });
  const pairs = stocks.flatMap((list: any[], i: number) => list.map(({ hook, token }) => ({ hook, token, sellIsNet: factories[i].sellIsNet })));

  if (pairs.length) {
    const targets = pairs.map(({ hook }) => hook);
    const tradeLogs = await options.getLogs({ targets, eventAbi: abis.launchTraded, flatten: false });
    tradeLogs.forEach((logs: any[], i: number) => {
      const { hook, token, sellIsNet } = pairs[i];
      logs.forEach((log) => {
        const fee = getTradeFee(Number(log.quote), !log.isBuy && sellIsNet);
        const creatorFee = fee * (1 - PROTOCOL_SHARE);
        const isOcto = hook.toLowerCase() === OCTO_LAUNCH.hook && Number(log.launchId) === OCTO_LAUNCH.id;

        dailyFees.add(token, fee, LABELS.LAUNCH);
        addTreasuryRevenue(token, fee * PROTOCOL_SHARE, LABELS.LAUNCH_PROTOCOL);
        if (isOcto) addHoldersRevenue(token, creatorFee, LABELS.OCTO_BUYBACK);
        else dailySupplySideRevenue.add(token, creatorFee, LABELS.LAUNCH_CREATORS);
      });
    });

    const filledLogs = await options.getLogs({ targets, eventAbi: abis.launchFilled, flatten: false });
    const filled = filledLogs.flatMap((logs: any[], i: number) => logs.map(({ launchId }) => ({ ...pairs[i], launchId })));
    const launches = await options.api.multiCall({ abi: abis.launches, calls: filled.map(({ hook, launchId }: any) => ({ target: hook, params: [launchId.toString()] })) });
    launches.forEach(({ targetRaise }: any, i: number) => {
      const fee = Number(targetRaise) * LISTING_FEE;
      dailyFees.add(filled[i].token, fee, LABELS.LISTING);
      addTreasuryRevenue(filled[i].token, fee, LABELS.LISTING_PROTOCOL);
    });
  }

  const terminalLogs = await options.getLogs({ target: TERMINAL, eventAbi: abis.terminalTraded });
  terminalLogs.forEach((log: any) => {
    dailyFees.add(WETH, log.fee, LABELS.TERMINAL);
    addTreasuryRevenue(WETH, Number(log.fee), LABELS.TERMINAL_PROTOCOL);
  });

  const swapLogs = await options.getLogs({ target: OCTO_POOL, eventAbi: abis.poolSwap });
  swapLogs.forEach((log: any) => {
    const wethIn = Number(log.amount1);
    const isSell = wethIn < 0;
    const fee = getTradeFee(Math.abs(wethIn), isSell);
    dailyFees.add(WETH, fee, LABELS.OCTO_POOL);
    // sells pay the fee in OCTO: 30% is burned directly and 70% goes to Octopad's airdrop wallet, not to the treasury
    if (isSell) {
      addProtocolRevenue(WETH, fee * PROTOCOL_SHARE, LABELS.OCTO_POOL_PROTOCOL);
      addHoldersRevenue(WETH, fee * (1 - PROTOCOL_SHARE), LABELS.OCTO_BURN);
    } else {
      addTreasuryRevenue(WETH, fee * PROTOCOL_SHARE, LABELS.OCTO_POOL_PROTOCOL);
      addHoldersRevenue(WETH, fee * (1 - PROTOCOL_SHARE), LABELS.OCTO_BUYBACK);
    }
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "1% of every launchpad trade, 5% of the raise when a launch fills its curve, 0.5% of every trade made through Octopad's terminal, and the 1% swap fees of OCTO's Uniswap v3 pool, whose liquidity Octopad owns and has locked.",
  Revenue: "All fees except the 30% of launchpad trading fees that goes to the creator side of coins other than OCTO.",
  ProtocolRevenue: "70% of launchpad trading fees and OCTO pool swap fees, and all listing and terminal fees, minus the 25% of the ETH received that buys tokenized stocks for OCTO holders since 21 December 2026. Includes the OCTO that Octopad holds for a future airdrop, until it is paid out to users.",
  SupplySideRevenue: "30% of launchpad trading fees, to each coin's creator side (the creator, or that coin's own buyback and holder rewards).",
  HoldersRevenue: "30% of OCTO's launchpad trading fees and pool swap fees. ETH fees buy back and burn OCTO, and fees paid in OCTO are burned directly. Since 21 December 2026 also 25% of the ETH Octopad's treasury receives, spent on tokenized stocks given to OCTO holders every week.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.LAUNCH]: "1% of the quote token (WETH or a tokenized stock) of every buy and sell on Octopad's launchpad pairs.",
    [LABELS.LISTING]: "5% of the raise, taken when a launch fills its curve.",
    [LABELS.TERMINAL]: "0.5% of the ETH side of every trade made through Octopad's terminal.",
    [LABELS.OCTO_POOL]: "1% of every swap in the OCTO/WETH Uniswap v3 pool, valued at the swap's WETH side. Buys pay it in ETH, sells in OCTO.",
  },
  Revenue: {
    [LABELS.LAUNCH_PROTOCOL]: "70% of launchpad trading fees, to Octopad's treasury, minus the 25% of ETH fees spent on stocks for OCTO holders.",
    [LABELS.LISTING_PROTOCOL]: "Listing fees, to Octopad's treasury, minus the 25% of ETH fees spent on stocks for OCTO holders.",
    [LABELS.TERMINAL_PROTOCOL]: "Terminal fees, to Octopad's treasury, minus the 25% spent on stocks for OCTO holders.",
    [LABELS.OCTO_POOL_PROTOCOL]: "70% of OCTO pool swap fees: ETH from buys goes to Octopad's treasury, minus the 25% spent on stocks for OCTO holders, and OCTO from sells goes to the Octopad wallet that holds it for a future airdrop.",
    [LABELS.OCTO_BUYBACK]: "30% of OCTO's launchpad trading fees and of the ETH fees on OCTO pool buys, used to buy back and burn OCTO.",
    [LABELS.OCTO_BURN]: "30% of the OCTO fees on OCTO pool sells, burned when collected.",
    [LABELS.STOCK_DROP]: "25% of the ETH Octopad's treasury receives from launchpad, listing, terminal and OCTO pool fees, spent on tokenized stocks given to OCTO holders every week, by OCTO held. Counted when the fees are earned.",
  },
  ProtocolRevenue: {
    [LABELS.LAUNCH_PROTOCOL]: "70% of launchpad trading fees, to Octopad's treasury, minus the 25% of ETH fees spent on stocks for OCTO holders.",
    [LABELS.LISTING_PROTOCOL]: "Listing fees, to Octopad's treasury, minus the 25% of ETH fees spent on stocks for OCTO holders.",
    [LABELS.TERMINAL_PROTOCOL]: "Terminal fees, to Octopad's treasury, minus the 25% spent on stocks for OCTO holders.",
    [LABELS.OCTO_POOL_PROTOCOL]: "70% of OCTO pool swap fees: ETH from buys goes to Octopad's treasury, minus the 25% spent on stocks for OCTO holders, and OCTO from sells goes to the Octopad wallet that holds it for a future airdrop.",
  },
  SupplySideRevenue: {
    [LABELS.LAUNCH_CREATORS]: "30% of launchpad trading fees, to each coin's creator side.",
  },
  HoldersRevenue: {
    [LABELS.OCTO_BUYBACK]: "30% of OCTO's launchpad trading fees and of the ETH fees on OCTO pool buys, used to buy back and burn OCTO.",
    [LABELS.OCTO_BURN]: "30% of the OCTO fees on OCTO pool sells, burned when collected.",
    [LABELS.STOCK_DROP]: "25% of the ETH Octopad's treasury receives from launchpad, listing, terminal and OCTO pool fees, spent on tokenized stocks given to OCTO holders every week, by OCTO held. Counted when the fees are earned.",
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
