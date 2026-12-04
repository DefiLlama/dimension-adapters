import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Cloak v2 on Elysium (chainId 99901). Cloak earns from four places, all paid in HYPE except part of the pool fees:
//  - launch pools: every launch opens a Uniswap v4 pool on CloakV4Hook; the hook owns all of its liquidity and
//    splits the trading fees 80% to the launch's creator, 20% to Cloak's treasury
//  - launch fee: 1.5% of every settled raise (CloakAuction, made by CloakFactory)
//  - trade fee: 0.25% on private sales out of Cloak's vaults (router and batch rounds)
// Gloam also shares half of its own 0.5% exit fee with Cloak, paid off-chain each month: not counted.
const FACTORY = "0x01BbBA502E4a9bef60F261Cf04d8D04e48F2fB12";
const FACTORY_BLOCK = 6033579;
const HOOK = "0x0df8E5771Cad0DEb29b7544b3bDe5A993D342a80";
const POOL_MANAGER = "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1"; // Uniswap v4 PoolManager on Elysium; Cloak's addresses: https://github.com/cloakonelysium-beep/Cloak/blob/main/deployments/elysium-mainnet-v2-factory.json
const ROUTERS = ["0x13de29b8801fcaba9d476c68869a4286cf3203b3", "0xa0aed21d694809ade5b001d413c826ca63247818"]; // CloakRouterV4, CloakLaunchSwapV4
const BATCHER = "0xabc13cb154e5c708600d54622bc37fb4ec14b16a"; // CloakGloamBatcherV4
const NATIVE = "0x0000000000000000000000000000000000000000";
const PROTOCOL_SHARE_BPS = 2000n; // Cloak's 20% of launch-pool fees (CloakV4Hook, docs/RULES.md)

const LISTED = "event Listed(address indexed token, bytes32 indexed id, address market, address feeTo, uint160 sqrtPriceX96, uint128 liquidity, uint256 hype, uint256 tokens)";
const SWAP = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const LAUNCH_CREATED = "event LaunchCreated(uint256 indexed index, address indexed auction, address indexed token, address creator, address launchpad, string name, string symbol, uint256 creatorAlloc, string metadataURI, address vesting, uint64 vestEnd)";
const SETTLED = "event Settled(uint16 clearingTick, uint256 clearingPrice, uint256 sold, uint256 raised)";
const ROUTER_FEE = "event TradeFeePaid(bytes32 indexed id, address indexed asset, address indexed to, uint256 amount)";
const BATCH_FEE = "event TradeFeePaid(address indexed token, uint64 indexed round, address indexed to, uint256 amount)";

const abs = (x: bigint) => (x < 0n ? -x : x);

// every pool the hook has opened: pool id -> launch token (currency0 is always native HYPE)
async function cloakPools(options: FetchOptions): Promise<Map<string, string>> {
  const toBlock = await options.getToBlock();
  const listed = await options.getLogs({ target: HOOK, eventAbi: LISTED, fromBlock: FACTORY_BLOCK, toBlock, cacheInCloud: true });
  return new Map(listed.map((l: any) => [String(l.id).toLowerCase(), String(l.token)]));
}

// the window's swaps in Cloak launch pools, fetched pool by pool: Elysium's PoolManager is too busy to read whole
async function cloakSwaps(options: FetchOptions) {
  const pools = await cloakPools(options);
  const out: { token: string; amount0: bigint; amount1: bigint; fee: bigint }[] = [];
  for (const [id, token] of pools) {
    const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP, topics: [SWAP_TOPIC, id] });
    for (const s of swaps) out.push({ token, amount0: BigInt(s.amount0), amount1: BigInt(s.amount1), fee: BigInt(s.fee) });
  }
  return out;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // launch pools: the LP fee is taken on the input side (a negative delta is what the swapper paid in)
  for (const s of await cloakSwaps(options)) {
    const [asset, paid] = s.amount0 < 0n ? [NATIVE, abs(s.amount0)] : [s.token, abs(s.amount1)];
    // v4 LP fees are in pips: 1_000_000 = 100% (Uniswap v4-core, LPFeeLibrary.MAX_LP_FEE)
    const fee = (paid * s.fee) / 1_000_000n;
    const toCloak = (fee * PROTOCOL_SHARE_BPS) / 10_000n; // basis points: 10_000 = 100%
    dailyFees.add(asset, fee, "Launch pool trading fees");
    dailyRevenue.add(asset, toCloak, "Launch pool trading fees");
    dailySupplySideRevenue.add(asset, fee - toCloak, "Launch pool trading fees to creators");
  }

  // launch fee on every settled raise
  const toBlock = await options.getToBlock();
  const launches = await options.getLogs({ target: FACTORY, eventAbi: LAUNCH_CREATED, fromBlock: FACTORY_BLOCK, toBlock, cacheInCloud: true });
  const auctions = launches.map((l: any) => l.auction);
  if (auctions.length) {
    // each auction keeps the launch fee rate it was created with (CloakAuction.launchFeeBps, from CloakConfig; 1.5%
    // for every launch so far) and settles at that rate
    const settled: any[][] = await options.getLogs({ targets: auctions, eventAbi: SETTLED, flatten: false });
    const settledAuctions = auctions.filter((_: string, i: number) => settled[i].length > 0);
    const feeBps = await options.api.multiCall({ abi: "uint16:launchFeeBps", calls: settledAuctions });
    let k = 0;
    settled.forEach((logs) => {
      if (!logs.length) return;
      const bps = BigInt(feeBps[k++]);
      for (const s of logs) {
        const fee = (BigInt(s.raised) * bps) / 10_000n;
        dailyFees.add(NATIVE, fee, "Launch fees");
        dailyRevenue.add(NATIVE, fee, "Launch fees");
      }
    });
  }

  // trade fee on private sales out of Cloak's vaults
  const routerFees = await options.getLogs({ targets: ROUTERS, eventAbi: ROUTER_FEE });
  const batchFees = await options.getLogs({ target: BATCHER, eventAbi: BATCH_FEE });
  for (const f of routerFees) {
    dailyFees.add(f.asset, f.amount, "Private trade fees");
    dailyRevenue.add(f.asset, f.amount, "Private trade fees");
  }
  for (const f of batchFees) {
    dailyFees.add(NATIVE, f.amount, "Private trade fees");
    dailyRevenue.add(NATIVE, f.amount, "Private trade fees");
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  // logs only, so hourly windows work
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-11-13", // Cloak v2's mainnet deploy (the factory's first block, 6033579)
  methodology: {
    Fees: "Trading fees in Cloak launch pools (Uniswap v4 pools on CloakV4Hook), the 1.5% launch fee on every settled raise, and the 0.25% fee on private sales out of Cloak's vaults.",
    Revenue: "Cloak's 20% of launch pool trading fees, all launch fees and all private trade fees, sent to Cloak's treasury.",
    ProtocolRevenue: "Same as revenue: everything Cloak earns goes to its treasury.",
    SupplySideRevenue: "The 80% of launch pool trading fees paid to each launch's creator.",
  },
  breakdownMethodology: {
    Fees: {
      "Launch pool trading fees": "The dynamic LP fee on every swap in a Cloak launch pool, taken on the input token.",
      "Launch fees": "The launch fee (1.5% so far, read from each auction) of the HYPE raised by every launch that settles.",
      "Private trade fees": "0.25% of what a private sale out of Cloak's launch or ecosystem vault brings, in HYPE or USDC.",
    },
    Revenue: {
      "Launch pool trading fees": "Cloak's 20% share of launch pool trading fees.",
      "Launch fees": "All launch fees go to Cloak's treasury.",
      "Private trade fees": "All private trade fees go to Cloak's treasury.",
    },
    SupplySideRevenue: {
      "Launch pool trading fees to creators": "The creator's 80% share of launch pool trading fees.",
    },
  },
};

export default adapter;
