import ADDRESSES from '../../helpers/coreAssets.json'
import { id } from "ethers";
import { FetchOptions, IJSON, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { assertIndexed, indexerLogFilter, indexerWindow, queryClickhouse } from "../../helpers/indexer";
import { addOneToken } from "../../helpers/prices";
import { filterPools } from "../../helpers/uniswap";
import { METRIC } from "../../helpers/metrics";
import { addTokensReceived } from "../../helpers/token";

const factories = [
  "0x0c37a24F5D23A486FA692d1500881d698B1F77a4", // old
  "0xA5aAb3F0c6EeadF30Ef1D3Eb997108E976351feB", // new
];

const lpLockers = [
  "0x31ca5E101941A93A7DD6d0497928700625CF54B5", // old
  "0x736D76699C26D0d966744cAe304C000d471f7F35", // new
];

const BURNER_WALLETS = ["0xda4bcee76b29efec9697fcf663601c2042043968", "0x5795d227dcc305afe212bef18e81b111def7c324"];
const PONS_TOKEN = ADDRESSES.robinhood.PONS;
const DEAD_ADDRESS = "0x000000000000000000000000000000000000dEaD";

//https://docs.ponsfamily.com/#fees
const MIN_TVL = 0;
const SWAP_FEE = 1 / 100;
const FROM_BLOCK = 8600612;
const LAUNCH_FEE_ETH = 0.0005;
const UNISWAP_FEE_SWITCH_DATE = "2026-07-27";
const UNISWAP_FEE_SHARE_1_PERCENT_TIER = 1/6;

const tokenLaunchedEvent =
  "event TokenLaunched(address indexed token, address indexed deployer, address indexed dexFactory, address pairToken, address pool, uint256 dexId, uint256 launchConfigId, uint256 positionId, uint256 restrictionsEndBlock, uint256 initialBuyAmount)";

const TOKEN_LAUNCHED_TOPIC = id("TokenLaunched(address,address,address,address,address,uint256,uint256,uint256,uint256,uint256)");
const SWAP_TOPIC = id("Swap(address,address,int256,int256,uint160,uint128,int24)");

// swapped amounts per launched Uniswap v3 pool. The pool list stays in the query: it is too long to send as addresses
const buildSwapsQuery = (options: FetchOptions) => `
    SELECT
      address AS pool,
      toString(sum(abs(reinterpretAsInt256(reverse(unhex(substring(data, 3, 64))))))) AS amount0,
      toString(sum(abs(reinterpretAsInt256(reverse(unhex(substring(data, 67, 64))))))) AS amount1
    FROM evm_indexer.logs
    WHERE chain = ${options.api.chainId} AND ${indexerWindow(options)}
      AND short_topic0 = '${SWAP_TOPIC.slice(0, 10)}' AND topic0 = '${SWAP_TOPIC}'
      AND address IN (
        SELECT concat('0x', substring(data, 91, 40))
        FROM evm_indexer.logs
        WHERE chain = ${options.api.chainId} AND (${factories.map((factory) => `(${indexerLogFilter(factory, TOKEN_LAUNCHED_TOPIC)})`).join(" OR ")})
      )
    GROUP BY pool`;

async function fetch(options: FetchOptions) {
  const feesFromSwap = options.createBalances();
  const swapFeesToCreator = options.createBalances();
  const swapFeesToProtocol = options.createBalances();

  const protocolFeeShares = await options.api.multiCall({
    calls: lpLockers,
    abi: "uint256:protocolFeeShare",
  });

  const tokenLaunchedLogs = await options.getLogs({
    targets: factories,
    eventAbi: tokenLaunchedEvent,
    flatten: false,
    cacheInCloud: true,
    fromBlock: FROM_BLOCK,
  });

  const tokensLaunchedToday = await options.getLogs({
    targets: factories,
    eventAbi: tokenLaunchedEvent,
    flatten: true,
  });

  const poolsFromNewFactory = new Set(
    (tokenLaunchedLogs[1] ?? []).map((log: any) => log.pool.toLowerCase())
  );

  const pairObject: IJSON<string[]> = {};
  for (const logs of tokenLaunchedLogs) {
    for (const log of logs ?? []) {
      // the pool's own token order: lowercase addresses sort like their numeric value, checksummed ones don't
      pairObject[log.pool.toLowerCase()] = [log.token.toLowerCase(), log.pairToken.toLowerCase()].sort();
    }
  }

  const filteredPairs = await filterPools({
    api: options.api,
    pairs: pairObject,
    createBalances: options.createBalances,
    minUSDValue: MIN_TVL,
    maxPairSize: 100_000,
  });

  const filteredPools = new Set(Object.keys(filteredPairs));
  if (!filteredPools.size) {
    return {
      dailyFees: feesFromSwap,
      dailyRevenue: swapFeesToProtocol,
      dailySupplySideRevenue: swapFeesToCreator,
      dailyProtocolRevenue: swapFeesToProtocol,
    };
  }

  await assertIndexed(options, "logs");
  const rows = await queryClickhouse<any>(buildSwapsQuery(options));

  for (const row of rows) {
    const { pool } = row;
    if (!filteredPools.has(pool)) continue;
    const [token0, token1] = pairObject[pool];

    const protocolShare =
      (poolsFromNewFactory.has(pool) ? protocolFeeShares[1] : protocolFeeShares[0]) / 100;
    const creatorShare = 1 - protocolShare;

    const amount0 = Number(row.amount0);
    const amount1 = Number(row.amount1);

    addOneToken({balances: feesFromSwap,token0,amount0: amount0 * SWAP_FEE,token1,amount1: amount1 * SWAP_FEE});
    addOneToken({balances: swapFeesToCreator,token0,amount0: amount0 * SWAP_FEE * creatorShare,token1,amount1: amount1 * SWAP_FEE * creatorShare});
    addOneToken({balances: swapFeesToProtocol,token0,amount0: amount0 * SWAP_FEE * protocolShare,token1,amount1: amount1 * SWAP_FEE * protocolShare});
  }

  const dailyBurns = await addTokensReceived({
    options,
    fromAdddesses: BURNER_WALLETS,
    target: DEAD_ADDRESS,
    token: PONS_TOKEN
  })

  const launchFees = tokensLaunchedToday.length * LAUNCH_FEE_ETH;
  const swapFeesRatioToLps = options.dateString >= UNISWAP_FEE_SWITCH_DATE ? 1 - UNISWAP_FEE_SHARE_1_PERCENT_TIER : 1;
  const swapFeesRatioToUniswap = options.dateString >= UNISWAP_FEE_SWITCH_DATE ? UNISWAP_FEE_SHARE_1_PERCENT_TIER : 0;

  const dailyFees = feesFromSwap.clone(1, METRIC.SWAP_FEES);
  dailyFees.addCGToken("ethereum", launchFees, "Token Launch Fees");

  const dailySupplySideRevenue = swapFeesToCreator.clone(1 * swapFeesRatioToLps, "Token Swap Fees to Creators");
  const swapFeesToUniswap = dailyFees.clone(swapFeesRatioToUniswap);
  dailySupplySideRevenue.add(swapFeesToUniswap, "Token Swap Fees to Uniswap");

  const dailyRevenue = swapFeesToProtocol.clone(1 * swapFeesRatioToLps, "Token Swap Fees to Protocol");
  dailyRevenue.addCGToken("ethereum", launchFees, "Token Launch Fees to Protocol");

  const dailyHoldersRevenue = dailyBurns.clone(1, "Protocol Revenue to Buyback and Burn");

  // the buyback and burn is paid out of protocol revenue, so it moves from protocol revenue to holders revenue
  const dailyProtocolRevenue = dailyRevenue.clone(1, "Fees To Treasury");
  dailyProtocolRevenue.subtract(dailyBurns, "Fees To Treasury");

  return {
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
    dailyProtocolRevenue,
  };
}

const methodology = {
  Fees: "1% swap fees paid on all token swaps of tokens launched on the platform (only pools with at least $200 in TVL are included) and 0.0005 $ETH per token launched.",
  Revenue: "Part of swap fees retained by the protocol (exact fee share extracted from the protocolFeeShare function, only pools with at least $200 in TVL are included) and all the launch fees (0.0005 $ETH per token launched).",
  SupplySideRevenue: "Includes one-sixth of swap fees (routed to Uniswap after July 27, 2026, and zero before that), as well as the portion of swap fees paid to token creators after protocol revenue is deducted.",
  HoldersRevenue: "Around 80% of revenue is used to buyback and burn $PONS tokens.",
  ProtocolRevenue: "Revenue minus the $PONS bought back and burnt.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "1% swap fees paid on all token swaps of tokens launched on the platform (only pools with at least $200 in TVL are included)",
    "Token Launch Fees": "0.0005 $ETH per token launched",
  },
  Revenue: {
    "Token Swap Fees to Protocol": "Part of swap fees retained by the protocol (exact fee share extracted from the protocolFeeShare function, only pools with at least $200 in TVL are included).",
    "Token Launch Fees to Protocol": "All the launch fees (0.0005 $ETH per token launched)",
  },
  SupplySideRevenue: {
    "Token Swap Fees to Creators": "Part of swap fees paid to token creators after protocol revenue is deducted.",
    "Token Swap Fees to Uniswap": "One-sixth of swap fees (routed to Uniswap after July 27, 2026, and zero before that)",
  },
  HoldersRevenue: {
    "Protocol Revenue to Buyback and Burn": "Around 80% of revenue is used to buyback and burn $PONS tokens.",
  },
  ProtocolRevenue: {
    "Fees To Treasury": "Protocol share of swap fees and all launch fees, minus the $PONS bought back and burnt.",
  },
};

const adapter: SimpleAdapter = {
  // daily: filterPools prices every pool ever launched, hourly runs would repeat it 24 times
  version: 1,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-07-13",
  methodology,
  breakdownMethodology,
  doublecounted: true, // uniswap
  isExpensiveAdapter: true,
  // protocol revenue is negative on days the $PONS burns exceed this listing's revenue: the burns are also
  // funded by Pons V2 revenue (ponsdotfamily-v2 tracks no burns), and they are batched
  allowNegativeValue: true,
};

export default adapter;
