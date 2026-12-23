import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Cloak v2 on Elysium (chainId 99901). Cloak earns from four places, all paid in HYPE except part of the pool and trade fees:
//  - launch pools: every launch opens a Uniswap v4 pool on CloakV4Hook; the hook owns all of its liquidity and
//    splits the trading fees 80% to the launch's creator, 20% to Cloak
//  - launch fee: 1.5% of every settled raise (CloakAuction, made by CloakFactory)
//  - trade fee on private swaps: on sales out of Cloak's vaults, 0.25% until Dec 23, 2026 and 0.5% since (router and
//    batch rounds); on other swaps out of Gloam's vault, 0.25% since Dec 23, 2026
// Cloak's share goes to its treasury, or, from the contracts of Dec 12, 2026 on, to CloakBuyback, which keeps 40% for the
// treasury and buys $CLOAK with 60%: 75% of what it buys is burned and 25% goes to the treasury.
// Gloam also shares half of its own 0.5% exit fee with Cloak, paid off-chain each month: not counted.
// each set of launch contracts: its CloakConfig names who gets Cloak's share of the pool fees and the launch fees
const LAUNCH_SETS = [
  { factory: "0x01BbBA502E4a9bef60F261Cf04d8D04e48F2fB12", hook: "0x0df8E5771Cad0DEb29b7544b3bDe5A993D342a80", config: "0xbf9d133d2be0572c9ab94adcdb2d00ac8f0e3080", fromBlock: 6033579 }, // Nov 13, 2026
  { factory: "0xf2cdd24f52ec9332b2444dd88729a9514cb9c398", hook: "0xef1a6351886fc97635442afa271f574c51f72a80", config: "0x0334c4fc6749ca90c5cdd85d2f83338d83431376", fromBlock: 23463847 }, // Dec 12, 2026
  { factory: "0x22859119b5cd2b40b4d82de5002739a96800a2b9", hook: "0x7E763b81C51fdA6F68FF0AF18151404a451EAA80", config: "0xb720b921ce846cbffc10163f1eb55a83654fa0e9", fromBlock: 29989612 }, // Dec 23, 2026
];
const POOL_MANAGER = "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1"; // Uniswap v4 PoolManager on Elysium; Cloak's addresses: https://github.com/cloakonelysium-beep/Cloak/blob/main/docs/MAINNET-CONTRACTS.md
const ROUTERS = [
  "0x13de29b8801fcaba9d476c68869a4286cf3203b3", // CloakRouterV4
  "0xa0aed21d694809ade5b001d413c826ca63247818", // CloakLaunchSwapV4
  "0x6d7cae8b84992ac88c60f4e4c416ffdfd4ceb7d7", // CloakRouter, since Dec 12, 2026
  "0xf9e30f01ef3b385464a2267e928c8deab4de2b1d", // CloakRouter, since Dec 23, 2026
];
const BATCHERS = [
  "0xabc13cb154e5c708600d54622bc37fb4ec14b16a", // CloakGloamBatcherV4
  "0x6f648cb063401484df2ada3025358e22a81b1afa", // CloakBatcher, since Dec 12, 2026
  "0xa0e2346a5b54bb02e1e6d5c1b9b1d3ad1c198a8f", // CloakBatcher, since Dec 23, 2026
];
const BUYBACKS = new Set([
  "0xc860facc4c66b4069d7dc899fb46afd3554f5dcb", // CloakBuyback, since Dec 12, 2026
  "0xd4ad21a5d1e6bb5ec6f9da1d461bef1d2011461d", // CloakBuyback, since Dec 23, 2026
]);
const CLOAK = "0x5ded55d1b995088658fd9cd7c4df7d7005a8d877"; // $CLOAK: CloakBuyback burns all of it that arrives as a fee
const BURNED_BPS = 4500n; // CloakBuyback: 60% of revenue buys $CLOAK, 75% of what it buys is burned
const NATIVE = "0x0000000000000000000000000000000000000000";
const PROTOCOL_SHARE_BPS = 2000n; // Cloak's 20% of launch-pool fees (CloakV4Hook, docs/RULES.md)

const LISTED = "event Listed(address indexed token, bytes32 indexed id, address market, address feeTo, uint160 sqrtPriceX96, uint128 liquidity, uint256 hype, uint256 tokens)";
const SWAP = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const LAUNCH_CREATED = "event LaunchCreated(uint256 indexed index, address indexed auction, address indexed token, address creator, address launchpad, string name, string symbol, uint256 creatorAlloc, string metadataURI, address vesting, uint64 vestEnd)";
const SETTLED = "event Settled(uint16 clearingTick, uint256 clearingPrice, uint256 sold, uint256 raised)";
const ROUTER_FEE = "event TradeFeePaid(bytes32 indexed id, address indexed asset, address indexed to, uint256 amount)";
const BATCH_FEE = "event TradeFeePaid(address indexed token, uint64 indexed round, address indexed to, uint256 amount)";

const POOLS_PER_CALL = 100;
const FEE_UNITS = 1_000_000n; // v4 LP fees are in pips: 1_000_000 = 100% (Uniswap v4-core, LPFeeLibrary.MAX_LP_FEE)

// the window's swaps in a set's launch pools: every pool its hook has opened (currency0 is always native HYPE), read
// from the PoolManager by pool id (topic1), a batch of ids per call
async function cloakSwaps(options: FetchOptions, set: (typeof LAUNCH_SETS)[number], toBlock: number) {
  const listed = await options.getLogs({ target: set.hook, eventAbi: LISTED, fromBlock: set.fromBlock, toBlock, cacheInCloud: true });
  const pools = [...new Set(listed.map((l: any) => String(l.id).toLowerCase()))];
  const out: { amount0: bigint; fee: bigint }[] = [];
  for (let i = 0; i < pools.length; i += POOLS_PER_CALL) {
    const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP, topics: [SWAP_TOPIC, pools.slice(i, i + POOLS_PER_CALL)] as any });
    for (const s of swaps) out.push({ amount0: BigInt(s.amount0), fee: BigInt(s.fee) });
  }
  return out;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Cloak's own share of a fee, split by who it was paid to: all of it to the treasury, or part burned by CloakBuyback
  const addRevenue = (asset: string, amount: bigint, to: string, label: string) => {
    let burned = 0n;
    if (BUYBACKS.has(to.toLowerCase())) burned = asset.toLowerCase() === CLOAK ? amount : (amount * BURNED_BPS) / 10_000n;
    dailyRevenue.add(asset, amount, label);
    dailyProtocolRevenue.add(asset, amount - burned, label);
    dailyHoldersRevenue.add(asset, burned, label);
  };

  const toBlock = await options.getToBlock();
  for (const set of LAUNCH_SETS) {
    if (set.fromBlock > toBlock) continue;
    const swaps = await cloakSwaps(options, set, toBlock);
    const launches = await options.getLogs({ target: set.factory, eventAbi: LAUNCH_CREATED, fromBlock: set.fromBlock, toBlock, cacheInCloud: true });
    if (!swaps.length && !launches.length) continue;
    const feeTo = await options.api.call({ abi: "address:feeRecipient", target: set.config });

    // launch pools: the LP fee is taken on the input side (a negative delta is what the swapper paid in). Launch tokens
    // have no price feed, so every fee is valued in HYPE:
    //  - buy (HYPE in): the fee is part of the HYPE paid in
    //  - sale (launch token in): the fee is taken in the launch token; the HYPE paid out is what the rest of the input
    //    bought, so the fee is worth hypeOut x fee / (1 - fee). The hook's fee is never above 50%.
    for (const s of swaps) {
      const fee = s.amount0 < 0n ? (-s.amount0 * s.fee) / FEE_UNITS : (s.amount0 * s.fee) / (FEE_UNITS - s.fee);
      const toCloak = (fee * PROTOCOL_SHARE_BPS) / 10_000n; // basis points: 10_000 = 100%
      dailyFees.add(NATIVE, fee, "Launch pool trading fees");
      addRevenue(NATIVE, toCloak, feeTo, "Launch pool trading fees to Cloak");
      dailySupplySideRevenue.add(NATIVE, fee - toCloak, "Launch pool trading fees to creators");
    }

    // launch fee on every settled raise
    const auctions = launches.map((l: any) => l.auction);
    if (!auctions.length) continue;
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
        addRevenue(NATIVE, fee, feeTo, "Launch fees");
      }
    });
  }

  // trade fees on private swaps
  const routerFees = await options.getLogs({ targets: ROUTERS, eventAbi: ROUTER_FEE });
  const batchFees = await options.getLogs({ targets: BATCHERS, eventAbi: BATCH_FEE });
  for (const f of routerFees) {
    dailyFees.add(f.asset, f.amount, "Private trade fees");
    addRevenue(f.asset, BigInt(f.amount), f.to, "Private trade fees");
  }
  for (const f of batchFees) {
    dailyFees.add(NATIVE, f.amount, "Private trade fees");
    addRevenue(NATIVE, BigInt(f.amount), f.to, "Private trade fees");
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  // logs only, so hourly windows work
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
