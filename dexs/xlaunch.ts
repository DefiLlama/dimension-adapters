import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Uniswap V3 on X Layer: factory and NonfungiblePositionManager
const UNI_V3_FACTORY = "0x4b2ab38dbf28d31d467aa8993f6c2585981d6804";
const POSITION_MANAGER = "0x315e413a11ab0df498ef83873012430ca36638ae";

// Instant pool launches: the whole supply goes into a Uniswap V3 pool and the position stays in one of these lockers
const LOCKERS = [
  "0xa5c6b1a1b76d3db979381faede0cdbd4e089e47b", // August 2026, first
  "0x16ee293b3e789c97249952fc6fe7dfe7eb04aeb0", // August 2026, second
  "0xc58dd05e7d1558fe02c713428cd83593b2754453", // since 27 December 2026
];

// Dividend token launches: a bonding curve first, then a Uniswap V2 pair
const DIVIDEND_FACTORIES = [
  "0x7ad1301917e17e2a64b7a6c5b2d7d0f7f7c2f5a6", // August 2026
  "0xfbe0491af7fcfd346d3220fc6eb3d5ad11a59781", // since 27 December 2026
];
const FROM_BLOCK = 67377408; // first XLaunch contracts, 8 August 2026

const POOL_FEE = 10000; // every launch pool is on Uniswap's 1% tier
const BPS = 10000n;

const ABI = {
  balanceOf: "function balanceOf(address) view returns (uint256)",
  tokenOfOwnerByIndex: "function tokenOfOwnerByIndex(address, uint256) view returns (uint256)",
  positionMeta: "function positionMeta(uint256) view returns (address creator, address meme, address pairToken, uint16 creatorShareBps)",
  getPool: "function getPool(address, address, uint24) view returns (address)",
  slot0: "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  protocolBps: "function protocolBps() view returns (uint16)",
};

const EVENTS = {
  swap: "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  launched: "event TokenLaunched(address indexed token, address indexed creator, address curve, address pairToken, address distributor, uint256 configId, uint256 initialBuy, uint256 boughtTokens)",
  bought: "event Bought(address indexed buyer, uint256 quoteIn, uint256 tokensOut, uint256 fee, uint256 tax)",
  sold: "event Sold(address indexed seller, uint256 tokensIn, uint256 quoteOut, uint256 fee, uint256 tax)",
  // emitted by a dividend token each time its tax is paid out, on the curve and after graduation
  fundsSplit: "event FundsSplit(uint256 toDividends, uint256 toCreator, uint256 toProtocol)",
};

const LABELS = {
  SWAP_FEES: METRIC.SWAP_FEES,
  CURVE_FEES: "Bonding Curve Fees",
  TAXES: "Dividend Token Taxes",
  SWAP_FEES_TO_PROTOCOL: "Token Swap Fees To Protocol",
  CURVE_FEES_TO_PROTOCOL: "Bonding Curve Fees To Protocol",
  TAXES_TO_PROTOCOL: "Dividend Token Taxes To Protocol",
  SWAP_FEES_TO_CREATORS: "Token Swap Fees To Creators",
  SWAP_FEES_BURNED: "Token Swap Fees Burned In Launched Tokens",
  SWAP_FEES_TO_UNISWAP: "Token Swap Fees To Uniswap",
  TAXES_TO_CREATORS: "Dividend Token Taxes To Creators",
  TAXES_TO_HOLDERS: "Dividend Token Taxes To Launched Token Holders",
};

type Pool = { pool: string; pairToken: string; pairIsToken0: boolean; creatorShare: bigint; feeProtocol: number };

// The lockers hold one position per launch and never let go of it, so they are the list of pools
async function getPools({ api }: FetchOptions): Promise<Pool[]> {
  const counts = await api.multiCall({ target: POSITION_MANAGER, abi: ABI.balanceOf, calls: LOCKERS });
  const owned = LOCKERS.flatMap((locker, i) => Array.from({ length: Number(counts[i]) }, (_, index) => ({ locker, index })));
  const ids = await api.multiCall({ target: POSITION_MANAGER, abi: ABI.tokenOfOwnerByIndex, calls: owned.map(({ locker, index }) => ({ params: [locker, index] })) });
  const metas = await api.multiCall({ abi: ABI.positionMeta, calls: owned.map(({ locker }, i) => ({ target: locker, params: [ids[i]] })) });
  // Anyone can send a position NFT to a locker, only the ones it registered at a launch have a creator
  const launches = metas.filter(({ creator }: any) => creator !== ADDRESSES.null);

  const pools = await api.multiCall({ target: UNI_V3_FACTORY, abi: ABI.getPool, calls: launches.map(({ meme, pairToken }: any) => ({ params: [meme, pairToken, POOL_FEE] })) });
  const slots = await api.multiCall({ abi: ABI.slot0, calls: pools });

  return launches.map(({ meme, pairToken, creatorShareBps }: any, i: number) => ({
    pool: pools[i],
    pairToken: pairToken.toLowerCase(),
    pairIsToken0: pairToken.toLowerCase() < meme.toLowerCase(),
    creatorShare: BigInt(creatorShareBps),
    feeProtocol: Number(slots[i].feeProtocol),
  }));
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const pools = await getPools(options);
  if (pools.length) {
    const swaps = await options.getLogs({ targets: pools.map(({ pool }) => pool), eventAbi: EVENTS.swap, flatten: false });
    swaps.forEach((logs: any[], i: number) => {
      const { pairToken, pairIsToken0, creatorShare, feeProtocol } = pools[i];
      logs.forEach(({ amount0, amount1 }) => {
        const pairAmount = BigInt(pairIsToken0 ? amount0 : amount1);
        const isBuy = pairAmount > 0n;
        const volume = isBuy ? pairAmount : -pairAmount;

        // A buy pays 1% of the pair token it puts in. A sale pays 1% of the launched token it puts in, so the pair token
        // it gets is for the other 99%, and the fee at the trade's own price is 1/99 of that
        const fee = isBuy ? volume / 100n : volume / 99n;
        // Uniswap's fee switch, one half of the byte per input token: 1/n of the fee, 0 is off
        const feeIsToken0 = isBuy === pairIsToken0;
        const uniswapDenominator = feeIsToken0 ? feeProtocol % 16 : feeProtocol >> 4;
        const toUniswap = uniswapDenominator ? fee / BigInt(uniswapDenominator) : 0n;
        // The lockers hold the whole launch liquidity. The creator's part of a fee paid in the launched token is burned
        const creatorPart = ((fee - toUniswap) * creatorShare) / BPS;

        // Fees only: the volume of these pools belongs to Uniswap V3
        dailyFees.add(pairToken, fee, LABELS.SWAP_FEES);
        dailyRevenue.add(pairToken, fee - toUniswap - creatorPart, LABELS.SWAP_FEES_TO_PROTOCOL);
        dailySupplySideRevenue.add(pairToken, creatorPart, isBuy ? LABELS.SWAP_FEES_TO_CREATORS : LABELS.SWAP_FEES_BURNED);
        dailySupplySideRevenue.add(pairToken, toUniswap, LABELS.SWAP_FEES_TO_UNISWAP);
      });
    });
  }

  const launches = await options.getLogs({ targets: DIVIDEND_FACTORIES, eventAbi: EVENTS.launched, fromBlock: FROM_BLOCK, cacheInCloud: true });
  if (launches.length) {
    const curves = launches.map(({ curve }: any) => curve);
    const buys = await options.getLogs({ targets: curves, eventAbi: EVENTS.bought, flatten: false });
    const sales = await options.getLogs({ targets: curves, eventAbi: EVENTS.sold, flatten: false });
    const splits = await options.getLogs({ targets: launches.map(({ token }: any) => token), eventAbi: EVENTS.fundsSplit, flatten: false });

    // XLaunch's part of the tax, set for good when the token is launched
    const active = launches.map((_: any, i: number) => i).filter((i: number) => splits[i].length);
    const protocolBps: Record<number, bigint> = {};
    const shares = await options.api.multiCall({ abi: ABI.protocolBps, calls: active.map((i: number) => launches[i].token) });
    active.forEach((launch: number, i: number) => { protocolBps[launch] = BigInt(shares[i]); });

    launches.forEach((launch: any, i: number) => {
      const pairToken = launch.pairToken.toLowerCase();
      const addTrade = (volume: bigint, fee: bigint) => {
        dailyVolume.add(pairToken, volume);
        dailyFees.add(pairToken, fee, LABELS.CURVE_FEES);
        dailyRevenue.add(pairToken, fee, LABELS.CURVE_FEES_TO_PROTOCOL);
      };
      buys[i].forEach(({ quoteIn, fee }: any) => addTrade(quoteIn, fee));
      // quoteOut is what the seller got, after the fee and the tax
      sales[i].forEach(({ quoteOut, fee, tax }: any) => addTrade(quoteOut + fee + tax, fee));

      splits[i].forEach(({ toDividends, toCreator, toProtocol }: any) => {
        // While no wallet holds enough of the token to earn dividends, the holders' part goes to the XLaunch treasury
        // too, and the event leaves it out: it is the rest of the tax that toProtocol is a fixed share of
        const unclaimed = toDividends === 0n && protocolBps[i] ? (toProtocol * BPS) / protocolBps[i] - toProtocol - toCreator : 0n;

        dailyFees.add(pairToken, toDividends + toCreator + toProtocol + unclaimed, LABELS.TAXES);
        dailyRevenue.add(pairToken, toProtocol + unclaimed, LABELS.TAXES_TO_PROTOCOL);
        dailySupplySideRevenue.add(pairToken, toCreator, LABELS.TAXES_TO_CREATORS);
        dailySupplySideRevenue.add(pairToken, toDividends, LABELS.TAXES_TO_HOLDERS);
      });
    });
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Trades on the bonding curves of dividend tokens, before graduation. Trades on Uniswap are not included, neither in the V3 pools XLaunch opens for instant launches nor on V2 after graduation.",
  Fees: "The 1% fee on every trade in a launch pool, the 1.5% fee on every bonding curve trade, and the buy and sell taxes of dividend tokens. The part of a tax that is burned in the token itself is not included.",
  UserFees: "All trading fees and token taxes, paid by the people who trade launched tokens.",
  Revenue: "XLaunch's part of the launch pool fees (30%, or 40% for tokens launched before 27 December 2026, after Uniswap's cut), all bonding curve fees, and 20% of the dividend token taxes (plus the holders' part while a token has no holder who can earn dividends).",
  ProtocolRevenue: "XLaunch's part of the launch pool fees, all bonding curve fees and 20% of the dividend token taxes (plus the holders' part while a token has no holder who can earn dividends), all sent to the XLaunch treasury.",
  SupplySideRevenue: "Launch pool fees paid to token creators, burned, or taken by Uniswap, and the dividend token taxes paid to token holders and creators.",
};

const feesBreakdown = {
  [LABELS.SWAP_FEES]: "1% fee on trades in the Uniswap V3 pools of launched tokens.",
  [LABELS.CURVE_FEES]: "1.5% fee on bonding curve trades of dividend tokens.",
  [LABELS.TAXES]: "Buy and sell taxes of dividend tokens (1% to 5%, set at launch), counted when they are paid out in the pair token.",
};

const revenueBreakdown = {
  [LABELS.SWAP_FEES_TO_PROTOCOL]: "30% of the launch pool fees left after Uniswap's cut, or 40% for tokens launched before 27 December 2026.",
  [LABELS.CURVE_FEES_TO_PROTOCOL]: "All bonding curve fees.",
  [LABELS.TAXES_TO_PROTOCOL]: "20% of the dividend token taxes, plus the holders' part while a token has no holder who can earn dividends.",
};

const breakdownMethodology = {
  Fees: feesBreakdown,
  UserFees: feesBreakdown,
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
  SupplySideRevenue: {
    [LABELS.SWAP_FEES_TO_CREATORS]: "The creator's 70% of the launch pool fees paid on buys (60% for tokens launched before 27 December 2026).",
    [LABELS.SWAP_FEES_BURNED]: "The same share of the fees paid on sales, which are collected in the launched token and burned.",
    [LABELS.SWAP_FEES_TO_UNISWAP]: "The part of the launch pool fees Uniswap's fee switch takes (1/6).",
    [LABELS.TAXES_TO_CREATORS]: "The part of the dividend token taxes that goes to the token's creator.",
    [LABELS.TAXES_TO_HOLDERS]: "The part of the dividend token taxes paid out to the token's holders as dividends.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.XLAYER],
  start: "2026-08-08",
  doublecounted: true, // the launch pools are Uniswap V3 pools, so Uniswap reports their fees too
  methodology,
  breakdownMethodology,
};

export default adapter;
