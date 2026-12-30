// pools.trade — Uniswap Labs' token launchpad on Robinhood Chain, built on the
// Uniswap Liquidity Launcher (https://pools.trade).
import { id } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { assertIndexed, indexerLogFilter, indexerWindow, queryClickhouse } from "../helpers/indexer";
import { METRIC } from "../helpers/metrics";

// Uniswap v4 singletons on Robinhood Chain (developers.uniswap.org v4 deployments)
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const POSITION_MANAGER = "0x58daec3116aae6d93017baaea7749052e8a04fa7";
// pools.trade token factory — the single contract every launch mints through
const UERC20_FACTORY = "0x000000e200088d55c39a11f609e5f667729ad49b";

// TokenCreated(address tokenAddress, (string,string,string,bytes) metadata)
const TOKEN_CREATED = "0x4ef8284ecf42d4cd19686572ffd87f630858c82398911e776cb831de35eddbf4";
const POOL_INITIALIZE = id("Initialize(bytes32,address,address,uint24,int24,address,uint160,int24)");
const POOL_SWAP = id("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");
const ERC721_TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const LP_FEE = 2500; // InstantLaunchStrategy.LP_FEE / LBP graduation lpFee, in pips

const SPLITS_ABI =
  "function getSplits() view returns (tuple(address recipient, uint256 currency0Bps, uint256 currency1Bps, uint256 mode)[])";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const chain = `chain = ${options.api.chainId}`;
  const swapsFilter = `${chain} AND ${indexerWindow(options)} AND ${indexerLogFilter(POOL_MANAGER, POOL_SWAP)}`;
  const word = (value: number) => value.toString(16).padStart(64, "0");

  await assertIndexed(options, "logs");
  const rows = await queryClickhouse<any>(`
    WITH
    -- the pools.trade pools that traded in the window: the canonical 0.25% hookless ETH pool of a factory
    -- token. Instant launches initialize it at creation, crowd launches at
    -- graduation; a pool key can only be initialized once, so this is exact.
    pools AS (
      SELECT topic1 AS pool_id, transaction_hash AS launch_tx
      FROM evm_indexer.logs
      WHERE ${chain} AND ${indexerLogFilter(POOL_MANAGER, POOL_INITIALIZE)}
        AND topic1 IN (SELECT topic1 FROM evm_indexer.logs WHERE ${swapsFilter})
        AND topic2 = '0x${word(0)}' -- currency0
        AND substring(data, 3, 64) = '${word(LP_FEE)}' -- fee
        AND substring(data, 131, 64) = '${word(0)}' -- hooks
        AND substring(topic3, 27, 40) IN (
          SELECT substring(data, 27, 40) FROM evm_indexer.logs
          WHERE ${chain} AND ${indexerLogFilter(UERC20_FACTORY, TOKEN_CREATED)}
        )
    ),
    -- whoever the locked position NFT ends up with in the launch tx is the pool's FeeSplitter (or the crowd
    -- locker / a third-party recipient). Custody is two-hop on instant launches (minted to the strategy, then
    -- transferred to the FeeSplitter one log later), one-hop on crowd graduations (minted straight to the
    -- locker), so take the LAST transfer per tx, never the mint.
    position_recipients AS (
      SELECT transaction_hash, concat('0x', substring(argMax(topic2, log_index), 27, 40)) AS recipient
      FROM evm_indexer.logs
      WHERE ${chain} AND ${indexerLogFilter(POSITION_MANAGER, ERC721_TRANSFER)}
        AND transaction_hash IN (SELECT launch_tx FROM pools)
      GROUP BY transaction_hash
    ),
    swaps AS (
      SELECT
        topic1 AS pool_id,
        toFloat64(reinterpretAsInt256(reverse(unhex(substring(data, 3, 64))))) AS amount0,
        toFloat64(reinterpretAsUInt256(reverse(unhex(substring(data, 323, 64))))) AS fee,
        abs(amount0) * fee / 1e6 - abs(amount0) * greatest(fee - ${LP_FEE}, 0) / (1 - ${LP_FEE} / 1e6) / 1e6 AS lp_fee
      FROM evm_indexer.logs
      WHERE ${swapsFilter}
    )
    SELECT
      r.recipient AS recipient,
      sum(s.lp_fee) AS lp_fee,
      sumIf(s.lp_fee, s.amount0 < 0) AS eth_side_lp_fee
    FROM swaps AS s
    INNER JOIN pools AS p ON p.pool_id = s.pool_id
    LEFT JOIN position_recipients AS r ON r.transaction_hash = p.launch_tx
    GROUP BY recipient
  `);

  const recipients = [...new Set(rows.map((r) => r.recipient).filter(Boolean))];
  const splits = await options.api.multiCall({
    abi: SPLITS_ABI,
    calls: recipients.map((target: string) => ({ target })),
    permitFailure: true,
  });
  const creatorNativeBps: Record<string, number> = {};
  recipients.forEach((recipient, i) => {
    creatorNativeBps[recipient] = (splits[i] ?? [])
      .filter((s: any) => Number(s.currency1Bps) === 0)
      .reduce((acc: number, s: any) => acc + Number(s.currency0Bps), 0);
  });

  for (const row of rows) {
    const bps = creatorNativeBps[row.recipient] ?? 0;
    const creatorFee = (Number(row.eth_side_lp_fee) * bps) / 1e4;
    dailyFees.addGasToken(row.lp_fee, METRIC.SWAP_FEES);
    dailySupplySideRevenue.addGasToken(creatorFee, METRIC.CREATOR_FEES);
    dailySupplySideRevenue.addGasToken(
      Number(row.lp_fee) - creatorFee,
      "Fees Compounded Into Locked Liquidity",
    );
  }

  return {
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
    dailyHoldersRevenue: 0,
  };
};

const methodology = {
  Fees: "The 0.25% fee charged on every trade, taken in whichever token the trader pays with. pools.trade charges nothing to launch a token and takes no cut of the raise. Traders also pay Uniswap's own 0.04% protocol fee on pools where it is switched on; that is Uniswap's charge, not pools.trade's, and is left out here.",
  SupplySideRevenue: "The whole 0.25% trading fee: the creator's share plus the part that is compounded back into the locked liquidity.",
  Revenue: "Zero. pools.trade keeps none of the trading fee — it all goes to the token's creator and back into the pool's own permanently locked liquidity.",
  ProtocolRevenue: "Zero. pools.trade has no treasury cut, no launch fee and no graduation fee.",
  HoldersRevenue: "Zero. There is no pools.trade token.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "0.25% of every trade, read per trade from the swap's own fee rate with Uniswap's separate 0.04% protocol fee removed.",
  },
  SupplySideRevenue: {
    [METRIC.CREATOR_FEES]: "The creator vault's share of fees charged in ETH (i.e. on buys), read from each pool's FeeSplitter.getSplits() — 40% on current deployments. Only paid on launches created with the creator fee enabled, and never out of fees charged in the token.",
    "Fees Compounded Into Locked Liquidity": "Everything else, added straight back into the pool's permanently locked position instead of being paid out to anyone.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  methodology,
  breakdownMethodology,
  doublecounted: true, // pools are plain Uniswap V4, also counted by the uniswap adapter
  start: "2026-07-30", // first Instant Launch, 2026-07-30 16:41:56 UTC
};

export default adapter;
