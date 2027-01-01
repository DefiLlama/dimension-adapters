import * as sdk from "@defillama/sdk";
import { id, Interface } from "ethers";
import { FetchOptions } from "../adapters/types";
import { getTransactionsWithRetry } from "./getTxReceipts";
import { nullAddress } from "./token";

const FACTORY = "0xb16c1342E617A5B6E4b631EB114483FDB289c0A4";

const NFT_BOUGHT_TOPIC = id("SwapNFTOutPair()");
const NFT_SOLD_TOPIC = id("SwapNFTInPair()");
const NFT_TRANSFER_TOPIC = id("Transfer(address,address,uint256)");
const POOL_CREATED_TOPIC = id("NewPair(address)");
const SPOT_PRICE_CHANGED_TOPIC = id("SpotPriceUpdate(uint128)");
const DELTA_CHANGED_TOPIC = id("DeltaUpdate(uint128)");
const FEE_CHANGED_TOPIC = id("FeeUpdate(uint96)");
const OWNER_CHANGED_TOPIC = id("OwnershipTransferred(address)");

const FACTORY_INTERFACE = new Interface([
  "function createPairETH(address nft, address bondingCurve, address assetRecipient, uint8 poolType, uint128 delta, uint96 fee, uint128 spotPrice, uint256[] nftIds)",
  "function createPairERC20((address token, address nft, address bondingCurve, address assetRecipient, uint8 poolType, uint128 delta, uint96 fee, uint128 spotPrice, uint256[] nftIds, uint256 tokenBalance) params)",
]);

const CURVE_ABI = (functionName: "getBuyInfo" | "getSellInfo") => {
  return `function ${functionName}(uint128 spotPrice, uint128 delta, uint256 nftCount, uint256 fee, uint256 protocolFeeRate) view returns (uint8 errorCode, uint128 newSpotPrice, uint128 newDelta, uint256 amount, uint256 protocolFee)`;
};

const FEE_DENOMINATOR = 10n ** 18n; // 100% (fee rates have 18 decimals)

type PoolState = {
  spotPrice: bigint;
  delta: bigint;
  fee: bigint;
  owner: string;
};
type Pool = {
  address: string;
  nft: string;
  bondingCurve: string;
  token: string;
};
type Log = {
  address: string;
  topics: string[];
  data: string;
  transactionHash: string;
  blockNumber: number;
  logIndex: number;
};

const isSwap = (log: Log) => {
  return log.topics[0] === NFT_BOUGHT_TOPIC || log.topics[0] === NFT_SOLD_TOPIC;
};

const decodeAddress = (data: string) => {
  return `0x${data.slice(-40)}`.toLowerCase();
};

const getPools = async ({ toApi }: FetchOptions, addresses: string[]) => {
  const pairVariant = await toApi.multiCall({
    abi: "uint8:pairVariant",
    calls: addresses,
    permitFailure: true,
  });
  const isPair = await toApi.multiCall({
    abi: "function isPair(address, uint8) view returns (bool)",
    target: FACTORY,
    calls: addresses.map((address, i) => ({
      params: [address, pairVariant[i]],
    })),
    permitFailure: true,
  });
  const calls = addresses.filter((_, i) => isPair[i]);
  const [nfts, bondingCurves, tokens] = await Promise.all([
    toApi.multiCall({ abi: "address:nft", calls }),
    toApi.multiCall({ abi: "address:bondingCurve", calls }),
    toApi.multiCall({ abi: "address:token", calls, permitFailure: true }),
  ]);
  return calls.map((address, i) => ({
    address,
    nft: nfts[i].toLowerCase(),
    bondingCurve: bondingCurves[i],
    token: tokens[i] ?? nullAddress, // ETH pools have no token
  })) satisfies Pool[];
};

// Given a list of pools, and a block number (api.block), returns each pool's state at that block
const getPoolStates = async (api: sdk.ChainApi, pools: string[]) => {
  const permitFailure = true;
  const [spotPrices, deltas, fees, owners] = await Promise.all([
    api.multiCall({ abi: "uint128:spotPrice", calls: pools, permitFailure }),
    api.multiCall({ abi: "uint128:delta", calls: pools, permitFailure }),
    api.multiCall({ abi: "uint96:fee", calls: pools, permitFailure }),
    api.multiCall({ abi: "address:owner", calls: pools, permitFailure }),
  ]);
  return pools.map((_, i) => {
    if (spotPrices[i] === null) return null;
    return {
      spotPrice: BigInt(spotPrices[i]),
      delta: BigInt(deltas[i]),
      fee: BigInt(fees[i]),
      owner: owners[i].toLowerCase(),
    } satisfies PoolState;
  });
};

// Given a pool, returns the state it was created with, decoded from the transaction that created it
const getPoolStateFromCreationTx = async (
  options: FetchOptions,
  pool: string,
) => {
  const creationLog: Log = (
    await options.getLogs({
      target: FACTORY,
      topics: [POOL_CREATED_TOPIC],
      entireLog: true,
    })
  ).find(({ data }) => decodeAddress(data) === pool);

  if (!creationLog) {
    throw new Error(`sudoswap-v1: missing creation event for pool ${pool}`);
  }
  const [tx] = await getTransactionsWithRetry(options.chain, [
    creationLog.transactionHash,
  ]);

  // This fails if the pool was created through another contract, because the factory wasn't called directly.
  const creation = tx && FACTORY_INTERFACE.parseTransaction(tx);
  if (!creation) {
    throw new Error(`sudoswap-v1: could not decode creation of pool ${pool}`);
  }

  const { spotPrice, delta, fee } = creation.args.params ?? creation.args;
  const owner = tx.from!.toLowerCase();
  return { spotPrice, delta, fee, owner } satisfies PoolState;
};

// Given pools and their logs, returns each pool's state at the window start, or before its first swap if created later
const getStartingPoolStates = async (
  options: FetchOptions,
  pools: Pool[],
  logs: Log[],
) => {
  const { fromApi: windowStart, chain } = options;
  const addresses = pools.map(({ address }) => address);
  const windowStartStates = await getPoolStates(windowStart, addresses);
  const poolStates: Record<string, PoolState> = {};

  for (const [i, address] of addresses.entries()) {
    const firstSwap = logs.find(
      (log) => log.address === address && isSwap(log),
    )!;
    const block = firstSwap.blockNumber - 1;
    const beforeFirstSwap = new sdk.ChainApi({ chain, block });

    poolStates[address] =
      // The pool existed at windowStart
      windowStartStates[i] ??
      // The pool was created after windowStart (and before options.toApi), so read them at the block before their first swap
      (await getPoolStates(beforeFirstSwap, [address]))[0] ??
      // The pool was created in the same block as its first swap, so it must be read from its creation tx
      (await getPoolStateFromCreationTx(options, address));
  }

  return poolStates;
};

// Replays `logs` over `state`, returning the state of the pool after the events in `logs`
const applyStateUpdates = (state: PoolState, logs: Log[]) => {
  return logs.reduce((latest, { topics, data }) => {
    switch (topics[0]) {
      case SPOT_PRICE_CHANGED_TOPIC:
        return { ...latest, spotPrice: BigInt(data) };
      case DELTA_CHANGED_TOPIC:
        return { ...latest, delta: BigInt(data) };
      case FEE_CHANGED_TOPIC:
        return { ...latest, fee: BigInt(data) };
      case OWNER_CHANGED_TOPIC:
        return { ...latest, owner: decodeAddress(topics[1]) };
      default:
        return latest;
    }
  }, state);
};

// Given a pool's state before a swap, and its logs during the swap, returns the state the swap was priced with
const getPoolStateFromSwap = (stateBefore: PoolState, logs: Log[]) => {
  const stateAfter = applyStateUpdates(stateBefore, logs);
  // The last price change is the swap's own, unless the pool has no delta, where swaps don't move the price.
  const swapPriceIndex = logs
    .map(({ topics }) => topics[0])
    .lastIndexOf(SPOT_PRICE_CHANGED_TOPIC);
  return swapPriceIndex === -1 || stateAfter.delta === 0n
    ? stateAfter
    : applyStateUpdates(stateBefore, logs.slice(0, swapPriceIndex));
};

const getSwaps = async (
  options: FetchOptions,
  pools: Pool[],
  poolLogs: Log[],
) => {
  const poolByAddress = Object.fromEntries(
    pools.map((pool) => [pool.address, pool]),
  );
  const nftTransfers: Log[] = await options.getLogs({
    targets: [...new Set(pools.map(({ nft }) => nft))],
    topics: [NFT_TRANSFER_TOPIC],
    entireLog: true,
  });
  const swapTxHashes = new Set(
    poolLogs.filter(isSwap).map(({ transactionHash }) => transactionHash),
  );
  const swapTransfers = nftTransfers.filter(({ transactionHash }) =>
    swapTxHashes.has(transactionHash),
  );
  const logs = [...poolLogs, ...swapTransfers].sort(
    (a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex,
  );

  const poolStates = await getStartingPoolStates(options, pools, logs);

  return logs.flatMap((log, i) => {
    const pool = poolByAddress[log.address];
    if (!pool || !isSwap(log)) return [];
    const isBuy = log.topics[0] === NFT_BOUGHT_TOPIC;

    // A swap's own logs come before its event, and start after the previous swap or transaction.
    const swapStartIndex =
      logs
        .slice(0, i)
        .map((other: Log) => {
          return isSwap(other) || other.transactionHash !== log.transactionHash;
        })
        .lastIndexOf(true) + 1;

    const logsBeforeSwap = logs.slice(0, swapStartIndex);
    const logsDuringSwap = logs.slice(swapStartIndex, i);

    const stateBeforeSwap = applyStateUpdates(
      poolStates[pool.address],
      logsBeforeSwap.filter(({ address }) => address === pool.address),
    );
    const state = getPoolStateFromSwap(
      stateBeforeSwap,
      logsDuringSwap.filter(({ address }) => address === pool.address),
    );

    const transfers = logsDuringSwap.filter(
      ({ address }) => address === pool.nft,
    );

    const saleRecipient = transfers[transfers.length - 1]?.topics[2]; // Sold NFTs go to the pool or an address its owner chose and move last
    const swappedNfts = transfers.filter(({ topics }) =>
      isBuy
        ? decodeAddress(topics[1]) === pool.address
        : topics[2] === saleRecipient,
    );

    // The trader is whoever received the bought NFTs or sent the sold ones.
    const isSelfTrade = swappedNfts.some(
      ({ topics }) => decodeAddress(topics[isBuy ? 2 : 1]) === state.owner,
    );

    if (!transfers.length) {
      // Some collections don't log transfers. Every swap is for at least one NFT
      console.warn(
        `sudoswap-v1: missing transfer logs, counting as one NFT for swap ${log.transactionHash}`,
      );
    }

    return {
      pool,
      isBuy,
      nftCount: transfers.length ? swappedNfts.length : 1,
      isSelfTrade,
      transactionHash: log.transactionHash,
      ...state,
    };
  });
};

export const getTrades = async (options: FetchOptions) => {
  const { toApi } = options;
  const poolLogs: Log[] = await options.getLogs({
    noTarget: true,
    topics: [
      [
        NFT_BOUGHT_TOPIC,
        NFT_SOLD_TOPIC,
        SPOT_PRICE_CHANGED_TOPIC,
        DELTA_CHANGED_TOPIC,
        FEE_CHANGED_TOPIC,
        OWNER_CHANGED_TOPIC,
      ],
    ] as any,
    entireLog: true,
  });
  const pools = await getPools(options, [
    ...new Set(poolLogs.filter(isSwap).map(({ address }) => address)),
  ]);
  if (!pools.length) return [];

  const swaps = await getSwaps(options, pools, poolLogs);
  const protocolFeeRate = BigInt(
    await toApi.call({
      target: FACTORY,
      abi: "uint256:protocolFeeMultiplier",
    }),
  );

  const priceSwaps = async (method: "getBuyInfo" | "getSellInfo") => {
    const isBuy = method === "getBuyInfo";
    const sameSideSwaps = swaps.filter((swap) => swap.isBuy === isBuy);
    const prices = await toApi.multiCall({
      abi: CURVE_ABI(method),
      calls: sameSideSwaps.map(({ pool, spotPrice, delta, nftCount }) => ({
        target: pool.bondingCurve,
        params: [spotPrice, delta, nftCount, 0, 0].map(String),
      })),
    });

    return sameSideSwaps.map((swap, i) => {
      const { pool, nftCount, fee, isSelfTrade, transactionHash } = swap;
      const { errorCode, amount } = prices[i];
      if (Number(errorCode) !== 0) {
        throw new Error(
          `sudoswap-v1: could not price a swap of ${nftCount} NFTs in pool ${pool.address}`,
        );
      }

      const price = BigInt(amount);
      const lpFee = (price * fee) / FEE_DENOMINATOR;
      const protocolFee = (price * protocolFeeRate) / FEE_DENOMINATOR;
      return {
        token: pool.token,
        volume: isBuy ? price + lpFee + protocolFee : price,
        lpFee,
        protocolFee,
        isSelfTrade,
        transactionHash,
      };
    });
  };

  const [buys, sells] = await Promise.all([
    priceSwaps("getBuyInfo"),
    priceSwaps("getSellInfo"),
  ]);
  return [...buys, ...sells];
};
