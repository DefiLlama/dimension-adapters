import { FetchOptions, FetchV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import BigNumber from "bignumber.js";
import { gql, GraphQLClient } from "graphql-request";
import { ethers } from "ethers";
import { getTxReceiptsWithRetry } from "../helpers/getTxReceipts";

const DEFAULT_SUBGRAPH_LIMIT = 1_000;

const GQL_QUERIES = {
  DAILY_TRANSACTIONS: (
    startTimestamp: number,
    endTimestamp: number,
    limit = DEFAULT_SUBGRAPH_LIMIT
  ) => gql`
    {
      transactions(
        where: {
          createdAtTimestamp_gte: ${startTimestamp}
          createdAtTimestamp_lt: ${endTimestamp}
          feeUnderlying_not: "0"
        }
        first: ${limit}
      ) {
        id
        createdAtTimestamp
        poolInTransaction {
          id
          adminFeeRate
          futureVault {
            id
            underlyingAsset {
              address
            }
          }
        }
        fee
        adminFee
        feeUnderlying
        valueUnderlying
      }
    }
  `,
  DAILY_VOTING_REWARDS: (startTimestamp: number, endTimestamp: number) => gql`
        {
          votingRewards(
            where: {createdAtTimestamp_gte: ${startTimestamp}, createdAtTimestamp_lt: ${endTimestamp} }
          ) {
            address
            amount
            distributor {
              type
              governancePool {
                chainId
              }
            }
          }
        }
      `,
  FEE_REWARDED_POOLS: gql`
    {
      votingRewards(first: 1000, where: { distributor_: { type: FEE } }) {
        distributor {
          governancePool {
            address
            chainId
          }
        }
      }
    }
  `,
};

const chains: {
  [chain: string]: {
    id: number;
    start: string;
    protocolSubgraphUrl: string;
    limit?: number;
    blacklistPools?: Array<string>;
    blacklistTransactions?: Array<string>;
    blacklistPTs?: Array<string>; // lowercase, left out of volume and every fee
    registry: string; // https://dev.spectra.finance/docs/technical-reference/deployed-contracts
    registryBlock?: number; // the registry's first block, when after `start`
    // settlement: Spectra's 1inch Limit Order Protocol (https://dev.spectra.finance/docs/integration-reference/evm-limit-orders),
    // feeTaker: its SpectraRateFeeTaker (LIMIT_ORDER_PROTOCOL() returns the settlement), start: the settlement's deploy day
    limitOrders: { settlement: string; feeTaker: string; start: string };
  };
} = {
  [CHAIN.ETHEREUM]: {
    id: 1,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-mainnet/prod/gn",
    registry: "0x4973b53b300d64ab72147EFF8C9d962f6b1dA02e",
    limitOrders: {
      settlement: "0x4C486D6C65f2d53e2c1a9476394358419D0d2612",
      feeTaker: "0x0cA8b5dDc4C442C50Aa74b5b92DE9d76aab7E757",
      start: "2026-11-15",
    },
  },
  [CHAIN.ARBITRUM]: {
    id: 42161,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-arbitrum/prod/gn",
    registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
    limitOrders: {
      settlement: "0xAC77de941155Bd2EBA50CAE5632F61758BE7A215",
      feeTaker: "0x9bF01A7C253a8C3A6A599a38Bf3946EC0B233778",
      start: "2026-11-15",
    },
  },
  [CHAIN.OPTIMISM]: {
    id: 10,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-optimism/prod/gn",
    registry: "0x0458c078fCf527DA293Ec9e813a0DcAF9F949EB1",
    registryBlock: 122132163, // 2024-07-01 19:45 UTC
    limitOrders: {
      settlement: "0x4DD254CC17A466dD8e850F68B9f9F1711390f992",
      feeTaker: "0xAA055F599f698E5334078F4921600Bd16CceD561",
      start: "2026-11-15",
    },
  },
  [CHAIN.BASE]: {
    id: 8453,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-base/prod/gn",
    blacklistPools: ["0x447d24edf78b20a4cf748a7cee273510edf87df1"],
    // pvUSDC's price per share went from 1.11 to 159 USDC between 2026-10-01 and 2026-12-01: https://basescan.org/address/0x0887354c58Af4392f6012C8CB96354342912902C
    blacklistPTs: [
      "0xf9490e49269c7333688e0201ccea8894631dac2e", // PT-pvUSDC(USDC)-2027/01/20
    ],
    registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
    registryBlock: 16537582, // 2024-07-01 20:08 UTC
    limitOrders: {
      settlement: "0xC2f72B9E7D14e1525756a56171b8623e6B8c613e",
      feeTaker: "0xFC44229397ee85FbFB9357Ec7D1E3Fb0b12FA518",
      start: "2026-09-30",
    },
  },
  [CHAIN.SONIC]: {
    id: 146,
    start: "2024-12-27",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-sonic/prod/gn",
    // imxUSDC's price per share went from 1.17 to 2,468 USDC between 2026-08-01 and 2026-11-15 with no new shares: https://sonicscan.org/address/0xc7D31877E3b1D55FF48a6e3Dcfa846FA3e00d083
    blacklistPTs: [
      "0x22e11fade8c86bd6e082b92a7207a4f3ea7754bb", // PT-imxUSDC-1779062431
    ],
    registry: "0xcb671f588c85E1403ecB9B4f6dA0dff0d1e9D3FB",
    registryBlock: 1856409, // 2024-12-28 21:11 UTC
    limitOrders: {
      settlement: "0xF0be132Be1fa83F227D72F0c7d9c07fD230ba3d0",
      feeTaker: "0x8Ac7194009196F744a4E59B7b0e29664fa94C639",
      start: "2026-11-15",
    },
  },
  [CHAIN.HEMI]: {
    id: 43111,
    start: "2025-03-06",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-hemi/prod/gn",
    blacklistTransactions: [
      "0x88a5c994d845f749d78c66b6bce426c09a466b5ebe143e3ef1bc8bfa1ba228b4", // 0.00001 sw-bfBTC for the last 79.8 PT of a matured pool, valued by the subgraph at 75.7M hemiBTC
    ],
    registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
    registryBlock: 1289435, // 2025-03-07 09:32 UTC
    limitOrders: {
      settlement: "0x948990Ea07e98c0ea0810c351563F6255c75f3A5",
      feeTaker: "0xe36568e99F931F63e7b6fE396940F706428d4385",
      start: "2026-11-16",
    },
  },
  [CHAIN.AVAX]: {
    id: 43114,
    start: "2025-05-26",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-avalanche/prod/gn",
    // IBTs report assets their vaults don't hold (2026-12-03: mevUSDC 300B USDC against 3 held, sw-mevBTC 0.31 BTC.b against none):
    // https://snowtrace.io/address/0x4dc1ce9b9f9EF00c144BfAD305f16c62293dC0E8, https://snowtrace.io/address/0x92fbB58342164546325602588599B05802C69bBe, https://snowtrace.io/address/0x4c145259DFB7A29a219c7b4fE39a761fFA846DcD
    blacklistPTs: [
      "0x36b24677413b72ae9534b3d0ec4320fd2f2c8026", // PT-sw-mevUSDC(USDC)-2026/03/01
      "0xc7e8ea9896eecfe108fe30e8624f1d77c78a4ddc", // PT-sw-mevUSDC(USDC)-2027/09/17
      "0x983c72e157f670c9b4bb69a54567ce5bde7f3fe0", // PT-mevUSDC(USDC)-2027/09/17
      "0x5a9c7397610b5884e282938550841354679e4c12", // PT-sw-mevBTC(BTC.b)-2026/03/30
      "0xd91ae7853a005f561dfaa0904cbcfb9b5ddf2265", // PT-sw-mevBTC(BTC.b)-2026/03/19
    ],
    registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
    registryBlock: 62814655, // 2025-05-27 15:18 UTC
    limitOrders: {
      settlement: "0x928D0c9443f49a0E33f877f4E1F19270691C2Ad2",
      feeTaker: "0xa0dFf9f3ce17656e1D9e8Efde829230c448909C0",
      start: "2026-11-15",
    },
  },
  [CHAIN.BSC]: {
    id: 56,
    start: "2025-05-26",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-bsc/prod/gn",
    registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
    registryBlock: 50411278, // 2025-05-27 15:41 UTC
    limitOrders: {
      settlement: "0x7bBC8B43139253190C00C4507d6e196646846422",
      feeTaker: "0xe7309c5DFA7B9EbE5e9B801344E579D9a76C4000",
      start: "2026-11-15",
    },
  },
  [CHAIN.HYPERLIQUID]: {
    id: 999,
    start: "2025-06-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-hyperevm/prod/gn",
    blacklistPools: [
      "0x60f393a4a7e41aae2bfa0f401e1f114c3ad088f6", // Returns inflated values, for example this 4$ transaction returns 195k in volume: https://hyperevmscan.io/tx/0x4502e2238e3def500bc11387c40ab85b08b062b9572619a9a4051b36f7b4fb84
      "0x2e8c7e71695bcc98da887d6b1298cc08b0941867", // very low liquidity pool
    ],
    registry: "0xBA4F8ef69D6d5CB48efB9149BF33Ea43d6b66CCd",
    registryBlock: 6375124, // 2025-06-21 14:37 UTC
    limitOrders: {
      settlement: "0x4eaFef6149C5B0c3E42fF444F79675B3E3125cb7",
      feeTaker: "0xE9888a305946ceDd6972b7A16D6fd1CCf19b696c",
      start: "2026-11-15",
    },
  },
  [CHAIN.KATANA]: {
    id: 747474,
    start: "2025-07-02",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-katana/prod/gn",
    registry: "0x09176eacAA413cc0722aa5AD716820E8f19682b7",
    registryBlock: 4715233, // 2025-07-02 12:07 UTC
    limitOrders: {
      settlement: "0x9f09075c3ADF9F19F0930fC98dbcDb641B8e7587",
      feeTaker: "0xc8695214586aABb3DB8CDce60Db1cdBa0d247D5F",
      start: "2026-09-30",
    },
  },
  [CHAIN.FLARE]: {
    id: 14,
    start: "2025-08-22",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-flare/prod/gn",
    registry: "0x3Da466F5be8024405a366538Ed7949b4CE9F015D",
    registryBlock: 46466732, // 2025-08-22 13:28 UTC
    limitOrders: {
      settlement: "0x55076E45a3ab31c4D9f92F63f0b7801c74B986f8",
      feeTaker: "0x1A2f799429e3C04B3105faDdfa411d480d951c3c",
      start: "2026-11-08",
    },
  },
  [CHAIN.MONAD]: {
    id: 143,
    start: "2025-11-25",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-monad/prod/gn",
    registry: "0x838e863044337C2083f89C2D1A0678685D7592F4",
    registryBlock: 37910131, // 2025-11-25 13:28 UTC
    limitOrders: {
      settlement: "0x9bF01A7C253a8C3A6A599a38Bf3946EC0B233778",
      feeTaker: "0x0e1D9673F5c6d1b9834541Ddb67b33c938125CF8",
      start: "2026-11-16",
    },
  },
};

type Address = `0x${string}`;
type Transaction = {
  id: string; // "txHash-logIndex"
  createdAtTimestamp: string;
  poolInTransaction: {
    id: string;
    adminFeeRate: string;
    futureVault: {
      id: string; // the PT
      underlyingAsset: {
        address: Address;
      };
    };
  };
  fee: string | null;
  adminFee: string | null;
  feeUnderlying: string;
  valueUnderlying: string;
};
type VotingReward = {
  address: Address;
  amount: BigNumber;
  distributor: {
    type: "FEE" | "REWARD";
    governancePool: {
      chainId: string;
    };
  };
};

const GOVERNANCE_SUBGRAPH_URL =
  "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-governance/prod/gn";

// Pool fees (https://docs.spectra.finance/tokenomics/fees): LPs keep the fee less the admin fee. Before SGP-6 the Curve
// DAO took the whole admin fee. Since SGP-6 it takes 20% of the fee and the rest goes to veSPECTRA voters, or back to
// LPs in pools whose voters never received fee rewards; since SGP-19 that rest goes to the Spectra DAO treasury.
// SGP-6: https://snapshot.box/#/s:spectradao.eth/proposal/0xc32513dd2b8e0b8b21fb31bb4b42bd6a3c1871595850d7d4e2d5e855a3498a66
// SGP-19: https://snapshot.box/#/s:spectradao.eth/proposal/0xd1a081c2783ba428627fbafa2a65d9d26571eae45647917d45bd7571d18a493b
const SGP6_FROM = Date.parse("2025-02-20") / 1000;
const SGP19_FROM = Date.parse("2026-03-26") / 1000;
const CURVE_DAO_FEE_PERCENT = 20n;
const ADMIN_FEE_RATE_SCALE = 10n ** 10n; // the subgraph's adminFeeRate: 10^10 is 100%

const splitFee = (transaction: Transaction) => {
  const fee = BigInt(transaction.feeUnderlying);
  // the subgraph leaves the admin fee out on liquidity changes and a few swaps: the pool's rate applies there
  const admin = transaction.fee && transaction.fee !== "0" && transaction.adminFee !== null
    ? fee * BigInt(transaction.adminFee) / BigInt(transaction.fee)
    : fee * BigInt(transaction.poolInTransaction.adminFeeRate) / ADMIN_FEE_RATE_SCALE;
  const curveDaoCut = fee * CURVE_DAO_FEE_PERCENT / 100n;
  const curveDao = Number(transaction.createdAtTimestamp) < SGP6_FROM || admin < curveDaoCut ? admin : curveDaoCut;
  return { lps: fee - admin, curveDao, spectra: admin - curveDao };
};

// "chainId:pool" of every pool whose voters received fee rewards, fixed since SGP-19
let feeRewardedPools: Set<string> | undefined;
const getFeeRewardedPools = async () => {
  if (!feeRewardedPools) {
    const { votingRewards } = await new GraphQLClient(GOVERNANCE_SUBGRAPH_URL).request(GQL_QUERIES.FEE_REWARDED_POOLS);
    feeRewardedPools = new Set(votingRewards.map(({ distributor: { governancePool } }: any) => `${governancePool.chainId}:${governancePool.address.toLowerCase()}`));
  }
  return feeRewardedPools;
};

const fetchDailyFeesAndVolume = async ({
  chain,
  createBalances,
  startTimestamp,
  endTimestamp,
}: FetchOptions) => {
  const dailyFees = createBalances();
  const dailyVolume = createBalances();
  const feesToLPs = createBalances();
  const feesToCurveDao = createBalances();
  const feesToHolders = createBalances();
  const feesToTreasury = createBalances();
  const { id, protocolSubgraphUrl, limit, blacklistPools, blacklistTransactions, blacklistPTs } = chains[chain];

  const graphQLClient = new GraphQLClient(protocolSubgraphUrl);
  const dailyData = (
    await graphQLClient.request(
      GQL_QUERIES.DAILY_TRANSACTIONS(startTimestamp, endTimestamp, limit)
    )
  ).transactions as Transaction[];
  const rewardedPools = await getFeeRewardedPools();

  dailyData.forEach((transaction) => {
    const pool = transaction.poolInTransaction;
    if (blacklistPools?.includes(pool.id) || blacklistTransactions?.includes(transaction.id.split("-")[0]) || blacklistPTs?.includes(pool.futureVault.id)) return;

    const underlying = pool.futureVault.underlyingAsset.address;
    dailyFees.add(underlying, transaction.feeUnderlying);
    dailyVolume.add(underlying, transaction.valueUnderlying);

    const { lps, curveDao, spectra } = splitFee(transaction);
    feesToLPs.add(underlying, lps);
    feesToCurveDao.add(underlying, curveDao);
    if (spectra === 0n) return;
    if (Number(transaction.createdAtTimestamp) >= SGP19_FROM) feesToTreasury.add(underlying, spectra);
    else if (rewardedPools.has(`${id}:${pool.id}`)) feesToHolders.add(underlying, spectra);
    else feesToLPs.add(underlying, spectra);
  });

  return { dailyFees, dailyVolume, feesToLPs, feesToCurveDao, feesToHolders, feesToTreasury };
};

const fetchDailyHoldersRevenue = async ({
  chain,
  createBalances,
  startTimestamp,
  endTimestamp,
}: FetchOptions) => {
  const dailyVotingIncentivesRevenue = createBalances();
  dailyVotingIncentivesRevenue.chain = CHAIN.BASE; // incentives for pools on all chains are paid to holders on Base

  const graphQLClient = new GraphQLClient(GOVERNANCE_SUBGRAPH_URL);
  const dailyData = (
    await graphQLClient.request(
      GQL_QUERIES.DAILY_VOTING_REWARDS(startTimestamp, endTimestamp)
    )
  ).votingRewards as VotingReward[];

  dailyData.forEach((reward) => {
    // fee rewards paid out pool fees, already counted when users paid them (see splitFee)
    if (reward.distributor.type === "FEE") return;
    // Only count rewards for pools on the current chain
    if (
      reward.distributor.governancePool.chainId === chains[chain].id.toString()
    ) {
      dailyVotingIncentivesRevenue.add(
        reward.address,
        reward.amount.toString()
      );
    }
  });

  return dailyVotingIncentivesRevenue;
};

const lower = (value: string) => value.toLowerCase();

// Every PT the registry lists at the api's block, less blacklistPTs; none before the registry went live.
const getPTs = async (api: FetchOptions["api"], chain: string): Promise<string[]> => {
  const { registry, registryBlock, blacklistPTs } = chains[chain];
  if (registryBlock && (await api.getBlock()) < registryBlock) return [];
  const count = await api.call({ target: registry, abi: "uint256:pTCount" });
  const pts: string[] = await api.multiCall({ target: registry, abi: "function getPTAt(uint256) view returns (address)", calls: [...Array(Number(count)).keys()] });
  return pts.map(lower).filter((pt) => !blacklistPTs?.includes(pt));
};

const ORDER_FILLED_EVENT = "event OrderFilled(bytes32 orderHash, uint256 remainingAmount)";
const ORDER_FILLED_TOPIC = ethers.id("OrderFilled(bytes32,uint256)");
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");

type TokenTransfer = { token: string; from: string; to: string; amount: bigint };

const topicAddress = (topic: string) => "0x" + topic.slice(26).toLowerCase();

// A fill's transfers sit between the settlement's previous log in the tx and its OrderFilled: the maker asset leaves the
// maker, then the taker asset goes to the order's receiver. Public orders pay the fee taker, which forwards the maker's
// fee-free share and sends the taker fee to Spectra's fee collector; other orders pay the maker directly.
const parseFill = (transfers: TokenTransfer[], feeTaker: string) => {
  const toFeeTaker = transfers.map((transfer) => transfer.to).lastIndexOf(feeTaker);
  const paidIndex = toFeeTaker >= 0 ? toFeeTaker : transfers.length - 1;
  const paid = transfers[paidIndex];
  if (!paid) return;
  const toMaker = toFeeTaker >= 0 ? transfers.slice(paidIndex + 1).find((t) => t.from === feeTaker && t.token === paid.token) : paid;
  if (!toMaker) return;
  const given = transfers.slice(0, paidIndex).reverse().find((t) => t.from === toMaker.to && t.token !== paid.token);
  if (!given) return;
  return { maker: toMaker.to, payer: paid.from, makerAsset: given.token, makerGives: given.amount, takerAsset: paid.token, makerGets: toMaker.amount, takerPaid: paid.amount };
};

// The PT+YT pair's redemption value in underlying and in the quote token (the underlying, the IBT, or the vault share
// under a Spectra4626Wrapper IBT), read as Spectra's order rate getter does; undefined for any other quote token.
const getClaimValue = async (api: FetchOptions["api"], pt: string, units: bigint, quote: string) => {
  const underlying = lower(await api.call({ target: pt, abi: "address:underlying" }));
  const ibt = lower(await api.call({ target: pt, abi: "address:getIBT" }));
  // vaultShare() reverts on any IBT but a Spectra4626Wrapper
  if (quote !== underlying && quote !== ibt && (await api.call({ target: ibt, abi: "address:vaultShare", permitFailure: true }))?.toLowerCase() !== quote) return;
  const params = [units.toString()];
  const inUnderlying = BigInt(await api.call({ target: pt, abi: "function convertToUnderlying(uint256) view returns (uint256)", params }));
  if (quote === underlying) return { underlying, inUnderlying, inQuote: inUnderlying };
  const inIBT = BigInt(await api.call({ target: pt, abi: "function previewRedeemForIBT(uint256) view returns (uint256)", params }));
  if (quote === ibt) return { underlying, inUnderlying, inQuote: inIBT };
  const inVaultShare = BigInt(await api.call({ target: ibt, abi: "function previewUnwrap(uint256) view returns (uint256)", params: [inIBT.toString()] }));
  return { underlying, inUnderlying, inQuote: inVaultShare };
};

// Limit and OTC order fills, which settle outside the AMM so the subgraph misses them. A PT fill counts the PT at the
// fill's price, a YT fill its PT leg (the pair's redemption value less the YT's price) as AMM YT trades do, plus the
// taker fee, which the fee taker sends to Spectra's fee collector.
const fetchLimitOrders = async (options: FetchOptions, pts: string[]) => {
  const { chain, api } = options;
  const dailyVolume = options.createBalances();
  const dailyTakerFees = options.createBalances();
  const { settlement, feeTaker, start } = chains[chain].limitOrders;
  if (options.endTimestamp <= Date.parse(start) / 1000) return { dailyVolume, dailyTakerFees };

  const logs = await options.getLogs({ target: settlement, eventAbi: ORDER_FILLED_EVENT, onlyArgs: false });
  const txHashes: string[] = [...new Set<string>(logs.map((log: any) => lower(log.transactionHash)))];
  const receipts = await getTxReceiptsWithRetry(chain, txHashes);
  const fills: NonNullable<ReturnType<typeof parseFill>>[] = [];
  receipts.forEach((receipt: any, i) => {
    if (!receipt) throw new Error(`spectra-v2: no receipt for limit-order fill tx ${txHashes[i]} on ${chain}`);
    let transfers: TokenTransfer[] = [];
    for (const log of receipt.logs) {
      const emitter = lower(log.address);
      if (emitter === lower(settlement)) {
        const fill = log.topics[0] === ORDER_FILLED_TOPIC ? parseFill(transfers, lower(feeTaker)) : undefined;
        // a maker filling its own order trades with itself
        if (fill && fill.maker !== lower(receipt.from) && fill.maker !== fill.payer) fills.push(fill);
        transfers = [];
      } else if (log.topics[0] === TRANSFER_TOPIC && log.topics.length === 3 && log.data.length === 66) {
        transfers.push({ token: emitter, from: topicAddress(log.topics[1]), to: topicAddress(log.topics[2]), amount: BigInt(log.data) });
      }
    }
  });
  if (!fills.length) return { dailyVolume, dailyTakerFees };

  const yts: string[] = await api.multiCall({ abi: "address:getYT", calls: pts });
  const markets: Record<string, { pt: string; isYt: boolean }> = {};
  pts.forEach((pt, i) => {
    markets[pt] = { pt, isYt: false };
    markets[lower(yts[i])] = { pt, isYt: true };
  });

  for (const fill of fills) {
    const sold = markets[fill.makerAsset], bought = markets[fill.takerAsset];
    const leg = sold && !bought ? { ...sold, units: fill.makerGives, quote: fill.takerAsset, quoteAmount: fill.makerGets }
      : bought && !sold ? { ...bought, units: fill.makerGets, quote: fill.makerAsset, quoteAmount: fill.makerGives }
      : undefined;
    if (!leg || leg.units <= 0n) continue;
    const claim = await getClaimValue(api, leg.pt, leg.units, leg.quote);
    if (!claim || claim.inQuote <= 0n) continue;
    const ptLeg = leg.isYt ? claim.inQuote - leg.quoteAmount : leg.quoteAmount;
    if (ptLeg < 0n) continue;
    // the fee is paid in the taker asset: the quote token, or PT or YT units at the fill's price
    const fee = fill.takerPaid - fill.makerGets;
    const feeInQuote = fill.takerAsset === leg.quote ? fee : fee * leg.quoteAmount / leg.units;
    dailyVolume.add(claim.underlying, (ptLeg + feeInQuote) * claim.inUnderlying / claim.inQuote);
    if (feeInQuote > 0n) dailyTakerFees.add(claim.underlying, feeInQuote * claim.inUnderlying / claim.inQuote);
  }
  return { dailyVolume, dailyTakerFees };
};

// The 3% fee on the yield YT holders claim (https://docs.spectra.finance/tokenomics/fees), 0% before 2024-10-09: each
// claim adds it, in the IBT, to the PT's getTotalFeesInIBT(). Tokenization and flash-loan fees have always been 0, so
// the counter's increase is the yield fee. It converts to underlying at the window end.
const fetchYieldFees = async ({ chain, createBalances, fromApi, toApi }: FetchOptions, pts: string[]) => {
  const dailyYieldFees = createBalances();
  const ptsBefore = await getPTs(fromApi, chain);
  const feesBefore: string[] = await fromApi.multiCall({ abi: "uint256:getTotalFeesInIBT", calls: ptsBefore });
  const feesAfter: string[] = await toApi.multiCall({ abi: "uint256:getTotalFeesInIBT", calls: pts });
  const before = Object.fromEntries(ptsBefore.map((pt, i) => [pt, BigInt(feesBefore[i])]));
  const accrued = pts.map((pt, i) => ({ pt, fees: BigInt(feesAfter[i]) - (before[pt] ?? 0n) })).filter(({ fees }) => fees > 0n);

  const ibts: string[] = await toApi.multiCall({ abi: "address:getIBT", calls: accrued.map(({ pt }) => pt) });
  const underlyings: string[] = await toApi.multiCall({ abi: "address:underlying", calls: accrued.map(({ pt }) => pt) });
  // convertToAssets reverts on some paused or wound-down IBTs whose YT holders can still claim: the fee stays in the IBT
  const feesInUnderlying: (string | null)[] = await toApi.multiCall({
    abi: "function convertToAssets(uint256) view returns (uint256)",
    calls: accrued.map(({ fees }, i) => ({ target: ibts[i], params: [fees.toString()] })),
    permitFailure: true,
  });
  accrued.forEach(({ fees }, i) => {
    if (feesInUnderlying[i] === null) dailyYieldFees.add(ibts[i], fees);
    else dailyYieldFees.add(underlyings[i], feesInUnderlying[i] as string);
  });
  return dailyYieldFees;
};

// https://docs.spectra.finance/tokenomics/fees
const fetch: FetchV2 = async (options) => {
  const pts = await getPTs(options.toApi, options.chain);
  const { dailyFees, dailyVolume, feesToLPs, feesToCurveDao, feesToHolders, feesToTreasury } = await fetchDailyFeesAndVolume(options);
  const limitOrders = await fetchLimitOrders(options, pts);
  dailyVolume.addBalances(limitOrders.dailyVolume);
  const dailyYieldFees = await fetchYieldFees(options, pts);

  const dailyVotingIncentivesRevenue = await fetchDailyHoldersRevenue(options);

  const totalFees = options.createBalances()
  const totalRevenue = options.createBalances()
  const totalProtocolRevenue = options.createBalances()
  const totalHoldersRevenue = options.createBalances()
  const totalSupplySideRevenue = options.createBalances()

  totalFees.add(dailyFees, 'Yield Trading Fees')
  totalFees.add(dailyYieldFees, 'YT Yield Fees')
  totalFees.add(limitOrders.dailyTakerFees, 'Limit Order Taker Fees')
  totalFees.add(dailyVotingIncentivesRevenue, 'Voting Incentives')

  totalRevenue.add(feesToHolders, 'Yield Trading Fees To Holders')
  totalRevenue.add(feesToTreasury, 'Yield Trading Fees To Treasury')
  totalRevenue.add(dailyYieldFees, 'YT Yield Fees To Treasury')
  totalRevenue.add(limitOrders.dailyTakerFees, 'Limit Order Taker Fees To Treasury')
  totalRevenue.add(dailyVotingIncentivesRevenue, 'Voting Incentives')

  totalProtocolRevenue.add(feesToTreasury, 'Yield Trading Fees To Treasury')
  totalProtocolRevenue.add(dailyYieldFees, 'YT Yield Fees To Treasury')
  totalProtocolRevenue.add(limitOrders.dailyTakerFees, 'Limit Order Taker Fees To Treasury')

  totalHoldersRevenue.add(feesToHolders, 'Yield Trading Fees To Holders')
  totalHoldersRevenue.add(dailyVotingIncentivesRevenue, 'Voting Incentives')

  totalSupplySideRevenue.add(feesToLPs, 'Yield Trading Fees To LPs')
  totalSupplySideRevenue.add(feesToCurveDao, 'Yield Trading Fees To Curve DAO')

  return {
    dailyVolume,
    dailyFees: totalFees,
    dailyRevenue: totalRevenue,
    dailySupplySideRevenue: totalSupplySideRevenue,
    dailyProtocolRevenue: totalProtocolRevenue,
    dailyHoldersRevenue: totalHoldersRevenue,
  };
};

const methodology = {
  Volume: "Trades in Spectra's AMM pools plus limit and OTC order fills settled outside the AMM, in underlying value. An order fill counts the principal token (PT) it trades at the fill's price plus the taker fee; a yield token (YT) fill counts its PT leg, as AMM YT trades do.",
  Fees: "Yield trading fees paid by users in Spectra's pools, the 3% performance fee on the yield YT holders claim, taker fees on limit-order fills, plus voting incentives paid to veSPECTRA voters.",
  Revenue: "Spectra's share of pool trading fees (60% of fees on most pools, none before 20 February 2025), paid to veSPECTRA voters until 25 March 2026 and to the Spectra DAO treasury since; the 3% performance fee on the yield YT holders claim and limit-order taker fees, both kept by the Spectra DAO treasury; plus voting incentives paid to veSPECTRA voters.",
  ProtocolRevenue: "Spectra's share of pool trading fees (60% of fees on most pools), sent to the Spectra DAO treasury since 26 March 2026, none before; plus the 3% performance fee on the yield YT holders claim and limit-order taker fees, both kept by the Spectra DAO treasury.",
  HoldersRevenue: "Spectra's share of pool trading fees (60% of fees on most pools), paid to veSPECTRA voters from 20 February 2025 to 25 March 2026 and not before or since, plus voting incentives paid to veSPECTRA voters.",
  SupplySideRevenue: "Pool trading fees kept by LPs (the fee less the pool's admin fee, plus Spectra's share in pools whose voters received no fee rewards from 20 February 2025 to 25 March 2026) and paid to the Curve DAO (the whole admin fee, 50% of fees, before 20 February 2025 and 20% of fees since).",
};

const yieldTradingFeesToHolders = "Spectra's share of pool trading fees, the admin fee less the Curve DAO's 20% of the fee (60% of fees on pools with an 80% admin fee), converted to ETH and paid to veSPECTRA voters, for fees from 20 February 2025 to 25 March 2026 in pools whose voters received fee rewards.";
const yieldTradingFeesToTreasury = "Spectra's share of pool trading fees, the admin fee less the Curve DAO's 20% of the fee (60% of fees on pools with an 80% admin fee), sent to the Spectra DAO treasury since 26 March 2026.";
const ytYieldFeesToTreasury = "The 3% performance fee on the yield YT holders claim (0% before 9 October 2024), collected by the Spectra DAO treasury.";
const limitOrderTakerFeesToTreasury = "Taker fees on public limit-order fills, sent to the Spectra DAO treasury.";

const breakdownMethodology = {
  Fees: {
    'Yield Trading Fees': 'Fees paid by users on Spectra yield trading transactions.',
    'YT Yield Fees': "A 3% performance fee on the yield YT holders claim (0% before 9 October 2024), taken in the PT's interest-bearing token.",
    'Limit Order Taker Fees': 'Fees takers pay on top of the order price when they fill a public limit order.',
    'Voting Incentives': 'Voting incentives distributed through Spectra governance.',
  },
  Revenue: {
    'Yield Trading Fees To Holders': yieldTradingFeesToHolders,
    'Yield Trading Fees To Treasury': yieldTradingFeesToTreasury,
    'YT Yield Fees To Treasury': ytYieldFeesToTreasury,
    'Limit Order Taker Fees To Treasury': limitOrderTakerFeesToTreasury,
    'Voting Incentives': 'Voting incentives distributed to veSPECTRA holders.',
  },
  ProtocolRevenue: {
    'Yield Trading Fees To Treasury': yieldTradingFeesToTreasury,
    'YT Yield Fees To Treasury': ytYieldFeesToTreasury,
    'Limit Order Taker Fees To Treasury': limitOrderTakerFeesToTreasury,
  },
  HoldersRevenue: {
    'Yield Trading Fees To Holders': yieldTradingFeesToHolders,
    'Voting Incentives': 'Voting incentives distributed to veSPECTRA holders.',
  },
  SupplySideRevenue: {
    'Yield Trading Fees To LPs': "Pool trading fees LPs keep: the fee less the pool's admin fee (50% until March 2025, then 20%, 50% or 80% depending on the pool), plus Spectra's share from 20 February 2025 to 25 March 2026 in pools whose voters received no fee rewards.",
    'Yield Trading Fees To Curve DAO': "The Curve DAO's share of pool trading fees: the whole admin fee (50% of fees) before 20 February 2025, 20% of fees since.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  fetch,
  adapter: chains,
};

export default adapter;
