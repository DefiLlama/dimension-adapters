import { api2, getProvider } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryClickhouse } from "../helpers/indexer";
import { METRIC } from "../helpers/metrics";

// Fynd AMM pools are Ekubo v3 pools that use Fynd's SignedExclusiveSwap extension, and Curve twocrypto-ng pools
// that use Fynd's swap policy.
// Docs: https://docs.fynd.xyz/get-started/fynd-amm
// Extension source: https://github.com/EkuboProtocol/evm-contracts/blob/main/src/extensions/SignedExclusiveSwap.sol
const CORE = "0x00000000000014aA86C5d3c41765bb24e11bd701";
const EXTENSION_V1 = "0x55b703eED01b35641963da2FB2E14885993605A3";
const EXTENSION = "0x550CFe1292d0D9c0d28f232b3F42Edb4439B1D09";

// LPs hold their positions through Ekubo's Positions contract, which keeps SWAP_PROTOCOL_FEE_X64 of collected fees.
const POSITIONS = "0x02D9876A21AF7545f8632C3af76eC90b5ad4b66D";
const POSITIONS_192_BIT_IDS = "0xA2971E0C37cFdb13aE8440A0C94Ef1A1af39e326";

type ChainConfig = { start: string; fromBlock: number; extensions: string[]; positions: string; swapLogs: "indexer" | "rpc" };
const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.ETHEREUM]: { start: "2026-08-05", fromBlock: 25689059, extensions: [EXTENSION_V1, EXTENSION], positions: POSITIONS, swapLogs: "indexer" },
  [CHAIN.ROBINHOOD]: { start: "2026-09-25", fromBlock: 72277109, extensions: [EXTENSION], positions: POSITIONS, swapLogs: "rpc" },
  [CHAIN.BASE]: { start: "2026-10-27", fromBlock: 53151641, extensions: [EXTENSION], positions: POSITIONS, swapLogs: "indexer" },
  [CHAIN.BSC]: { start: "2026-10-27", fromBlock: 130064169, extensions: [EXTENSION], positions: POSITIONS_192_BIT_IDS, swapLogs: "indexer" },
};

// Test pools that are not listed in the Fynd app.
const EXCLUDED_POOLS = new Set([
  "0x22c2b655277ac0d151ab5844d49f3ddf6118e555e35be89d3cf3f476647af38b", // ethereum USDC/WETH
  "0x29936f43df20cce7583ff081144b26fc8984cd38d3f413f04695640928729524", // robinhood USDG/UBIK
  "0xf893e7a59d7645501877e680332860a61f784332e7e722a5e9bb9a8cbad38656", // robinhood SPY/USDG
]);

// Curve twocrypto-ng pools with the Fynd policy. FyndPolicy emits FyndPolicyCreated(pool, version) in its constructor;
// this is the only such pool so far. Source: https://github.com/curvefi/twocrypto-ng/tree/fynd-policy
const CURVE_POOLS: Record<string, string[]> = {
  [CHAIN.ETHEREUM]: [
    "0x30059CF667721b6738938c7AFdAfe097511eFeBa", // USDC/WETH pilot pool, created in block 26484876
  ],
};
// Curve fee fractions use 10^10 precision.
const CURVE_FEE_PRECISION = 10n ** 10n;

const abis = {
  poolInitialized: "event PoolInitialized(bytes32 poolId, (address token0, address token1, bytes32 config) poolKey, int32 tick, uint96 sqrtRatio)",
  feesAccumulated: "event FeesAccumulated(bytes32 poolId, uint128 amount0, uint128 amount1)",
  poolStateUpdated: "event PoolStateUpdated(bytes32 indexed poolId, bytes32 poolState)",
  swapProtocolFee: "function SWAP_PROTOCOL_FEE_X64() view returns (uint64)",
  curveCoins: "function coins(uint256) view returns (address)",
  curveTokenExchange: "event TokenExchange(address indexed buyer, uint256 sold_id, uint256 tokens_sold, uint256 bought_id, uint256 tokens_bought, uint256 fee, uint256 price_scale)",
  curveReservedProfitFraction: "uint256:reserved_profit_fraction",
  curveAdminFee: "uint256:admin_fee",
};

// Fees are 64-bit fixed point fractions: 2^64 is 100%.
const Q64 = 2n ** 64n;
const UINT64_MASK = Q64 - 1n;
// Core logs every swap as an anonymous log0 of 116 bytes: locker (20) | poolId (32) | balanceUpdate (32) | stateAfter (32).
const SWAP_LOG_BYTES = 116;

const RPC_LOG_BLOCK_RANGE = 10_000;

const toInt128 = (value: bigint) => BigInt.asIntN(128, value);

async function getSwapLogData(options: FetchOptions, source: ChainConfig["swapLogs"]): Promise<string[]> {
  const [fromBlock, toBlock] = await Promise.all([options.getFromBlock(), options.getToBlock()]);
  if (source === "rpc") {
    const provider = getProvider(options.chain);
    const data: string[] = [];
    for (let from = fromBlock; from <= toBlock; from += RPC_LOG_BLOCK_RANGE) {
      const logs = await provider.getLogs({ address: CORE, fromBlock: from, toBlock: Math.min(from + RPC_LOG_BLOCK_RANGE - 1, toBlock) });
      logs.forEach((log) => { if (!log.topics.length) data.push(log.data); });
    }
    return data;
  }
  const core = CORE.toLowerCase();
  const rows = await queryClickhouse<{ data: string }>(`
    SELECT data FROM evm_indexer.logs
    PREWHERE chain = ${Number(options.api.chainId)} AND short_address = '${core.slice(0, 10)}' AND short_topic0 = ''
      AND address = '${core}' AND topic0 = ''
      AND block_number >= ${fromBlock} AND block_number <= ${toBlock}
  `);
  return rows.map(({ data }) => data);
}

const fetch = async (options: FetchOptions) => {
  const { fromBlock, extensions, positions, swapLogs } = chainConfig[options.chain];
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // The top 20 bytes of a pool config are its extension, so this finds every Fynd AMM pool on-chain.
  const extensionSet = new Set(extensions.map((extension) => BigInt(extension)));
  const initialized = await options.getLogs({ target: CORE, eventAbi: abis.poolInitialized, fromBlock, toBlock: await options.getToBlock(), cacheInCloud: true });
  const pools: Record<string, { token0: string; token1: string }> = {};
  initialized.forEach(({ poolId, poolKey }: any) => {
    const id = poolId.toLowerCase();
    if (!extensionSet.has(BigInt(poolKey.config) >> 96n) || EXCLUDED_POOLS.has(id)) return;
    pools[id] = { token0: poolKey.token0, token1: poolKey.token1 };
  });

  (await getSwapLogData(options, swapLogs)).forEach((data) => {
    const pool = pools["0x" + data.slice(42, 106)];
    if ((data.length - 2) / 2 !== SWAP_LOG_BYTES || !pool) return;
    const balanceUpdate = BigInt("0x" + data.slice(106, 170));
    const delta0 = toInt128(balanceUpdate >> 128n);
    const delta1 = toInt128(balanceUpdate);
    if (delta0 > 0n) dailyVolume.add(pool.token0, delta0);
    else if (delta1 > 0n) dailyVolume.add(pool.token1, delta1);
  });

  // Fees: the extension keeps its owner fee and then credits the LP share to the pool with Core.accumulateAsFees,
  // which emits FeesAccumulated. In the same transaction the extension emits PoolStateUpdated, whose state holds
  // the pool's owner fee in its low 64 bits, so each fee log is matched to the owner fee that applied to it.
  const feeLogs = await options.getLogs({ target: CORE, eventAbi: abis.feesAccumulated, onlyArgs: false });
  const fyndFeeLogs = feeLogs.filter(({ args }: any) => pools[args.poolId.toLowerCase()]);
  const stateLogs = await options.getLogs({ targets: extensions, eventAbi: abis.poolStateUpdated, onlyArgs: false });
  const ownerFees: Record<string, bigint> = {};
  stateLogs.forEach(({ args, transactionHash }: any) => {
    ownerFees[`${transactionHash.toLowerCase()}-${args.poolId.toLowerCase()}`] = BigInt(args.poolState) & UINT64_MASK;
  });
  // SWAP_PROTOCOL_FEE_X64 is immutable in Positions, so the latest block gives the rate for every period.
  const protocolFeeX64 = BigInt(await api2.abi.call({ chain: options.chain, target: positions, abi: abis.swapProtocolFee }));

  fyndFeeLogs.forEach(({ args: { poolId, amount0, amount1 }, transactionHash }: any) => {
    const id = poolId.toLowerCase();
    const { token0, token1 } = pools[id];
    const ownerFeeX64 = ownerFees[`${transactionHash.toLowerCase()}-${id}`];
    if (ownerFeeX64 === undefined) throw new Error(`fynd-amm: no PoolStateUpdated for pool ${id} in ${transactionHash}`);
    ([[token0, BigInt(amount0)], [token1, BigInt(amount1)]] as [string, bigint][]).forEach(([token, lpFees]) => {
      if (lpFees === 0n) return;
      // lpFees = swapFees × (1 − ownerFee), so the swap fee is grossed up from the LP share.
      const swapFees = (lpFees * Q64) / (Q64 - ownerFeeX64);
      const ekuboFees = (lpFees * protocolFeeX64) / Q64;
      dailyFees.add(token, swapFees, METRIC.SWAP_FEES);
      dailyRevenue.add(token, swapFees - lpFees, "Swap Fees To Fynd");
      dailySupplySideRevenue.add(token, lpFees - ekuboFees, METRIC.LP_FEES);
      dailySupplySideRevenue.add(token, ekuboFees, "Swap Fees To Ekubo Protocol");
    });
  });

  // Curve pools: TokenExchange gives the input amount and the swap fee, which the pool takes from the output token.
  // Swaps routed by Fynd pay the fee that Fynd signs for them, the others pay the pool's own fee; neither pays Fynd.
  // The pool books fee × reserved_profit_fraction × admin_fee to the Curve DAO at once and keeps the rest for LPs.
  const curvePools = CURVE_POOLS[options.chain] ?? [];
  if (curvePools.length) {
    const exchangeLogs = await options.getLogs({ targets: curvePools, eventAbi: abis.curveTokenExchange, flatten: false });
    const activePools = curvePools.filter((_, i) => exchangeLogs[i].length);
    if (activePools.length) {
      const logsByPool = exchangeLogs.filter((logs: any[]) => logs.length);
      const [coins0, coins1, reservedFractions, adminFees] = await Promise.all([
        options.toApi.multiCall({ abi: abis.curveCoins, calls: activePools.map((target) => ({ target, params: [0] })) }),
        options.toApi.multiCall({ abi: abis.curveCoins, calls: activePools.map((target) => ({ target, params: [1] })) }),
        options.toApi.multiCall({ abi: abis.curveReservedProfitFraction, calls: activePools }),
        options.toApi.multiCall({ abi: abis.curveAdminFee, calls: activePools }),
      ]);
      activePools.forEach((_, i) => {
        const coins = [coins0[i], coins1[i]];
        const daoShare = BigInt(reservedFractions[i]) * BigInt(adminFees[i]);
        logsByPool[i].forEach(({ sold_id, tokens_sold, bought_id, fee }: any) => {
          const boughtToken = coins[Number(bought_id)];
          const swapFees = BigInt(fee);
          const curveDaoFees = (swapFees * daoShare) / (CURVE_FEE_PRECISION * CURVE_FEE_PRECISION);
          dailyVolume.add(coins[Number(sold_id)], tokens_sold);
          dailyFees.add(boughtToken, swapFees, METRIC.SWAP_FEES);
          dailySupplySideRevenue.add(boughtToken, swapFees - curveDaoFees, METRIC.LP_FEES);
          dailySupplySideRevenue.add(boughtToken, curveDaoFees, "Swap Fees To Curve DAO");
        });
      });
    }
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const methodology = {
  Volume: "Input amount of every swap on Fynd AMM pools: Ekubo pools from Ekubo Core swap logs, Curve pools from their TokenExchange events. Three unlisted test pools are excluded.",
  Fees: "Swap fees paid by traders. On Ekubo pools, Fynd sets the fee of each swap and the SignedExclusiveSwap extension takes it from the output token. On Curve pools, swaps routed by Fynd pay the fee that Fynd signs, other swaps pay the pool fee, and the pool takes it from the output token.",
  UserFees: "Swap fees paid by traders.",
  Revenue: "The owner fee that Fynd keeps from each Ekubo pool swap fee (20% on current pools). Fynd keeps no fee on Curve pools.",
  ProtocolRevenue: "The owner fee that Fynd keeps from each Ekubo pool swap fee (20% on current pools). Fynd keeps no fee on Curve pools.",
  SupplySideRevenue: "The rest of the swap fee goes to the pool. On Ekubo pools, in-range LPs receive it, minus the Ekubo Positions protocol fee (10%) taken when they collect. On Curve pools, LPs receive it, minus the Curve DAO admin share (reserved_profit_fraction × admin_fee, 25% now).",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders on Fynd AMM pools.",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders on Fynd AMM pools.",
  },
  Revenue: {
    "Swap Fees To Fynd": "Owner fee kept by the SignedExclusiveSwap extension for Fynd.",
  },
  ProtocolRevenue: {
    "Swap Fees To Fynd": "Owner fee kept by the SignedExclusiveSwap extension for Fynd.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Swap fees earned by in-range liquidity providers after the Ekubo protocol fee.",
    "Swap Fees To Ekubo Protocol": "Ekubo Positions protocol fee on the fees that LPs collect.",
    "Swap Fees To Curve DAO": "Curve admin share of each Curve pool swap fee, booked to the Curve fee receiver.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  // Ekubo's and Curve's adapters also count these swaps, because Fynd AMM pools are Ekubo and Curve pools.
  doublecounted: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
