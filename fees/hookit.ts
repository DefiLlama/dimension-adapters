import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// hookit (https://www.hookit.fun): every launched coin trades in its own Uniswap v4 pool behind a hookit hook. The hooks
// only accept pools created by hookit's factories, so a hook's own logs identify every hookit pool.
// The pools sit in the Uniswap v4 PoolManager (dexs/uniswap-v4 counts their volume), hence fees only and doublecounted.
//
// The pools have a 0% LP fee. The hook takes the whole fee in the pair asset inside beforeSwap, as an ERC-6909 claim minted
// to it by the PoolManager, then emits FeesDistributed with the split. The claim is the exact fee paid by the trader (1% base
// fee, plus the coin's own tax and the launch-time sniper tax when set), so no rate is assumed here.
// Base fee split (ProtocolConstants.splitBaseFee in the hooks' verified source): 60% creator / 10% $HKT holders / 30%
// protocol, or 70/10/20 for coins launched through a partner launchpad. The coin's own tax funds that coin's modules only.
const POOL_MANAGER = "0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32"; // Uniswap v4 on Ink
const HKT = "0xcf010BA185Fd6ee6027b141e2C32614D673f8258"; // $HKT, hookit's token (launched on hookit itself)
const NULL = "0x0000000000000000000000000000000000000000";

// Every hook hookit has used since its public launch (2026-09-21), listed in https://www.hookit.fun/docs
const HOOKS = [
  // current factories
  "0xCc3481b6Dbae518fb710447F8b0c6E67302F3ffF",
  "0xE6486Ee5C2004D070443b29B5Cf4672133523FFf",
  "0x86e981aCe694567edDf6EA362FC826F0752DfFFF",
  "0x3A1A3782808868ff2228B7a0248Be416E19fBffF",
  "0x8C7bcD647CC0A0fC98bee8574D602Be5BC9b7fFf",
  // earlier factories, their coins still trade
  "0x8a29B2c508007707bbFF1814386AA968bbeCbFff",
  "0x4b533C432516FC1Be4b0bAEFe6BFF0942AD87FfF",
  "0x1eeE7628D070280da1b676C04D358D68b36F3fFf",
  "0xdBBaD8a4c59c2866036852a2763B792B2Bc8bFFf",
  "0x4de033ab877c170c8A526F5A530F454990fF3FFf",
  "0xBD7E7815C640a67cAbD9a93A15D1f250AAeeaAc8", // $HKT's own pool is here
  "0x7C629422e9ac982CE72323D48EAD94fCC092AaC8",
  "0x33200D9521ed99afBda8575f05348A583c7aaac8",
];
// hookit's $HKT buyback contracts: they buy in the $HKT pool with fees already counted, so the fee on those buys is skipped
const BUYBACK_BURNERS = [
  "0xdc0ee353f7e3c13f4f100ddf902c1Ec82C165e83",
  "0x537a2089519c5fD884D80A10aEE194Bd9471A0D2",
];

// OPS_SHARE_BPS = 2000 in both ProtocolRevenueDistributor contracts: 20% of the protocol share is kept for operations, the
// other 80% buys back and burns $HKT
const OPS_BPS = 2000n;
const BPS = 10000n;

// creatorAmount already includes buybackAmount. The $HKT holders' share and the plugins' share are not in this event.
const FEES_DISTRIBUTED = "event FeesDistributed(bytes32 indexed poolId, uint256 creatorAmount, uint256 protocolAmount, uint256 floorAmount, uint256 buybackAmount, uint256 autoBurnAmount, uint256 deepenLpsAmount, uint256 holderAirdropAmount)";
const PLUGIN_CREDITED = "event PluginAllotmentCredited(bytes32 indexed id, uint256 amount, uint256 accX64)";
const CLAIM_TRANSFER = "event Transfer(address caller, address indexed from, address indexed to, uint256 indexed id, uint256 amount)";
const CLAIM_TRANSFER_TOPIC = "0x1b3d7edb2e9c0b0e7c525b20aaaef0f5940d2ed71663c7d39266ecafac728859";
const ZERO_TOPIC = "0x0000000000000000000000000000000000000000000000000000000000000000";
const BUYBACK_BURNED = "event BuybackBurned(address indexed assetIn, uint256 amountIn, uint256 ethSwapped, uint256 hktBurned, int24 referenceTick, address indexed caller)";
const LAUNCH_STATE = "function launchState(bytes32 poolId) view returns ((address creator, address token, address quote, uint64 launchTimestamp, int24 tickLower, int24 tickUpper, uint128 seedLiquidity, bool tokenIsCurrency0, bool initialized))";

const LABELS = {
  SWAP: "Swap Fees",
  OPS: "Swap Fees To Operations",
  BUYBACK: "HKT Buyback And Burn",
  HKT_POOL_BURN: "HKT Pool Auto Burn",
  HKT_HOLDERS: "Swap Fees To HKT Holders",
  CREATORS: "Swap Fees To Coin Creators",
  MODULES: "Swap Fees To Coin Modules",
};

const lower = (value: any) => String(value).toLowerCase();

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const add = (balances: any, quote: string, amount: bigint, label: string) => {
    if (amount === 0n) return;
    if (quote === NULL) balances.addGasToken(amount, label);
    else balances.add(quote, amount, label);
  };

  const splits = await options.getLogs({ targets: HOOKS, eventAbi: FEES_DISTRIBUTED, onlyArgs: false });
  const plugins = await options.getLogs({ targets: HOOKS, eventAbi: PLUGIN_CREDITED, onlyArgs: false });
  const mints = await options.getLogs({ target: POOL_MANAGER, eventAbi: CLAIM_TRANSFER, topics: [CLAIM_TRANSFER_TOPIC, ZERO_TOPIC], onlyArgs: false });
  const buybacks = await options.getLogs({ targets: BUYBACK_BURNERS, eventAbi: BUYBACK_BURNED, onlyArgs: false });
  const buybackTxs = new Set(buybacks.map((log: any) => lower(log.transactionHash)));

  // the pair asset and coin of each pool that paid a fee in the window
  const poolKeyOf = (log: any, id: any) => `${lower(log.address)}-${lower(id)}`;
  const poolKeys = [...new Set(splits.map((log: any) => poolKeyOf(log, log.args.poolId)))] as string[];
  const states = await options.api.multiCall({
    abi: LAUNCH_STATE,
    calls: poolKeys.map((key) => ({ target: key.split("-")[0], params: [key.split("-")[1]] })),
  });
  const pools: Record<string, { token: string; quote: string }> = {};
  poolKeys.forEach((key, i) => {
    if (lower(states[i].token) === NULL) throw new Error(`hookit: the hook has no pool ${key}`);
    pools[key] = { token: lower(states[i].token), quote: lower(states[i].quote) };
  });

  // claims minted to a hook, by transaction, hook and currency
  const hookSet = new Set(HOOKS.map(lower));
  const claims: Record<string, { logIndex: number; amount: bigint }[]> = {};
  for (const log of mints) {
    const hook = lower(log.args.to);
    if (!hookSet.has(hook)) continue;
    const key = `${lower(log.transactionHash)}-${hook}-${BigInt(log.args.id)}`;
    (claims[key] ??= []).push({ logIndex: Number(log.logIndex), amount: BigInt(log.args.amount) });
  }

  const totals: Record<string, { fee: bigint; creator: bigint; protocol: bigint; burn: bigint; modules: bigint; plugins: bigint }> = {};
  for (const key of poolKeys) totals[key] = { fee: 0n, creator: 0n, protocol: 0n, burn: 0n, modules: 0n, plugins: 0n };

  for (const log of splits) {
    const tx = lower(log.transactionHash);
    if (buybackTxs.has(tx)) continue;
    const key = poolKeyOf(log, log.args.poolId);
    // the fee is the last claim in the pair asset minted to the hook before the split event (later ones are module refunds)
    const candidates = (claims[`${tx}-${lower(log.address)}-${BigInt(pools[key].quote)}`] ?? []).filter((claim) => claim.logIndex < Number(log.logIndex));
    if (!candidates.length) throw new Error(`hookit: no fee claim found for a split in ${tx}`);
    const total = totals[key];
    total.fee += candidates.reduce((last, claim) => (claim.logIndex > last.logIndex ? claim : last)).amount;
    total.creator += BigInt(log.args.creatorAmount);
    total.protocol += BigInt(log.args.protocolAmount);
    total.burn += BigInt(log.args.autoBurnAmount);
    total.modules += BigInt(log.args.floorAmount) + BigInt(log.args.deepenLpsAmount) + BigInt(log.args.holderAirdropAmount);
  }
  for (const log of plugins) {
    const total = totals[poolKeyOf(log, log.args.id)];
    if (total && !buybackTxs.has(lower(log.transactionHash))) total.plugins += BigInt(log.args.amount);
  }

  for (const key of poolKeys) {
    const { token, quote } = pools[key];
    const { fee, creator, protocol, burn, modules, plugins } = totals[key];
    // what the hook keeps out of the event: the 10% that buys the coin for $HKT holders
    const hktHolders = fee - creator - protocol - burn - modules - plugins;
    if (hktHolders < 0n) throw new Error(`hookit: the split of pool ${key} is above its fees`);
    const ops = (protocol * OPS_BPS) / BPS;
    const isHktPool = token === lower(HKT);

    add(dailyFees, quote, fee, LABELS.SWAP);

    add(dailyRevenue, quote, ops, LABELS.OPS);
    add(dailyProtocolRevenue, quote, ops, LABELS.OPS);
    add(dailyRevenue, quote, protocol - ops, LABELS.BUYBACK);
    add(dailyHoldersRevenue, quote, protocol - ops, LABELS.BUYBACK);
    add(dailyRevenue, quote, hktHolders, LABELS.HKT_HOLDERS);
    add(dailyHoldersRevenue, quote, hktHolders, LABELS.HKT_HOLDERS);

    // the $HKT pool's own burn module burns $HKT; any other coin's burn benefits that coin
    if (isHktPool) {
      add(dailyRevenue, quote, burn, LABELS.HKT_POOL_BURN);
      add(dailyHoldersRevenue, quote, burn, LABELS.HKT_POOL_BURN);
    }
    add(dailySupplySideRevenue, quote, creator, LABELS.CREATORS);
    add(dailySupplySideRevenue, quote, modules + plugins + (isHktPool ? 0n : burn), LABELS.MODULES);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const SWAP_TEXT = "The 1% base fee on every trade, plus the tax a coin set at launch and the temporary sniper tax on early buys.";
const OPS_TEXT = "20% of hookit's share of the base fee, kept for operations.";
const BUYBACK_TEXT = "80% of hookit's share of the base fee, used to buy back and burn HKT.";
const HKT_BURN_TEXT = "The part of the HKT pool's own trading fees that buys and burns HKT.";
const HKT_HOLDERS_TEXT = "10% of the base fee, used to buy the traded coin and distribute it to HKT holders.";

const methodology = {
  Fees: "Trading fees paid on coins launched on hookit: a 1% base fee on every trade, plus each coin's own tax and the temporary sniper tax on early buys. Fees on hookit's own HKT buybacks and on the retired bonding curve launches are excluded.",
  UserFees: "Trading fees paid by traders on coins launched on hookit: the 1% base fee, each coin's own tax and the temporary sniper tax on early buys.",
  Revenue: "hookit's share of the base fee (30%, or 20% on coins launched through partner launchpads), the 10% of the base fee distributed to HKT holders, and the part of the HKT pool's fees that burns HKT.",
  ProtocolRevenue: "20% of hookit's share of the base fee, kept for operations.",
  HoldersRevenue: "80% of hookit's share of the base fee, used to buy back and burn HKT, plus the 10% of the base fee distributed to HKT holders and the part of the HKT pool's fees that burns HKT.",
  SupplySideRevenue: "Fees paid to coin creators and partner launchpads, and fees that fund each coin's own features, such as its burns, liquidity, holder rewards and games.",
};

const breakdownMethodology = {
  Fees: { [LABELS.SWAP]: SWAP_TEXT },
  UserFees: { [LABELS.SWAP]: SWAP_TEXT },
  Revenue: {
    [LABELS.OPS]: OPS_TEXT,
    [LABELS.BUYBACK]: BUYBACK_TEXT,
    [LABELS.HKT_HOLDERS]: HKT_HOLDERS_TEXT,
    [LABELS.HKT_POOL_BURN]: HKT_BURN_TEXT,
  },
  ProtocolRevenue: { [LABELS.OPS]: OPS_TEXT },
  HoldersRevenue: {
    [LABELS.BUYBACK]: BUYBACK_TEXT,
    [LABELS.HKT_HOLDERS]: HKT_HOLDERS_TEXT,
    [LABELS.HKT_POOL_BURN]: HKT_BURN_TEXT,
  },
  SupplySideRevenue: {
    [LABELS.CREATORS]: "Share of the base fee paid to a coin's creator or partner launchpad, or routed to that coin's buyback.",
    [LABELS.MODULES]: "Fees that fund a coin's own features: burns, deeper liquidity, price floor, holder rewards and games.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-09-21",
  doublecounted: true, // the pools sit in the Uniswap v4 PoolManager, which dexs/uniswap-v4 also tracks
  methodology,
  breakdownMethodology,
};

export default adapter;
