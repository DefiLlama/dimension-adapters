import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

// Addresses: https://github.com/cloakonelysium-beep/Cloak/blob/main/docs/MAINNET-CONTRACTS.md
// Gloam also shares half of its own 0.5% exit fee with Cloak, paid off-chain each month: not counted.

// CloakConfig names who receives Cloak's share of the set's pool fees and launch fees
const LAUNCH_SETS = [
  { factory: "0x01BbBA502E4a9bef60F261Cf04d8D04e48F2fB12", hook: "0x0df8E5771Cad0DEb29b7544b3bDe5A993D342a80", config: "0xbf9d133d2be0572c9ab94adcdb2d00ac8f0e3080" },
  { factory: "0xf2cdd24f52ec9332b2444dd88729a9514cb9c398", hook: "0xef1a6351886fc97635442afa271f574c51f72a80", config: "0x0334c4fc6749ca90c5cdd85d2f83338d83431376" },
  { factory: "0x22859119b5cd2b40b4d82de5002739a96800a2b9", hook: "0x7E763b81C51fdA6F68FF0AF18151404a451EAA80", config: "0xb720b921ce846cbffc10163f1eb55a83654fa0e9" },
];
const FIRST_FACTORY_BLOCK = 6033579;
const POOL_MANAGER = "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1"; // Uniswap v4 PoolManager
const ROUTERS = [
  "0x13de29b8801fcaba9d476c68869a4286cf3203b3", // CloakRouterV4
  "0xa0aed21d694809ade5b001d413c826ca63247818", // CloakLaunchSwapV4
  "0x6d7cae8b84992ac88c60f4e4c416ffdfd4ceb7d7", // CloakRouter
  "0xf9e30f01ef3b385464a2267e928c8deab4de2b1d", // CloakRouter
];
const BATCHERS = [
  "0xabc13cb154e5c708600d54622bc37fb4ec14b16a", // CloakGloamBatcherV4
  "0x6f648cb063401484df2ada3025358e22a81b1afa", // CloakBatcher
  "0xa0e2346a5b54bb02e1e6d5c1b9b1d3ad1c198a8f", // CloakBatcher
];
const BUYBACKS = new Set([
  "0xc860facc4c66b4069d7dc899fb46afd3554f5dcb", // CloakBuyback
  "0xd4ad21a5d1e6bb5ec6f9da1d461bef1d2011461d", // CloakBuyback
]);
const CLOAK = "0x5ded55d1b995088658fd9cd7c4df7d7005a8d877"; // CloakBuyback burns all $CLOAK it receives as fees
const BURNED_BPS = 4500n; // CloakBuyback: 60% of revenue buys $CLOAK (TREASURY_BPS 4000), 75% of that is burned (BURN_BPS 7500)
const PROTOCOL_SHARE_BPS = 2000n; // Cloak's 20% of launch-pool fees (CloakV4Hook, docs/RULES.md)
const BPS = 10_000n;
const FEE_UNITS = 1_000_000n; // v4 LP fees are in pips: 1_000_000 = 100% (Uniswap v4-core, LPFeeLibrary.MAX_LP_FEE)
const POOLS_PER_CALL = 100;
const HYPE = ADDRESSES.null;

const LISTED = "event Listed(address indexed token, bytes32 indexed id, address market, address feeTo, uint160 sqrtPriceX96, uint128 liquidity, uint256 hype, uint256 tokens)";
const SWAP = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const LAUNCH_CREATED = "event LaunchCreated(uint256 indexed index, address indexed auction, address indexed token, address creator, address launchpad, string name, string symbol, uint256 creatorAlloc, string metadataURI, address vesting, uint64 vestEnd)";
const SETTLED = "event Settled(uint16 clearingTick, uint256 clearingPrice, uint256 sold, uint256 raised)";
const ROUTER_FEE = "event TradeFeePaid(bytes32 indexed id, address indexed asset, address indexed to, uint256 amount)";
const BATCH_FEE = "event TradeFeePaid(address indexed token, uint64 indexed round, address indexed to, uint256 amount)";

// every launch pool and auction so far, with the address that receives Cloak's share of its fees
async function getLaunches(options: FetchOptions) {
  const toBlock = await options.getToBlock();
  const scan = { fromBlock: FIRST_FACTORY_BLOCK, toBlock, flatten: false, cacheInCloud: true };
  const listed: any[][] = await options.getLogs({ targets: LAUNCH_SETS.map((set) => set.hook), eventAbi: LISTED, ...scan });
  const created: any[][] = await options.getLogs({ targets: LAUNCH_SETS.map((set) => set.factory), eventAbi: LAUNCH_CREATED, ...scan });

  // only sets with launches: a config can't be read before it was deployed
  const usedSets = LAUNCH_SETS.map((set, i) => ({ config: set.config, listed: listed[i], created: created[i] })).filter((set) => set.created.length);
  const feeRecipients: string[] = await options.api.multiCall({ abi: "address:feeRecipient", calls: usedSets.map((set) => set.config) });

  const poolFeeTo = new Map<string, string>();
  const auctions: { auction: string; feeTo: string }[] = [];
  usedSets.forEach((set, i) => {
    set.listed.forEach((log) => poolFeeTo.set(String(log.id).toLowerCase(), feeRecipients[i]));
    set.created.forEach((log) => auctions.push({ auction: log.auction, feeTo: feeRecipients[i] }));
  });
  return { poolFeeTo, auctions };
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const addRevenue = (asset: string, amount: bigint, to: string, label: string) => {
    let burned = 0n;
    if (BUYBACKS.has(to.toLowerCase())) burned = asset.toLowerCase() === CLOAK ? amount : (amount * BURNED_BPS) / BPS;
    dailyRevenue.add(asset, amount, label);
    dailyProtocolRevenue.add(asset, amount - burned, label);
    dailyHoldersRevenue.add(asset, burned, label);
  };

  const { poolFeeTo, auctions } = await getLaunches(options);

  const pools = [...poolFeeTo.keys()];
  for (let i = 0; i < pools.length; i += POOLS_PER_CALL) {
    const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP, topics: [SWAP_TOPIC, pools.slice(i, i + POOLS_PER_CALL)] as any });
    for (const swap of swaps) {
      // currency0 is native HYPE. Launch tokens have no price, so a sale's fee is valued from the HYPE paid out, which is net of the fee
      const hype = BigInt(swap.amount0);
      const lpFee = BigInt(swap.fee);
      const fee = hype < 0n ? (-hype * lpFee) / FEE_UNITS : (hype * lpFee) / (FEE_UNITS - lpFee);
      const toCloak = (fee * PROTOCOL_SHARE_BPS) / BPS;
      dailyFees.add(HYPE, fee, "Launch pool trading fees");
      addRevenue(HYPE, toCloak, poolFeeTo.get(String(swap.id).toLowerCase())!, "Launch pool trading fees to Cloak");
      dailySupplySideRevenue.add(HYPE, fee - toCloak, "Launch pool trading fees to creators");
    }
  }

  if (auctions.length) {
    const settledLogs: any[][] = await options.getLogs({ targets: auctions.map(({ auction }) => auction), eventAbi: SETTLED, flatten: false });
    const settled = auctions.flatMap(({ auction, feeTo }, i) => settledLogs[i].map((log) => ({ auction, feeTo, raised: BigInt(log.raised) })));
    const launchFeeBps: string[] = await options.api.multiCall({ abi: "uint16:launchFeeBps", calls: settled.map(({ auction }) => auction) });
    settled.forEach(({ feeTo, raised }, i) => {
      const fee = (raised * BigInt(launchFeeBps[i])) / BPS;
      dailyFees.add(HYPE, fee, "Launch fees");
      addRevenue(HYPE, fee, feeTo, "Launch fees");
    });
  }

  const routerFees = await options.getLogs({ targets: ROUTERS, eventAbi: ROUTER_FEE });
  const batchFees = await options.getLogs({ targets: BATCHERS, eventAbi: BATCH_FEE });
  for (const log of routerFees) {
    dailyFees.add(log.asset, log.amount, "Private trade fees");
    addRevenue(log.asset, BigInt(log.amount), log.to, "Private trade fees");
  }
  for (const log of batchFees) {
    dailyFees.add(HYPE, log.amount, "Private trade fees");
    addRevenue(HYPE, BigInt(log.amount), log.to, "Private trade fees");
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-11-13", // Cloak v2's mainnet deploy (the factory's first block, 6033579)
  methodology: {
    Fees: "Trading fees in Cloak launch pools (Uniswap v4 pools on CloakV4Hook), the 1.5% launch fee on every settled raise, and the trade fee on private swaps: 0.5% on sales out of Cloak's vaults (0.25% before Dec 23, 2026), and 0.25% on other swaps out of Gloam's vault since Dec 23, 2026.",
    Revenue: "Cloak's 20% of launch pool trading fees, all launch fees and all private trade fees.",
    ProtocolRevenue: "The part of Cloak's fees its treasury keeps: all of it from the contracts before Dec 12, 2026, and 55% from the contracts since, whose fees go to the CloakBuyback contract.",
    HoldersRevenue: "The part of Cloak's fees that buys and burns $CLOAK: 45% of what the CloakBuyback contract receives (it spends 60% on $CLOAK and burns 75% of what it buys), and all $CLOAK it receives as fees.",
    SupplySideRevenue: "The 80% of launch pool trading fees paid to each launch's creator.",
  },
  breakdownMethodology: {
    Fees: {
      "Launch pool trading fees": "The dynamic LP fee on every swap in a Cloak launch pool, taken on the input token and valued in HYPE.",
      "Launch fees": "The launch fee (1.5% so far, read from each auction) of the HYPE raised by every launch that settles.",
      "Private trade fees": "The fee on private swaps through Cloak's router and batch rounds, 0.25% or 0.5% of the swap.",
    },
    Revenue: {
      "Launch pool trading fees to Cloak": "Cloak's 20% share of launch pool trading fees.",
      "Launch fees": "All launch fees go to Cloak.",
      "Private trade fees": "All private trade fees go to Cloak.",
    },
    ProtocolRevenue: {
      "Launch pool trading fees to Cloak": "The treasury's part of Cloak's 20% share of launch pool trading fees.",
      "Launch fees": "The treasury's part of the launch fees.",
      "Private trade fees": "The treasury's part of the private trade fees.",
    },
    HoldersRevenue: {
      "Launch pool trading fees to Cloak": "The part of Cloak's 20% share of launch pool trading fees that buys and burns $CLOAK.",
      "Launch fees": "The part of the launch fees that buys and burns $CLOAK.",
      "Private trade fees": "The part of the private trade fees that buys and burns $CLOAK.",
    },
    SupplySideRevenue: {
      "Launch pool trading fees to creators": "The creator's 80% share of launch pool trading fees.",
    },
  },
};

export default adapter;
