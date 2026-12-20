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
// Each market's fee escrow gets its curve fees (funded = true) and its graduated pool fees (funded = false).
const FEES_ACQUIRED_103 =
  "event FeesAcquired103(uint64 indexed version, uint256 indexed epoch, bytes32 indexed policyHash, uint8 companionMode, uint256 base, uint256 extra, uint256 surcharge, bool funded)";
// Legacy escrows (coordinator 0x27c4): curve fees and graduated pool fees.
const FEES_RECORDED = "event FeesRecorded(uint256 indexed epoch, uint256 ordinary, uint256 surcharge, uint256 auxiliary)";
const HOOK_FEES_GENERATED = "event HookFeesGenerated(uint256 indexed epoch, uint256 amount)";
// Buckets: [creator, treasury, collection NFT holders, launched-token buyback-and-burn, OTO buyback-and-burn, global NFT holders].
// creatorWeights split the creator bucket into [creator, launched-token buyback-and-burn, collection NFT holders].
const POLICY_103 =
  "function policy(uint64 version, bool royalty) view returns ((uint16 totalBps, uint16[6] allocationBps, uint16[3] creatorWeights, address[6] recipients, bool companions), bytes32, uint64)";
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
  const escrows = new Set(markets.map((m: any) => m.escrow.toLowerCase()));
  const isCurveLog = (log: any) => log.args && curves.has(log.address.toLowerCase());
  const isEscrowLog = (log: any) => log.args && escrows.has(log.address.toLowerCase());
  const buys: any[] = (await getLogs({ noTarget: true, eventAbi: TOKENS_BOUGHT, entireLog: true })).filter(isCurveLog);
  const sells: any[] = (await getLogs({ noTarget: true, eventAbi: TOKENS_SOLD, entireLog: true })).filter(isCurveLog);
  const traded = [...new Set([...buys, ...sells].map((l: any) => l.address.toLowerCase()))];
  const quotes: string[] = await api.multiCall({ abi: "address:quoteAsset", calls: traded });
  const curveQuote: Record<string, string> = {};
  traded.forEach((curve, i) => (curveQuote[curve] = quotes[i]));
  buys.forEach((log) => dailyVolume.add(curveQuote[log.address.toLowerCase()], log.args.grossQuoteUsed));
  sells.forEach((log) => dailyVolume.add(curveQuote[log.address.toLowerCase()], log.args.grossQuoteOut));

  const addSplit = (currency: string, amount: bigint, weights: bigint[]) => {
    const total = weights.reduce((a, b) => a + b, 0n);
    if (amount === 0n || total === 0n) return;
    const part = weights.map((w) => (amount * w) / total);
    part[1] += amount - part.reduce((a, b) => a + b, 0n); // rounding dust stays with the treasury
    dailyRevenue.add(currency, part[1], "Fees To Treasury");
    dailyProtocolRevenue.add(currency, part[1], "Fees To Treasury");
    dailyRevenue.add(currency, part[4], "OTO Buyback And Burn");
    dailyHoldersRevenue.add(currency, part[4], "OTO Buyback And Burn");
    dailySupplySideRevenue.add(currency, part[0], "Fees To Creators");
    dailySupplySideRevenue.add(currency, part[2], "Fees To Collection NFT Holders");
    dailySupplySideRevenue.add(currency, part[3], "Launched Token Buyback And Burn");
    dailySupplySideRevenue.add(currency, part[5], "Fees To Global NFT Holders");
  };
  const addSurchargeToTreasury = (currency: string, amount: bigint) => {
    dailyRevenue.add(currency, amount, "Anti-Snipe Surcharge To Treasury");
    dailyProtocolRevenue.add(currency, amount, "Anti-Snipe Surcharge To Treasury");
  };
  const feeLabel = (funded: boolean) => (funded ? "Bonding Curve Trading Fees" : "Graduated Pool Trading Fees");

  const acquired: any[] = (await getLogs({ noTarget: true, eventAbi: FEES_ACQUIRED_103, entireLog: true })).filter(isEscrowLog);
  const acquiredEscrows = [...new Set(acquired.map((l) => l.address.toLowerCase()))];
  const policyOf: string[] = await api.multiCall({ abi: "address:feePolicy103", calls: acquiredEscrows });
  const currencyOf: string[] = await api.multiCall({ abi: "address:currency", calls: acquiredEscrows });
  const escrowPolicy: Record<string, string> = {};
  const escrowCurrency: Record<string, string> = {};
  acquiredEscrows.forEach((e, i) => {
    escrowPolicy[e] = policyOf[i];
    escrowCurrency[e] = currencyOf[i];
  });
  const policyKeys = [...new Set(acquired.map((l) => `${escrowPolicy[l.address.toLowerCase()]}:${l.args.version}`))];
  const policyAddresses = [...new Set(policyKeys.map((k) => k.split(":")[0]))];
  const policies: any[] = await api.multiCall({
    abi: POLICY_103,
    calls: policyKeys.map((k) => {
      const [target, version] = k.split(":");
      return { target, params: [version, false] as any };
    }),
  });
  const buybackBps: string[] = await api.multiCall({ abi: "uint16:creatorTradeFeeBuybackBps", calls: policyAddresses });
  const policyByKey: Record<string, any> = {};
  policyKeys.forEach((k, i) => (policyByKey[k] = policies[i][0]));
  const buybackByPolicy: Record<string, bigint> = {};
  policyAddresses.forEach((a, i) => (buybackByPolicy[a] = BigInt(buybackBps[i])));
  for (const log of acquired) {
    const escrow = log.address.toLowerCase();
    const currency = escrowCurrency[escrow];
    const policyAddress = escrowPolicy[escrow];
    const p = policyByKey[`${policyAddress}:${log.args.version}`];
    const base = BigInt(log.args.base);
    const extra = BigInt(log.args.extra);
    const surcharge = log.args.funded ? BigInt(log.args.surcharge) : 0n;
    dailyFees.add(currency, base + extra + surcharge, feeLabel(log.args.funded));
    addSurchargeToTreasury(currency, surcharge);
    const alloc = (p.allocationBps as any[]).map((x) => BigInt(x));
    const [creatorCash, creatorBurn, creatorNft] = (p.creatorWeights as any[]).map((x) => BigInt(x));
    const weights = alloc.map((a) => a * 10_000n);
    weights[0] = alloc[0] * creatorCash;
    weights[3] += alloc[0] * creatorBurn;
    weights[2] += alloc[0] * creatorNft;
    addSplit(currency, base, weights);
    // Creator trade fee: to the creator, the policy's buyback share buys back and burns the launched token.
    const burnBps = buybackByPolicy[policyAddress];
    addSplit(currency, extra, [10_000n - burnBps, 0n, 0n, burnBps, 0n, 0n]);
  }

  // Legacy distributor (LauncherRevenueDistributor035) split in 130 parts, e.g. distributor 0xB422 paid its creator 70/130.
  const recorded: any[] = (await getLogs({ noTarget: true, eventAbi: FEES_RECORDED, entireLog: true })).filter(isEscrowLog);
  const hookGenerated: any[] = (await getLogs({ noTarget: true, eventAbi: HOOK_FEES_GENERATED, entireLog: true })).filter(isEscrowLog);
  const legacyEscrows = [...new Set([...recorded, ...hookGenerated].map((l) => l.address.toLowerCase()))];
  if (legacyEscrows.length) {
    const distributors: string[] = await api.multiCall({ abi: "address:distributor", calls: legacyEscrows });
    const legacyCurrencies: string[] = await api.multiCall({ abi: "address:currency", calls: legacyEscrows });
    const companions: boolean[] = await api.multiCall({ abi: "bool:companions", calls: distributors });
    const revenuePolicies: string[] = await api.multiCall({ abi: "address:policy", calls: distributors });
    const current = await api.multiCall({ abi: "function current() view returns (uint256 id, uint8 otoBps)", calls: revenuePolicies });
    const legacy: Record<string, { currency: string; weights: bigint[] }> = {};
    legacyEscrows.forEach((e, i) => {
      const oto = BigInt(current[i].otoBps);
      const withCompanions = companions[i];
      legacy[e] = {
        currency: legacyCurrencies[i],
        weights: [70n, 30n, withCompanions ? 10n : 0n, withCompanions ? 10n : 20n, oto, 10n - oto],
      };
    });
    for (const log of recorded) {
      const { currency, weights } = legacy[log.address.toLowerCase()];
      const ordinary = BigInt(log.args.ordinary);
      const toTreasury = BigInt(log.args.surcharge) + BigInt(log.args.auxiliary);
      dailyFees.add(currency, ordinary + toTreasury, "Bonding Curve Trading Fees");
      addSplit(currency, ordinary, weights);
      addSurchargeToTreasury(currency, toTreasury);
    }
    for (const log of hookGenerated) {
      const { currency, weights } = legacy[log.address.toLowerCase()];
      const amount = BigInt(log.args.amount);
      dailyFees.add(currency, amount, "Graduated Pool Trading Fees");
      addSplit(currency, amount, weights);
    }
  }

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

    dailyFees.add(quote, log.args.quoteFee, "Launch Pool Trading Fees");
    dailyFees.add(token, burn, "Launch Pool Trading Fees");
    addSurchargeToTreasury(quote, surcharge);
    dailySupplySideRevenue.add(token, burn, "Launched Token Burn");
    if (totalShares === 0n) continue;

    const share = (i: number) => (ordinary * shares[i]) / totalShares;
    const treasury = share(SHARE_TREASURY);
    const otoBurn = share(SHARE_OTO_BURN);
    const creator = share(SHARE_CREATOR);
    const nft = share(SHARE_NFT);
    const globalNft = ordinary - treasury - otoBurn - creator - nft;

    dailyRevenue.add(quote, treasury, "Fees To Treasury");
    dailyProtocolRevenue.add(quote, treasury, "Fees To Treasury");
    dailyRevenue.add(quote, otoBurn, "OTO Buyback And Burn");
    dailyHoldersRevenue.add(quote, otoBurn, "OTO Buyback And Burn");
    dailySupplySideRevenue.add(quote, creator, "Fees To Creators");
    dailySupplySideRevenue.add(quote, nft, "Fees To Collection NFT Holders");
    dailySupplySideRevenue.add(quote, globalNft, "Fees To Global NFT Holders");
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
  Volume: "Buys and sells on otomate.fun bonding curves. Swaps in Uniswap v4 pools (launch pools and graduated pools) are excluded.",
  Fees: "Trading fees paid on otomate.fun bonding curves, graduated pools and launch pools, including anti-snipe surcharges and the launched tokens burned on launch pool swaps, plus token creation fees.",
  UserFees: "Trading fees paid by traders on bonding curves, graduated pools and launch pools, and token creation fees paid by creators.",
  Revenue: "Treasury and OTO buyback-and-burn shares of trading fees, the anti-snipe surcharge and token creation fees.",
  ProtocolRevenue: "Treasury share of trading fees, the anti-snipe surcharge and token creation fees.",
  HoldersRevenue: "Share of trading fees used to buy OTO on the market and burn it.",
  SupplySideRevenue: "Shares of trading fees paid to token creators, to holders of each token's NFT collection and of otomate's global NFTs, and used to buy back and burn the launched token, plus the launched tokens burned on launch pool swaps.",
};

const breakdownMethodology = {
  Fees: {
    "Bonding Curve Trading Fees": "Fee on bonding curve buys and sells, including the creator trade fee and the anti-snipe surcharge right after a launch.",
    "Graduated Pool Trading Fees": "Fee on swaps in the pools that graduated bonding curve tokens move to, including the creator trade fee.",
    "Launch Pool Trading Fees": "Fee on launch pool swaps, including the anti-snipe surcharge and the launched tokens taken and burned.",
    "Token Creation Fees": "ETH paid by creators to create a launch pool.",
  },
  UserFees: {
    "Bonding Curve Trading Fees": "Fee on bonding curve buys and sells, including the creator trade fee and the anti-snipe surcharge right after a launch.",
    "Graduated Pool Trading Fees": "Fee on swaps in the pools that graduated bonding curve tokens move to, including the creator trade fee.",
    "Launch Pool Trading Fees": "Fee on launch pool swaps, including the anti-snipe surcharge and the launched tokens taken and burned.",
    "Token Creation Fees": "ETH paid by creators to create a launch pool.",
  },
  Revenue: {
    "Fees To Treasury": "Treasury share of trading fees: per project fee policy for bonding curves and graduated pools, per pool snapshot for launch pools.",
    "OTO Buyback And Burn": "Share of trading fees used to buy OTO and burn it.",
    "Anti-Snipe Surcharge To Treasury": "The whole anti-snipe surcharge goes to the treasury.",
    "Token Creation Fees To Treasury": "Token creation fees go to the treasury.",
  },
  ProtocolRevenue: {
    "Fees To Treasury": "Treasury share of trading fees: per project fee policy for bonding curves and graduated pools, per pool snapshot for launch pools.",
    "Anti-Snipe Surcharge To Treasury": "The whole anti-snipe surcharge goes to the treasury.",
    "Token Creation Fees To Treasury": "Token creation fees go to the treasury.",
  },
  HoldersRevenue: {
    "OTO Buyback And Burn": "Share of trading fees used to buy OTO and burn it.",
  },
  SupplySideRevenue: {
    "Fees To Creators": "Creator share of trading fees, chosen at launch.",
    "Fees To Collection NFT Holders": "Share of trading fees paid to holders of the token's NFT collection.",
    "Fees To Global NFT Holders": "Share of trading fees paid to holders of otomate's global NFTs.",
    "Launched Token Buyback And Burn": "Share of bonding curve and graduated pool fees used to buy back and burn the launched token.",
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
