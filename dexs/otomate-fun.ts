import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Contract addresses: https://www.otomate.fun/docs
// 0x27c4 is the earlier coordinator, its proxy was created by otomate's Safe 0xfA0ffF20DB7A2939cc402e395c1916Ba42f5E850.
const CURVE_FACTORIES = ["0xeFf5778110A9f6EC8a51835cA338710e5dAEa50B", "0x27c40C277BDFBF78769c35546c5647cC5b9b4123"];
// Just before the first MarketCreated (block 55,669,824).
const CURVE_FACTORIES_FROM_BLOCK = 55_669_000;

// Launch hook, raid hook (launcher() is LAUNCH_FACTORY) and the Calamari PoolManager launch hook.
const HOOKS = [
  "0xF8b5e7A4F3cEb6ba9F9a619611360750A7D728EC",
  "0xDb9E85C94B638421b611FFa180b0BDd0525368Ec",
  "0x92d4cc116f59d1d01489e8ae0e57e3d8d40168ec",
];
const LAUNCH_FACTORY = "0xd8661806D749a6360348a0D4f94f8db36B43420e";

const MARKET_CREATED = "event MarketCreated(address indexed token, address indexed curve, address indexed escrow)";
const TOKENS_BOUGHT =
  "event TokensBought(address indexed payer, address indexed recipient, uint256 grossQuoteUsed, uint256 feeAmount, uint256 tokensOut, uint256 realQuoteReserve, uint256 tokenReserve)";
const TOKENS_SOLD =
  "event TokensSold(address indexed seller, address indexed recipient, uint256 tokensIn, uint256 grossQuoteOut, uint256 feeAmount, uint256 netQuoteOut, uint256 realQuoteReserve, uint256 tokenReserve)";
const SWAP_FEE =
  "event SwapFee(bytes32 indexed poolId, address indexed sender, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 quoteFee, uint256 surcharge, uint256 burn, uint160 sqrtPriceX96After, int24 tickAfter, uint32 seq)";
const LAUNCH_CREATED =
  "event LaunchCreated(bytes32 indexed poolId, address indexed token, address indexed creator, address hook, address quote, address collection, uint64 quoteRevision, uint64 globalRevision, bytes32 projectCommitment, string name, string symbol, string metadataURI, uint256 creationFee, bytes32 artworkCommitment)";
const SNAPSHOT =
  "function snapshot(bytes32 poolId) view returns ((address token, address quote, bool quoteIsCurrency0, int24 tickSpacing, int24 launchTick, int24 mintGateTick, int24 graduationTick, uint128 bondingLiquidity, uint128 marketLiquidity, uint256 threshold, uint256 minimumTrade, uint16 mintGateBps, uint40 launchedAt, (uint16 quoteFeeBps, uint16[5] shareBps, uint16 burnBps, uint16 creatorBurnBps, uint16 marketQuoteFeeBps, uint16 marketBurnBps) fees, (uint16 startBps, uint16 duration, uint8 halvings) surcharge))";

// shareBps order in the hook's LaunchPoolTypes.sol
const SHARE_CREATOR = 0;
const SHARE_NFT = 1;
const SHARE_TREASURY = 2;
const SHARE_OTO_BURN = 3;

const fetch = async (options: FetchOptions) => {
  const { createBalances, getLogs, api } = options;
  const dailyVolume = createBalances();
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  // One curve per launched token (163), so trade logs are read by topic and kept when the emitter is a curve.
  const markets: any[] = await getLogs({
    targets: CURVE_FACTORIES,
    eventAbi: MARKET_CREATED,
    fromBlock: CURVE_FACTORIES_FROM_BLOCK,
    cacheInCloud: true,
    flatten: true,
  });
  const curves = new Set(markets.map((m: any) => m.curve.toLowerCase()));
  const isCurveLog = (log: any) => curves.has(log.address.toLowerCase());
  const buys: any[] = (await getLogs({ noTarget: true, eventAbi: TOKENS_BOUGHT, entireLog: true })).filter(isCurveLog);
  const sells: any[] = (await getLogs({ noTarget: true, eventAbi: TOKENS_SOLD, entireLog: true })).filter(isCurveLog);
  const traded = [...new Set([...buys, ...sells].map((l: any) => l.address.toLowerCase()))];
  const quotes: string[] = await api.multiCall({ abi: "address:quoteAsset", calls: traded });
  const curveQuote: Record<string, string> = {};
  traded.forEach((curve, i) => (curveQuote[curve] = quotes[i]));
  const addCurveTrade = (log: any, quoteAmount: bigint) => {
    const quote = curveQuote[log.address.toLowerCase()];
    dailyVolume.add(quote, quoteAmount);
    dailyFees.add(quote, log.args.feeAmount, "Bonding Curve Trading Fees");
    dailyRevenue.add(quote, log.args.feeAmount, "Bonding Curve Fees To Protocol");
    dailyProtocolRevenue.add(quote, log.args.feeAmount, "Bonding Curve Fees To Protocol");
  };
  buys.forEach((log) => addCurveTrade(log, log.args.grossQuoteUsed));
  sells.forEach((log) => addCurveTrade(log, log.args.grossQuoteOut));

  const swapLogs: any[] = await getLogs({ targets: HOOKS, eventAbi: SWAP_FEE, entireLog: true, parseLog: true });
  const poolKeys = [...new Set(swapLogs.map((l) => `${l.address.toLowerCase()}:${l.args.poolId}`))];
  const snapshots: any[] = await api.multiCall({
    abi: SNAPSHOT,
    calls: poolKeys.map((key) => {
      const [target, poolId] = key.split(":");
      return { target, params: [poolId] };
    }),
  });
  const pools: Record<string, any> = {};
  poolKeys.forEach((key, i) => (pools[key] = snapshots[i]));

  for (const log of swapLogs) {
    const { token, quote, fees } = pools[`${log.address.toLowerCase()}:${log.args.poolId}`];
    const surcharge = BigInt(log.args.surcharge);
    const burn = BigInt(log.args.burn);
    const ordinary = BigInt(log.args.quoteFee) - surcharge;
    const shares = (fees.shareBps as any[]).map((s) => BigInt(s));
    const totalShares = shares.reduce((a, b) => a + b, 0n);

    dailyFees.add(quote, ordinary, "Launch Pool Trading Fees");
    dailyFees.add(quote, surcharge, "Anti-Snipe Surcharge");
    dailyRevenue.add(quote, surcharge, "Anti-Snipe Surcharge To Treasury");
    dailyProtocolRevenue.add(quote, surcharge, "Anti-Snipe Surcharge To Treasury");
    dailyFees.add(token, burn, "Launched Token Burn");
    dailySupplySideRevenue.add(token, burn, "Launched Token Burn");
    if (totalShares === 0n) continue;

    const share = (i: number) => (ordinary * shares[i]) / totalShares;
    const treasury = share(SHARE_TREASURY);
    const otoBurn = share(SHARE_OTO_BURN);
    const creator = share(SHARE_CREATOR);
    const nft = share(SHARE_NFT);
    const globalNft = ordinary - treasury - otoBurn - creator - nft;

    dailyRevenue.add(quote, treasury, "Launch Pool Fees To Treasury");
    dailyProtocolRevenue.add(quote, treasury, "Launch Pool Fees To Treasury");
    dailyRevenue.add(quote, otoBurn, "OTO Buyback And Burn");
    dailyHoldersRevenue.add(quote, otoBurn, "OTO Buyback And Burn");
    dailySupplySideRevenue.add(quote, creator, "Launch Pool Fees To Creators");
    dailySupplySideRevenue.add(quote, nft, "Launch Pool Fees To Collection NFT Holders");
    dailySupplySideRevenue.add(quote, globalNft, "Launch Pool Fees To Global NFT Holders");
  }

  const launches: any[] = await getLogs({ target: LAUNCH_FACTORY, eventAbi: LAUNCH_CREATED });
  for (const launch of launches) {
    dailyFees.add(ADDRESSES.ink.WETH, launch.creationFee, "Token Creation Fees");
    dailyRevenue.add(ADDRESSES.ink.WETH, launch.creationFee, "Token Creation Fees To Treasury");
    dailyProtocolRevenue.add(ADDRESSES.ink.WETH, launch.creationFee, "Token Creation Fees To Treasury");
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Buys and sells on otomate.fun bonding curves. Trades in the Uniswap v4 launch pools are excluded.",
  Fees: "Trading fees, the anti-snipe surcharge and the launched-token burn paid on otomate.fun bonding curves and launch pools, plus token creation fees.",
  UserFees: "Trading fees, the anti-snipe surcharge, the launched-token burn and token creation fees paid by traders and token creators.",
  Revenue: "Bonding curve fees, the treasury and OTO buyback-and-burn shares of launch pool fees, the anti-snipe surcharge and token creation fees.",
  ProtocolRevenue: "Bonding curve fees, the treasury share of launch pool fees, the anti-snipe surcharge and token creation fees, kept by the protocol.",
  HoldersRevenue: "Share of launch pool fees used to buy OTO on the market and burn it.",
  SupplySideRevenue: "Launch pool fee shares paid to token creators, to holders of each token's NFT collection and to holders of otomate's global NFTs, and the launched tokens burned on swaps.",
};

const breakdownMethodology = {
  Fees: {
    "Bonding Curve Trading Fees": "Fee charged by each bonding curve on buys and sells.",
    "Launch Pool Trading Fees": "Fee charged by the launch hook on every launch pool swap, excluding the anti-snipe surcharge.",
    "Anti-Snipe Surcharge": "Decaying surcharge on launch pool buys right after a launch.",
    "Launched Token Burn": "Launched tokens taken on launch pool swaps and burned.",
    "Token Creation Fees": "ETH paid by creators to create a launch pool.",
  },
  UserFees: {
    "Bonding Curve Trading Fees": "Fee charged by each bonding curve on buys and sells.",
    "Launch Pool Trading Fees": "Fee charged by the launch hook on every launch pool swap, excluding the anti-snipe surcharge.",
    "Anti-Snipe Surcharge": "Decaying surcharge on launch pool buys right after a launch.",
    "Launched Token Burn": "Launched tokens taken on launch pool swaps and burned.",
    "Token Creation Fees": "ETH paid by creators to create a launch pool.",
  },
  Revenue: {
    "Bonding Curve Fees To Protocol": "Bonding curve fees kept by the protocol.",
    "Launch Pool Fees To Treasury": "Treasury share of the launch pool fee, set per pool at launch.",
    "OTO Buyback And Burn": "Share of the launch pool fee used to buy OTO and burn it.",
    "Anti-Snipe Surcharge To Treasury": "The whole anti-snipe surcharge goes to the treasury.",
    "Token Creation Fees To Treasury": "Token creation fees go to the treasury.",
  },
  ProtocolRevenue: {
    "Bonding Curve Fees To Protocol": "Bonding curve fees kept by the protocol.",
    "Launch Pool Fees To Treasury": "Treasury share of the launch pool fee, set per pool at launch.",
    "Anti-Snipe Surcharge To Treasury": "The whole anti-snipe surcharge goes to the treasury.",
    "Token Creation Fees To Treasury": "Token creation fees go to the treasury.",
  },
  HoldersRevenue: {
    "OTO Buyback And Burn": "Share of the launch pool fee used to buy OTO and burn it.",
  },
  SupplySideRevenue: {
    "Launch Pool Fees To Creators": "Creator share of the launch pool fee, chosen at launch.",
    "Launch Pool Fees To Collection NFT Holders": "Share of the launch pool fee paid to holders of the token's NFT collection.",
    "Launch Pool Fees To Global NFT Holders": "Share of the launch pool fee paid to holders of otomate's global NFTs.",
    "Launched Token Burn": "Launched tokens burned on launch pool swaps, which reduces the token's supply for its holders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-09-11",
  methodology,
  breakdownMethodology,
};

export default adapter;
