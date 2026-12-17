import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// otomate.fun token launchpad on Ink.
// Two generations of contracts are tracked:
// 1. Bonding curves (one proxy per launched token), created by the launcher factories below.
//    Every curve emits TokensBought / TokensSold with the fee charged on the trade, and exposes factory().
// 2. Uniswap v4 launch pools whose hook charges the launch fee on every swap and emits SwapFee.
//    https://explorer.inkonchain.com/address/0xF8b5e7A4F3cEb6ba9F9a619611360750A7D728EC

// Factories that deploy the bonding curves (read with curve.factory()).
// https://explorer.inkonchain.com/address/0xeFf5778110A9f6EC8a51835cA338710e5dAEa50B
const CURVE_FACTORIES = new Set(
  [
    "0xeFf5778110A9f6EC8a51835cA338710e5dAEa50B",
    "0x27c40C277BDFBF78769c35546c5647cC5b9b4123",
    "0xDF457E036428Ac4157701ED5CB9B62f1909918B4",
  ].map((a) => a.toLowerCase())
);

// Launch pool hooks: the standard launch hook, the raid hook and the existing-token pool hook.
const HOOKS = [
  "0xF8b5e7A4F3cEb6ba9F9a619611360750A7D728EC",
  "0xDb9E85C94B638421b611FFa180b0BDd0525368Ec",
  "0x92d4cc116f59d1d01489e8ae0e57e3d8d40168ec",
];

// Launch factory of the v4 launch pools; LaunchCreated carries the creation fee paid in ETH.
// https://explorer.inkonchain.com/address/0xd8661806D749a6360348a0D4f94f8db36B43420e
const LAUNCH_FACTORY = "0xd8661806D749a6360348a0D4f94f8db36B43420e";

const TOKENS_BOUGHT =
  "event TokensBought(address indexed payer, address indexed recipient, uint256 grossQuoteUsed, uint256 feeAmount, uint256 tokensOut, uint256 realQuoteReserve, uint256 tokenReserve)";
const TOKENS_SOLD =
  "event TokensSold(address indexed seller, address indexed recipient, uint256 tokensIn, uint256 grossQuoteOut, uint256 feeAmount, uint256 netQuoteOut, uint256 realQuoteReserve, uint256 tokenReserve)";
const SWAP_FEE =
  "event SwapFee(bytes32 indexed poolId, address indexed sender, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 quoteFee, uint256 surcharge, uint256 burn, uint160 sqrtPriceX96After, int24 tickAfter, uint32 seq)";
const LAUNCH_CREATED =
  "event LaunchCreated(bytes32 indexed poolId, address indexed token, address indexed creator, address hook, address quote, address collection, uint64 quoteRevision, uint64 globalRevision, bytes32 projectCommitment, string name, string symbol, string metadataURI, uint256 creationFee, bytes32 artworkCommitment)";

// snapshot(poolId) of the launch hooks: the pool's quote and its fee shares
// [creator, collection NFT holders, treasury, OTO buyback-and-burn, global NFT holders], in bps of the trade.
const SNAPSHOT_ABI = {
  type: "function",
  name: "snapshot",
  stateMutability: "view",
  inputs: [{ name: "poolId", type: "bytes32" }],
  outputs: [
    {
      name: "",
      type: "tuple",
      components: [
        { name: "token", type: "address" },
        { name: "quote", type: "address" },
        { name: "quoteIsCurrency0", type: "bool" },
        { name: "tickSpacing", type: "int24" },
        { name: "launchTick", type: "int24" },
        { name: "mintGateTick", type: "int24" },
        { name: "graduationTick", type: "int24" },
        { name: "bondingLiquidity", type: "uint128" },
        { name: "marketLiquidity", type: "uint128" },
        { name: "threshold", type: "uint256" },
        { name: "minimumTrade", type: "uint256" },
        { name: "mintGateBps", type: "uint16" },
        { name: "launchedAt", type: "uint40" },
        {
          name: "fees",
          type: "tuple",
          components: [
            { name: "quoteFeeBps", type: "uint16" },
            { name: "shareBps", type: "uint16[5]" },
            { name: "burnBps", type: "uint16" },
            { name: "creatorBurnBps", type: "uint16" },
            { name: "marketQuoteFeeBps", type: "uint16" },
            { name: "marketBurnBps", type: "uint16" },
          ],
        },
        {
          name: "surcharge",
          type: "tuple",
          components: [
            { name: "startBps", type: "uint16" },
            { name: "duration", type: "uint16" },
            { name: "halvings", type: "uint8" },
          ],
        },
      ],
    },
  ],
};

const SHARE_CREATOR = 0;
const SHARE_NFT = 1;
const SHARE_TREASURY = 2;
const SHARE_OTO_BURN = 3;
const SHARE_GLOBAL_NFT = 4;

const fetch = async (options: FetchOptions) => {
  const { createBalances, getLogs, api } = options;
  const dailyVolume = createBalances();
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  // 1. Bonding curves. Curves are discovered from the day's trade logs and kept only when their
  // factory is one of the otomate.fun factories.
  // There is one curve per launched token (more than a hundred), so the logs are read by topic and filtered by
  // factory, the sanctioned path for hundreds of targets.
  const buys: any[] = await getLogs({ noTarget: true, eventAbi: TOKENS_BOUGHT, entireLog: true, parseLog: true });
  const sells: any[] = await getLogs({ noTarget: true, eventAbi: TOKENS_SOLD, entireLog: true, parseLog: true });
  const emitters = [...new Set([...buys, ...sells].map((l: any) => l.address.toLowerCase()))];
  if (emitters.length) {
    // permitFailure: an unrelated contract emitting the same event signature may not implement factory() or
    // quoteAsset(); such emitters are dropped by the factory check below.
    const factories = await api.multiCall({ abi: "address:factory", calls: emitters, permitFailure: true });
    const quotes = await api.multiCall({ abi: "address:quoteAsset", calls: emitters, permitFailure: true });
    const curveQuote: Record<string, string> = {};
    emitters.forEach((curve, i) => {
      if (factories[i] && quotes[i] && CURVE_FACTORIES.has(factories[i].toLowerCase())) curveQuote[curve] = quotes[i];
    });
    for (const log of buys as any[]) {
      const quote = curveQuote[log.address.toLowerCase()];
      if (!quote) continue;
      dailyVolume.add(quote, log.args.grossQuoteUsed);
      dailyFees.add(quote, log.args.feeAmount, "Bonding Curve Trading Fees");
      dailyRevenue.add(quote, log.args.feeAmount, "Bonding Curve Fees To Protocol");
      dailyProtocolRevenue.add(quote, log.args.feeAmount, "Bonding Curve Fees To Protocol");
    }
    for (const log of sells as any[]) {
      const quote = curveQuote[log.address.toLowerCase()];
      if (!quote) continue;
      dailyVolume.add(quote, log.args.grossQuoteOut);
      dailyFees.add(quote, log.args.feeAmount, "Bonding Curve Trading Fees");
      dailyRevenue.add(quote, log.args.feeAmount, "Bonding Curve Fees To Protocol");
      dailyProtocolRevenue.add(quote, log.args.feeAmount, "Bonding Curve Fees To Protocol");
    }
  }

  // 2. Uniswap v4 launch pools.
  const swapLogs: any[] = await getLogs({ targets: HOOKS, eventAbi: SWAP_FEE, entireLog: true, parseLog: true });
  if (swapLogs.length) {
    const keys = [...new Set(swapLogs.map((l) => `${l.address.toLowerCase()}:${l.args.poolId}`))];
    const snapshots = await api.multiCall({
      abi: SNAPSHOT_ABI as any,
      calls: keys.map((k) => {
        const [target, poolId] = k.split(":");
        return { target, params: [poolId] };
      }),
    });
    const pools: Record<string, any> = {};
    keys.forEach((k, i) => (pools[k] = snapshots[i]));

    for (const log of swapLogs) {
      const snap = pools[`${log.address.toLowerCase()}:${log.args.poolId}`];
      const quote = snap.quote;
      const quoteFee = BigInt(log.args.quoteFee);
      const surcharge = BigInt(log.args.surcharge);
      const ordinary = quoteFee - surcharge;
      const shares = (snap.fees.shareBps as any[]).map((s) => BigInt(s));
      const total = shares.reduce((a, b) => a + b, 0n);

      dailyVolume.add(quote, log.args.quoteAmount);
      dailyFees.add(quote, ordinary, "Launch Pool Trading Fees");
      if (surcharge > 0n) {
        // The anti-snipe surcharge goes to the treasury.
        dailyFees.add(quote, surcharge, "Anti-Snipe Surcharge");
        dailyRevenue.add(quote, surcharge, "Anti-Snipe Surcharge To Treasury");
        dailyProtocolRevenue.add(quote, surcharge, "Anti-Snipe Surcharge To Treasury");
      }
      if (total === 0n || ordinary === 0n) continue;
      const part = (i: number) => (ordinary * shares[i]) / total;
      const treasury = part(SHARE_TREASURY);
      const otoBurn = part(SHARE_OTO_BURN);
      const creator = part(SHARE_CREATOR);
      const nft = part(SHARE_NFT);
      const globalNft = ordinary - treasury - otoBurn - creator - nft;

      dailyRevenue.add(quote, treasury, "Launch Pool Fees To Treasury");
      dailyProtocolRevenue.add(quote, treasury, "Launch Pool Fees To Treasury");
      dailyRevenue.add(quote, otoBurn, "OTO Buyback And Burn");
      dailyHoldersRevenue.add(quote, otoBurn, "OTO Buyback And Burn");
      dailySupplySideRevenue.add(quote, creator, "Launch Pool Fees To Creators");
      dailySupplySideRevenue.add(quote, nft, "Launch Pool Fees To Collection NFT Holders");
      dailySupplySideRevenue.add(quote, globalNft, "Launch Pool Fees To Global NFT Holders");
    }
  }

  // 3. Creation fees of the v4 launch pools, paid in ETH to the treasury.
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
  Volume: "Value of every buy and sell on otomate.fun bonding curves and Uniswap v4 launch pools, in the pair token.",
  Fees: "Trading fees and the anti-snipe surcharge paid on otomate.fun bonding curves and launch pools, plus token creation fees.",
  UserFees: "Trading fees, the anti-snipe surcharge and token creation fees paid by traders and token creators.",
  Revenue: "Bonding curve fees, the treasury and OTO buyback-and-burn shares of launch pool fees, the surcharge and creation fees.",
  ProtocolRevenue: "Bonding curve fees, the treasury share of launch pool fees, the anti-snipe surcharge and creation fees, kept by the protocol.",
  HoldersRevenue: "Share of launch pool fees used to buy OTO on the market and burn it.",
  SupplySideRevenue: "Launch pool fee shares paid to token creators, to holders of each token's NFT collection and to holders of otomate's global NFTs.",
};

const breakdownMethodology = {
  Fees: {
    "Bonding Curve Trading Fees": "Fee charged by each bonding curve on buys and sells, including its launch surcharge (TokensBought / TokensSold feeAmount).",
    "Launch Pool Trading Fees": "Quote fee charged by the launch hook on every swap, without the surcharge (SwapFee quoteFee minus surcharge).",
    "Anti-Snipe Surcharge": "Decaying surcharge on launch pool buys in the first seconds after a launch (SwapFee surcharge).",
    "Token Creation Fees": "ETH paid to create a launch pool (LaunchCreated creationFee).",
  },
  UserFees: {
    "Bonding Curve Trading Fees": "Fee charged by each bonding curve on buys and sells.",
    "Launch Pool Trading Fees": "Quote fee charged by the launch hook on every swap.",
    "Anti-Snipe Surcharge": "Decaying surcharge on launch pool buys right after a launch.",
    "Token Creation Fees": "ETH paid by creators to create a launch pool.",
  },
  Revenue: {
    "Bonding Curve Fees To Protocol": "Bonding curve fees, sent to the protocol fee escrow.",
    "Launch Pool Fees To Treasury": "Treasury share of the launch pool fee, read from the pool's fee snapshot.",
    "OTO Buyback And Burn": "Share of the launch pool fee used to buy OTO and burn it.",
    "Anti-Snipe Surcharge To Treasury": "The launch pool surcharge goes to the treasury.",
    "Token Creation Fees To Treasury": "Creation fees go to the treasury.",
  },
  ProtocolRevenue: {
    "Bonding Curve Fees To Protocol": "Bonding curve fees, sent to the protocol fee escrow.",
    "Launch Pool Fees To Treasury": "Treasury share of the launch pool fee, read from the pool's fee snapshot.",
    "Anti-Snipe Surcharge To Treasury": "The launch pool surcharge goes to the treasury.",
    "Token Creation Fees To Treasury": "Creation fees go to the treasury.",
  },
  HoldersRevenue: {
    "OTO Buyback And Burn": "Share of the launch pool fee used to buy OTO and burn it.",
  },
  SupplySideRevenue: {
    "Launch Pool Fees To Creators": "Creator share of the launch pool fee (0% to 10% of the trade, chosen at launch).",
    "Launch Pool Fees To Collection NFT Holders": "Share paid to holders of the token's NFT collection.",
    "Launch Pool Fees To Global NFT Holders": "Share paid to holders of otomate's global NFTs.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-09-02",
  // Launch pools are Uniswap v4 pools: their volume is also seen by Uniswap v4 on Ink.
  doublecounted: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
