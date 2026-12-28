import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// https://docs.clink.family/dev/contracts/
const CLINK = '0x7dC7aA238e7C7dbB160f5665e33c909AccCA1B0D';
const V3_LOCKER = '0x72C44d8cF708B603809894abAFbDdDDC524B1C3D';
const V4_LOCKER = '0xCe27b9e26Ca4B81FF8700645ef23e9eCa77fEC8B';
const CURVE = '0xCD93D46DDD3F8dCa6ae2d4Fb09e96424E1F6C5aa';
const TAX_DESK = '0x47A4c0F19ff976EA3dFDfFB0B17254806272dBCb';
const FROM_BLOCK = 26716665;

const V4_POOL_MANAGER = '0x000000000004444c5dc75cB358380D2e3dE08A90';
const V3_FACTORY = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
const V3_POSITIONS = '0xC36442b4a4522E871399CD717aBDD847Ab11FE88';

const ABI = {
  positionLocked: 'event PositionLocked(address indexed token, uint256 indexed positionId, address quoteToken, address indexed creatorFeeRecipient, uint16 protocolFeeBps)',
  v4Swap: 'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)',
  v3Swap: 'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)',
  curveTrade: 'event CurveTrade(address indexed token, address indexed trader, address indexed recipient, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 fee, uint256 reserve, uint256 sold)',
  curveListed: 'event CurveListed(address indexed token, address indexed pair, address indexed caller, uint256 quoteAmount, uint256 tokenAmount, uint256 tokensBurned, uint256 liquidityBurned, uint256 callerPaid, uint256 protocolPaid)',
  taxShared: 'event TaxShared(address indexed token, address indexed quoteToken, uint256 sold, uint256 quoteAmount, uint256 creatorQuoteAmount, uint256 holdersQuoteAmount, uint256 protocolQuoteAmount, uint256 buybackQuoteAmount, uint256 burned, uint256 liquidityTokens, uint256 liquidityQuote)',
  poolKeyOf: 'function poolKeyOf(address token) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))',
  buybackOf: 'function buybackOf(address token) view returns (address to, uint16 feeBps)',
  curveOf: 'function curveOf(address token) view returns ((address quoteToken, uint8 phase, uint40 launchedAt, uint40 closedAt, uint128 reserve, uint128 fees, uint128 target, uint128 virtualQuote, uint128 sold, uint16 feeBps, uint16 listingFeeBps, uint16 protocolFeeBps, uint16 buybackFeeBps, address creatorFeeRecipient, uint96 targetEth, address buyback))',
  positions: 'function positions(uint256) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)',
  getPool: 'function getPool(address, address, uint24) view returns (address)',
  slot0: 'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
};

const V4_SWAP_TOPIC = ethers.id('Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)');
const DYNAMIC_FEE = 0x800000; // set in a pool key whose fee comes from its hook
const PIPS = 1e6;
const BPS = 1e4;

const LABELS = {
  LISTING: 'Listing Fees',
  TAX: 'Tax Service Fees',
  CREATORS: 'Trading Fees To Creators',
  BURNED_COINS: 'Trading Fees Burned For Coin Holders',
  LISTING_CALLER: 'Listing Fees To Caller',
  TRADING_TREASURY: 'Trading Fees To Treasury',
  LISTING_TREASURY: 'Listing Fees To Treasury',
  TAX_TREASURY: 'Tax Service Fees To Treasury',
  TRADING_BUYBACK: 'Trading Fees To CLINK Burners',
  TAX_BUYBACK: 'Tax Service Fees To CLINK Burners',
  CLINK_BURN: 'CLINK Trading Fees Burned',
};

type Launch = { token: string; quote: string; positionId: string; protocolBps: number; buybackBps: number };

const fetch = async (options: FetchOptions) => {
  const { api, createBalances, getLogs } = options;
  const dailyVolume = createBalances();
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const toProtocol = (quote: string, amount: number, label: string) => {
    dailyRevenue.add(quote, amount, label);
    dailyProtocolRevenue.add(quote, amount, label);
  };
  const toHolders = (quote: string, amount: number, label: string) => {
    dailyRevenue.add(quote, amount, label);
    dailyHoldersRevenue.add(quote, amount, label);
  };
  /** A trading fee paid in the pair asset: the creator's part, the treasury's, and what is kept for whoever burns CLINK. */
  const shareTradingFee = (quote: string, fee: number, protocolBps: number, buybackBps: number) => {
    dailyFees.add(quote, fee, METRIC.TRADING_FEES);
    dailySupplySideRevenue.add(quote, fee * (BPS - protocolBps) / BPS, LABELS.CREATORS);
    toProtocol(quote, fee * (protocolBps - buybackBps) / BPS, LABELS.TRADING_TREASURY);
    toHolders(quote, fee * buybackBps / BPS, LABELS.TRADING_BUYBACK);
  };

  const getLaunches = async (locker: string): Promise<Launch[]> => {
    const locks = await getLogs({ target: locker, eventAbi: ABI.positionLocked, fromBlock: FROM_BLOCK, cacheInCloud: true });
    const buybacks = await api.multiCall({ target: locker, abi: ABI.buybackOf, calls: locks.map((i: any) => i.token) });
    return locks.map((i: any, n: number) => ({
      token: i.token, quote: i.quoteToken, positionId: i.positionId.toString(), protocolBps: Number(i.protocolFeeBps), buybackBps: Number(buybacks[n].feeBps),
    }));
  };

  /**
   * One swap in a launch's pool. The locked position is the launch's liquidity, and it earns the pool fee without Uniswap's own cut.
   * The fee is taken from what goes in: the pair asset on a buy, which is shared out, and the coin on a sell, which is burned.
   * Burned coins are counted at the price of that very swap, in the pair asset: few of them have a price elsewhere.
   */
  const addPoolSwap = (launch: Launch, quoteIn: number, quoteOut: number, poolFee: number, lpFee: number) => {
    if (quoteIn > 0) return shareTradingFee(launch.quote, quoteIn * lpFee, launch.protocolBps, launch.buybackBps);
    if (quoteOut <= 0 || poolFee >= 1) return;
    const burned = quoteOut * lpFee / (1 - poolFee);
    dailyFees.add(launch.quote, burned, METRIC.TRADING_FEES);
    if (launch.token.toLowerCase() === CLINK.toLowerCase()) toHolders(launch.quote, burned, LABELS.CLINK_BURN);
    else dailySupplySideRevenue.add(launch.quote, burned, LABELS.BURNED_COINS);
  };

  // direct launches on Uniswap V4
  const v4Launches = await getLaunches(V4_LOCKER);
  if (v4Launches.length) {
    const keys = await api.multiCall({ target: V4_LOCKER, abi: ABI.poolKeyOf, calls: v4Launches.map((i) => i.token) });
    const pools: Record<string, { launch: Launch; key: any }> = {};
    keys.forEach((key: any, i: number) => {
      const id = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
        ['address', 'address', 'uint24', 'int24', 'address'], [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
      pools[id] = { launch: v4Launches[i], key };
    });
    const swaps = await getLogs({ target: V4_POOL_MANAGER, eventAbi: ABI.v4Swap, topics: [V4_SWAP_TOPIC, Object.keys(pools)] as any });
    swaps.forEach((swap: any) => {
      const { launch, key } = pools[swap.id.toLowerCase()];
      // from the trader's side: below zero is paid in, above zero is taken out
      const quoteDelta = Number(launch.quote.toLowerCase() === key.currency0.toLowerCase() ? swap.amount0 : swap.amount1);
      const poolFee = Number(swap.fee) / PIPS;
      // The event has Uniswap's cut and the pool fee as one figure, the key has the pool fee alone. Anti-snipe pools
      // have their fee from the hook, and Uniswap takes nothing there. poolFee = cut + fee - cut * fee
      const keyFee = Number(key.fee);
      const uniswapCut = keyFee === DYNAMIC_FEE ? 0 : (poolFee - keyFee / PIPS) / (1 - keyFee / PIPS);
      addPoolSwap(launch, -quoteDelta, quoteDelta, poolFee, poolFee - uniswapCut);
    });
  }

  // direct launches on Uniswap V3
  const v3Launches = await getLaunches(V3_LOCKER);
  if (v3Launches.length) {
    const positions = await api.multiCall({ target: V3_POSITIONS, abi: ABI.positions, calls: v3Launches.map((i) => i.positionId) });
    const pools: string[] = await api.multiCall({ target: V3_FACTORY, abi: ABI.getPool, calls: positions.map((i: any) => ({ params: [i.token0, i.token1, i.fee] })) });
    const slots = await api.multiCall({ abi: ABI.slot0, calls: pools });
    const swaps = await getLogs({ targets: pools, eventAbi: ABI.v3Swap, flatten: false });
    swaps.forEach((logs: any[], i: number) => {
      const launch = v3Launches[i];
      const quoteIs0 = positions[i].token0.toLowerCase() === launch.quote.toLowerCase();
      const poolFee = Number(positions[i].fee) / PIPS;
      const feeProtocol = Number(slots[i].feeProtocol); // Uniswap's cut is one part in N: N of token0 in the low four bits, of token1 above
      const lpFee = (feeIs0: boolean) => {
        const n = feeIs0 ? feeProtocol % 16 : feeProtocol >> 4;
        return n ? poolFee * (1 - 1 / n) : poolFee;
      };
      logs.forEach((swap: any) => {
        const quoteDelta = Number(quoteIs0 ? swap.amount0 : swap.amount1); // from the pool's side: above zero is paid in
        addPoolSwap(launch, quoteDelta, -quoteDelta, poolFee, lpFee(quoteDelta > 0 ? quoteIs0 : !quoteIs0));
      });
    });
  }

  // bonding curves, up to their listing on Uniswap V2
  const trades = await getLogs({ target: CURVE, eventAbi: ABI.curveTrade });
  const listings = await getLogs({ target: CURVE, eventAbi: ABI.curveListed });
  const curveTokens = [...new Set([...trades, ...listings].map((i: any) => i.token as string))];
  const curves = await api.multiCall({ target: CURVE, abi: ABI.curveOf, calls: curveTokens });
  const curveOf = Object.fromEntries(curveTokens.map((token, i) => [token, curves[i]]));
  trades.forEach((trade: any) => {
    const curve = curveOf[trade.token];
    // a buy is reported without its fee, a sell with it
    dailyVolume.add(curve.quoteToken, trade.isBuy ? trade.quoteAmount + trade.fee : trade.quoteAmount);
    shareTradingFee(curve.quoteToken, Number(trade.fee), Number(curve.protocolFeeBps), Number(curve.buybackFeeBps));
  });
  listings.forEach((listing: any) => {
    const quote = curveOf[listing.token].quoteToken;
    dailyFees.add(quote, listing.protocolPaid + listing.callerPaid, LABELS.LISTING);
    dailySupplySideRevenue.add(quote, listing.callerPaid, LABELS.LISTING_CALLER);
    toProtocol(quote, Number(listing.protocolPaid), LABELS.LISTING_TREASURY);
  });

  // a coin's own tax is not a fee of Clink's: only the part Clink keeps for handling it
  const taxes = await getLogs({ target: TAX_DESK, eventAbi: ABI.taxShared });
  taxes.forEach((tax: any) => {
    dailyFees.add(tax.quoteToken, tax.protocolQuoteAmount, LABELS.TAX);
    toProtocol(tax.quoteToken, Number(tax.protocolQuoteAmount - tax.buybackQuoteAmount), LABELS.TAX_TREASURY);
    toHolders(tax.quoteToken, Number(tax.buybackQuoteAmount), LABELS.TAX_BUYBACK);
  });

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const methodology = {
  Volume: 'Trades on Clink\'s own bonding curves. Trades in Uniswap pools are Uniswap\'s volume and are not counted.',
  Fees: 'Pool fees earned by the Uniswap V3 and V4 positions locked at launch (without Uniswap\'s own cut), fees on bonding curve trades and listings, and the part of a coin\'s tax Clink keeps for handling it.',
  Revenue: 'The part of the fees that goes to the treasury and to CLINK holders.',
  ProtocolRevenue: 'The part of the fees that goes to the treasury: half of Clink\'s 20% of a trading fee or a tax, and the listing fee.',
  HoldersRevenue: 'The other half of Clink\'s 20%, which a contract releases only to whoever burns CLINK, and the fee on every sell of CLINK, which is burned.',
  SupplySideRevenue: 'The creators\' part of the trading fees (80%), the fee on sells of other coins, which is burned, and what the caller of a listing is paid.',
};

const toTreasury = {
  [LABELS.TRADING_TREASURY]: 'Trading fees credited to the treasury.',
  [LABELS.LISTING_TREASURY]: 'Listing fees credited to the treasury.',
  [LABELS.TAX_TREASURY]: 'The treasury\'s half of what Clink keeps of a coin\'s tax.',
};
const toClinkHolders = {
  [LABELS.TRADING_BUYBACK]: 'Trading fees held by the buyback contract, which releases them only against a burn of CLINK.',
  [LABELS.TAX_BUYBACK]: 'The half of Clink\'s part of a coin\'s tax that the buyback contract holds.',
  [LABELS.CLINK_BURN]: 'The pool fee on sells of CLINK. It is taken in CLINK and burned, and counted at the price of the sell.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: 'Fees on trades in the pools of coins launched on Clink and on its bonding curves.',
    [LABELS.LISTING]: 'Taken from a curve\'s raise when the coin is listed on Uniswap V2.',
    [LABELS.TAX]: 'What Clink keeps of a coin\'s tax for collecting and sharing it out.',
  },
  Revenue: { ...toTreasury, ...toClinkHolders },
  ProtocolRevenue: toTreasury,
  HoldersRevenue: toClinkHolders,
  SupplySideRevenue: {
    [LABELS.CREATORS]: 'The creators\' part of the trading fees.',
    [LABELS.BURNED_COINS]: 'The pool fee on sells of coins other than CLINK. It is taken in the coin and burned, and counted at the price of the sell.',
    [LABELS.LISTING_CALLER]: 'Pays the gas of whoever lists a finished curve.',
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2026-12-26',
  methodology,
  breakdownMethodology,
};

export default adapter;
