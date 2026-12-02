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
        poolInTransaction {
          id
          futureVault {
            underlyingAsset {
              address
            }
          }
        }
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
};

// Limit and OTC orders settle outside the AMM, on Spectra's own deployment of the unmodified 1inch Limit Order
// Protocol v4.3.2 (https://dev.spectra.finance/docs/integration-reference/evm-limit-orders), so the subgraph does not
// see them.
// - settlement: the 1inch deployment. The Base, Katana and Flare ones are listed at
//   https://dev.spectra.finance/docs/technical-reference/deployed-contracts and returned by
//   https://api.spectra.finance/v1/{chainId}/otc/config. Each is owned by its registry's getFeeCollector().
// - feeTaker: SpectraRateFeeTaker, the receiver of public limit orders. Its LIMIT_ORDER_PROTOCOL() and
//   SPECTRA_REGISTRY() return the settlement and registry listed with it.
// - registry: the Spectra registry, from the deployed-contracts page.
// - start: the day the settlement was deployed; no fill exists before it.
type LimitOrderContracts = {
  settlement: string;
  feeTaker: string;
  registry: string;
  start: string;
};

const chains: {
  [chain: string]: {
    id: number;
    start: string;
    protocolSubgraphUrl: string;
    limit?: number;
    blacklistPools?: Array<string>;
    limitOrders: LimitOrderContracts;
  };
} = {
  [CHAIN.ETHEREUM]: {
    id: 1,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-mainnet/prod/gn",
    limitOrders: {
      settlement: "0x4C486D6C65f2d53e2c1a9476394358419D0d2612",
      feeTaker: "0x0cA8b5dDc4C442C50Aa74b5b92DE9d76aab7E757",
      registry: "0x4973b53b300d64ab72147EFF8C9d962f6b1dA02e",
      start: "2026-11-15",
    },
  },
  [CHAIN.ARBITRUM]: {
    id: 42161,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-arbitrum/prod/gn",
    limitOrders: {
      settlement: "0xAC77de941155Bd2EBA50CAE5632F61758BE7A215",
      feeTaker: "0x9bF01A7C253a8C3A6A599a38Bf3946EC0B233778",
      registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
      start: "2026-11-15",
    },
  },
  [CHAIN.OPTIMISM]: {
    id: 10,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-optimism/prod/gn",
    limitOrders: {
      settlement: "0x4DD254CC17A466dD8e850F68B9f9F1711390f992",
      feeTaker: "0xAA055F599f698E5334078F4921600Bd16CceD561",
      registry: "0x0458c078fCf527DA293Ec9e813a0DcAF9F949EB1",
      start: "2026-11-15",
    },
  },
  [CHAIN.BASE]: {
    id: 8453,
    start: "2024-07-01",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-base/prod/gn",
    blacklistPools: ["0x447d24edf78b20a4cf748a7cee273510edf87df1"],
    limitOrders: {
      settlement: "0xC2f72B9E7D14e1525756a56171b8623e6B8c613e",
      feeTaker: "0xFC44229397ee85FbFB9357Ec7D1E3Fb0b12FA518",
      registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
      start: "2026-09-30",
    },
  },
  [CHAIN.SONIC]: {
    id: 146,
    start: "2024-12-27",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-sonic/prod/gn",
    limitOrders: {
      settlement: "0xF0be132Be1fa83F227D72F0c7d9c07fD230ba3d0",
      feeTaker: "0x8Ac7194009196F744a4E59B7b0e29664fa94C639",
      registry: "0xcb671f588c85E1403ecB9B4f6dA0dff0d1e9D3FB",
      start: "2026-11-15",
    },
  },
  [CHAIN.HEMI]: {
    id: 43111,
    start: "2025-03-06",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-hemi/prod/gn",
    limitOrders: {
      settlement: "0x948990Ea07e98c0ea0810c351563F6255c75f3A5",
      feeTaker: "0xe36568e99F931F63e7b6fE396940F706428d4385",
      registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
      start: "2026-11-16",
    },
  },
  [CHAIN.AVAX]: {
    id: 43114,
    start: "2025-05-26",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-avalanche/prod/gn",
    limitOrders: {
      settlement: "0x928D0c9443f49a0E33f877f4E1F19270691C2Ad2",
      feeTaker: "0xa0dFf9f3ce17656e1D9e8Efde829230c448909C0",
      registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
      start: "2026-11-15",
    },
  },
  [CHAIN.BSC]: {
    id: 56,
    start: "2025-05-26",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-bsc/prod/gn",
    limitOrders: {
      settlement: "0x7bBC8B43139253190C00C4507d6e196646846422",
      feeTaker: "0xe7309c5DFA7B9EbE5e9B801344E579D9a76C4000",
      registry: "0x786Da12e9836a9ff9b7d92e8bac1C849e2ACe378",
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
    limitOrders: {
      settlement: "0x4eaFef6149C5B0c3E42fF444F79675B3E3125cb7",
      feeTaker: "0xE9888a305946ceDd6972b7A16D6fd1CCf19b696c",
      registry: "0xBA4F8ef69D6d5CB48efB9149BF33Ea43d6b66CCd",
      start: "2026-11-15",
    },
  },
  [CHAIN.KATANA]: {
    id: 747474,
    start: "2025-07-02",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-katana/prod/gn",
    limitOrders: {
      settlement: "0x9f09075c3ADF9F19F0930fC98dbcDb641B8e7587",
      feeTaker: "0xc8695214586aABb3DB8CDce60Db1cdBa0d247D5F",
      registry: "0x09176eacAA413cc0722aa5AD716820E8f19682b7",
      start: "2026-09-30",
    },
  },
  [CHAIN.FLARE]: {
    id: 14,
    start: "2025-08-22",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-flare/prod/gn",
    limitOrders: {
      settlement: "0x55076E45a3ab31c4D9f92F63f0b7801c74B986f8",
      feeTaker: "0x1A2f799429e3C04B3105faDdfa411d480d951c3c",
      registry: "0x3Da466F5be8024405a366538Ed7949b4CE9F015D",
      start: "2026-11-08",
    },
  },
  [CHAIN.MONAD]: {
    id: 143,
    start: "2025-11-25",
    protocolSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cm55feuq3euos01xjb3w504ls/subgraphs/spectra-monad/prod/gn",
    limitOrders: {
      settlement: "0x9bF01A7C253a8C3A6A599a38Bf3946EC0B233778",
      feeTaker: "0x0e1D9673F5c6d1b9834541Ddb67b33c938125CF8",
      registry: "0x838e863044337C2083f89C2D1A0678685D7592F4",
      start: "2026-11-16",
    },
  },
};

type Address = `0x${string}`;
type Transaction = {
  poolInTransaction: {
    id: string;
    futureVault: {
      underlyingAsset: {
        address: Address;
      };
    };
  };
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

const fetchDailyFeesAndVolume = async ({
  chain,
  createBalances,
  startTimestamp,
  endTimestamp,
}: FetchOptions) => {
  const dailyFees = createBalances();
  const dailyVolume = createBalances();

  const graphQLClient = new GraphQLClient(chains[chain].protocolSubgraphUrl);
  const dailyData = (
    await graphQLClient.request(
      GQL_QUERIES.DAILY_TRANSACTIONS(
        startTimestamp,
        endTimestamp,
        chains[chain].limit
      )
    )
  ).transactions as Transaction[];

  dailyData.forEach((transaction) => {
    if (
      chains[chain].blacklistPools &&
      new Set(chains[chain].blacklistPools).has(
        transaction.poolInTransaction.id
      )
    ) {
      return;
    }

    dailyFees.add(
      transaction.poolInTransaction.futureVault.underlyingAsset.address,
      transaction.feeUnderlying
    );
    dailyVolume.add(
      transaction.poolInTransaction.futureVault.underlyingAsset.address,
      transaction.valueUnderlying
    );
  });

  return { dailyFees, dailyVolume };
};

const fetchDailyHoldersRevenue = async ({
  chain,
  createBalances,
  startTimestamp,
  endTimestamp,
}: FetchOptions) => {
  const dailyVotingFeesRevenue = createBalances();
  dailyVotingFeesRevenue.chain = CHAIN.BASE; // revenue is generated on all chains, but redistributed to holders exclusively on Base
  const dailyVotingIncentivesRevenue = dailyVotingFeesRevenue.clone();

  const graphQLClient = new GraphQLClient(GOVERNANCE_SUBGRAPH_URL);
  const dailyData = (
    await graphQLClient.request(
      GQL_QUERIES.DAILY_VOTING_REWARDS(startTimestamp, endTimestamp)
    )
  ).votingRewards as VotingReward[];

  // Count both reward types (voting incentives + fees) separately
  dailyData.forEach((reward) => {
    // Only count rewards for pools on the current chain
    if (
      reward.distributor.governancePool.chainId === chains[chain].id.toString()
    ) {
      if (reward.distributor.type === "FEE") {
        dailyVotingFeesRevenue.add(reward.address, reward.amount.toString());
      } else {
        dailyVotingIncentivesRevenue.add(
          reward.address,
          reward.amount.toString()
        );
      }
    }
  });

  return [dailyVotingFeesRevenue, dailyVotingIncentivesRevenue];
};

const ORDER_FILLED_EVENT = "event OrderFilled(bytes32 orderHash, uint256 remainingAmount)";
const ORDER_FILLED_TOPIC = ethers.id("OrderFilled(bytes32,uint256)");
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
const IS_REGISTERED_PT_ABI = "function isRegisteredPT(address) view returns (bool)";

type TokenTransfer = { token: string; from: string; to: string; amount: bigint };
// One fill. makerGets is the maker's fee-free share of takerPaid, the rest is the taker fee.
type Fill = {
  maker: string;
  payer: string;
  makerAsset: string;
  makerGives: bigint;
  takerAsset: string;
  makerGets: bigint;
  takerPaid: bigint;
};

const lower = (value: string) => value.toLowerCase();
const topicAddress = (topic: string) => "0x" + topic.slice(26).toLowerCase();

// One order's fill, from the token transfers between the settlement's previous log in the tx and its OrderFilled.
// The 1inch fill sends the maker asset from the maker, runs the taker's interaction (Spectra's tokeniser mints or
// redeems PT+YT there), pays the taker asset to the order's receiver, then runs the post-interaction. A public
// order's receiver is the fee taker, whose post-interaction sends the maker its fee-free share and the rest to the
// Spectra fee collector. An order without the fee pays the maker directly, in the fill's last transfer.
const parseFill = (transfers: TokenTransfer[], feeTaker: string): Fill | undefined => {
  const toFeeTaker = transfers.map((transfer) => transfer.to).lastIndexOf(feeTaker);
  const paidIndex = toFeeTaker >= 0 ? toFeeTaker : transfers.length - 1;
  const paid = transfers[paidIndex];
  if (!paid) return;
  const toMaker = toFeeTaker >= 0
    ? transfers.slice(paidIndex + 1).find((transfer) => transfer.from === feeTaker && transfer.token === paid.token)
    : paid;
  if (!toMaker) return;
  // the maker asset leaves the maker before the payment
  for (let i = paidIndex - 1; i >= 0; i--) {
    const transfer = transfers[i];
    if (transfer.from === toMaker.to && transfer.token !== paid.token) {
      return {
        maker: toMaker.to,
        payer: paid.from,
        makerAsset: transfer.token,
        makerGives: transfer.amount,
        takerAsset: paid.token,
        makerGets: toMaker.amount,
        takerPaid: paid.amount,
      };
    }
  }
};

// Fills of Spectra limit and OTC orders that trade a PT or YT against its market's quote token: the underlying, the
// IBT, or the vault share under a Spectra4626Wrapper IBT. A fill counts the PT it trades at the fill's price, and a
// YT fill its PT leg (the PT+YT pair's redemption value less the YT's price), as Spectra values both its order fills
// and its AMM trades; the taker fee is added on top. Amounts convert to underlying at the ratio of the PT's
// redemption value in underlying and in the quote token, read at the end of the window with the calls the orders'
// rate getter prices with (SpectraPtYtRateAmountGetter._claimValue).
const fetchLimitOrderVolume = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const { settlement, feeTaker, registry, start } = chains[options.chain].limitOrders;
  if (options.endTimestamp <= Date.parse(start) / 1000) return dailyVolume;

  const logs = await options.getLogs({ target: settlement, eventAbi: ORDER_FILLED_EVENT, onlyArgs: false });
  if (!logs.length) return dailyVolume;
  const txHashes: string[] = [...new Set<string>(logs.map((log: any) => lower(log.transactionHash)))];
  const receipts = await getTxReceiptsWithRetry(options.chain, txHashes);

  const fills: Fill[] = [];
  let ordersFilled = 0;
  let skipped = 0;
  receipts.forEach((receipt: any, index) => {
    if (!receipt) throw new Error(`spectra-v2: no receipt for limit-order fill tx ${txHashes[index]} on ${options.chain}`);
    let transfers: TokenTransfer[] = [];
    for (const log of receipt.logs) {
      const emitter = lower(log.address);
      if (emitter === lower(settlement)) {
        if (log.topics[0] === ORDER_FILLED_TOPIC) {
          ordersFilled++;
          const fill = parseFill(transfers, lower(feeTaker));
          if (!fill) skipped++;
          // a maker filling its own order trades with itself
          else if (fill.maker !== lower(receipt.from) && fill.maker !== fill.payer) fills.push(fill);
        }
        transfers = [];
      } else if (log.topics[0] === TRANSFER_TOPIC && log.topics.length === 3 && log.data.length === 66) {
        transfers.push({ token: emitter, from: topicAddress(log.topics[1]), to: topicAddress(log.topics[2]), amount: BigInt(log.data) });
      }
    }
  });
  if (ordersFilled !== logs.length)
    throw new Error(`spectra-v2: ${logs.length} OrderFilled logs on ${options.chain}, ${ordersFilled} in their receipts`);

  // A token is a PT if the registry lists it, and a YT if its getPT() is a listed PT whose getYT() returns it.
  const tokens = [...new Set(fills.flatMap((fill) => [fill.makerAsset, fill.takerAsset]))];
  const listed: boolean[] = tokens.length ? await options.api.multiCall({ target: registry, abi: IS_REGISTERED_PT_ABI, calls: tokens }) : [];
  const market: Record<string, { pt: string; isYt: boolean }> = {};
  tokens.forEach((token, i) => { if (listed[i]) market[token] = { pt: token, isYt: false }; });
  const others = tokens.filter((token) => !market[token]);
  // getPT() reverts on any token but a YT
  const ytPTs: (string | null)[] = others.length ? await options.api.multiCall({ abi: "address:getPT", calls: others, permitFailure: true }) : [];
  const candidates = others.map((token, i) => ({ token, pt: ytPTs[i] && lower(ytPTs[i] as string) })).filter((c) => c.pt) as { token: string; pt: string }[];
  if (candidates.length) {
    const candidateListed: boolean[] = await options.api.multiCall({ target: registry, abi: IS_REGISTERED_PT_ABI, calls: candidates.map((c) => c.pt) });
    const listedCandidates = candidates.filter((_, i) => candidateListed[i]);
    const yts: string[] = listedCandidates.length ? await options.api.multiCall({ abi: "address:getYT", calls: listedCandidates.map((c) => c.pt) }) : [];
    listedCandidates.forEach((c, i) => { if (lower(yts[i]) === c.token) market[c.token] = { pt: c.pt, isYt: true }; });
  }

  type Leg = Fill & { pt: string; isYt: boolean; units: bigint; quote: string; quoteAmount: bigint; underlying?: string; ibt?: string; claimInQuote?: bigint };
  const legs: Leg[] = [];
  for (const fill of fills) {
    const sold = market[fill.makerAsset], bought = market[fill.takerAsset];
    if (sold && !bought) legs.push({ ...fill, ...sold, units: fill.makerGives, quote: fill.takerAsset, quoteAmount: fill.makerGets });
    else if (bought && !sold) legs.push({ ...fill, ...bought, units: fill.makerGets, quote: fill.makerAsset, quoteAmount: fill.makerGives });
    else skipped++;
  }

  const pts = [...new Set(legs.map((leg) => leg.pt))];
  const underlyings: string[] = pts.length ? await options.api.multiCall({ abi: "address:underlying", calls: pts }) : [];
  const ibts: string[] = pts.length ? await options.api.multiCall({ abi: "address:getIBT", calls: pts }) : [];
  // vaultShare() reverts on any IBT but a Spectra4626Wrapper
  const vaultShares: (string | null)[] = pts.length ? await options.api.multiCall({ abi: "address:vaultShare", calls: ibts, permitFailure: true }) : [];
  const ptIndex = (pt: string) => pts.indexOf(pt);
  const priced = legs.filter((leg) => {
    const i = ptIndex(leg.pt);
    leg.underlying = lower(underlyings[i]);
    leg.ibt = lower(ibts[i]);
    if (leg.quote === leg.underlying || leg.quote === leg.ibt || (vaultShares[i] && leg.quote === lower(vaultShares[i] as string))) return true;
    skipped++;
    return false;
  });

  const unitCalls = (list: Leg[]) => list.map((leg) => ({ target: leg.pt, params: [leg.units.toString()] }));
  const claimInUnderlying = priced.length
    ? (await options.api.multiCall({ abi: "function convertToUnderlying(uint256) view returns (uint256)", calls: unitCalls(priced) })).map(BigInt)
    : [];
  priced.forEach((leg, i) => { if (leg.quote === leg.underlying) leg.claimInQuote = claimInUnderlying[i]; });
  const ibtQuoted = priced.filter((leg) => leg.quote !== leg.underlying);
  if (ibtQuoted.length) {
    const claimInIBT = await options.api.multiCall({ abi: "function previewRedeemForIBT(uint256) view returns (uint256)", calls: unitCalls(ibtQuoted) });
    ibtQuoted.forEach((leg, i) => { leg.claimInQuote = BigInt(claimInIBT[i]); });
  }
  const vaultShareQuoted = ibtQuoted.filter((leg) => leg.quote !== leg.ibt);
  if (vaultShareQuoted.length) {
    const claimInVaultShare = await options.api.multiCall({
      abi: "function previewUnwrap(uint256) view returns (uint256)",
      calls: vaultShareQuoted.map((leg) => ({ target: leg.ibt as string, params: [(leg.claimInQuote as bigint).toString()] })),
    });
    vaultShareQuoted.forEach((leg, i) => { leg.claimInQuote = BigInt(claimInVaultShare[i]); });
  }

  priced.forEach((leg, i) => {
    const claimInQuote = leg.claimInQuote as bigint;
    const ptLeg = leg.isYt ? claimInQuote - leg.quoteAmount : leg.quoteAmount;
    if (claimInQuote <= 0n || leg.units <= 0n || ptLeg < 0n) {
      skipped++;
      return;
    }
    // the fee is paid in the taker asset: the quote token, or PT or YT units at the fill's price
    const fee = leg.takerPaid - leg.makerGets;
    const feeInQuote = leg.takerAsset === leg.quote ? fee : (fee * leg.quoteAmount) / leg.units;
    dailyVolume.add(leg.underlying as string, ((ptLeg + feeInQuote) * claimInUnderlying[i]) / claimInQuote);
  });

  if (skipped)
    console.log(`spectra-v2: ${skipped} of ${ordersFilled} limit-order fills on ${options.chain} not counted: not a Spectra PT or YT traded against its market's quote token`);
  return dailyVolume;
};

// https://docs.spectra.finance/tokenomics/fees
const fetch: FetchV2 = async (options) => {
  const { dailyFees, dailyVolume } = await fetchDailyFeesAndVolume(options);
  dailyVolume.addBalances(await fetchLimitOrderVolume(options));

  const [dailyVotingFeesRevenue, dailyVotingIncentivesRevenue] =
    await fetchDailyHoldersRevenue(options);

  const totalFees = options.createBalances()
  const totalRevenue = options.createBalances()
  const totalSupplySideRevenue = options.createBalances()
  
  totalFees.add(dailyFees, 'Yield Trading Fees')
  totalFees.add(dailyVotingFeesRevenue, 'Voting Fees')
  totalFees.add(dailyVotingIncentivesRevenue, 'Voting Incentives')

  totalRevenue.add(dailyFees.clone(0.6), 'Yield Trading Fees To Holders')
  totalRevenue.add(dailyVotingFeesRevenue, 'Voting Fees')
  totalRevenue.add(dailyVotingIncentivesRevenue, 'Voting Incentives')

  totalSupplySideRevenue.add(dailyFees.clone(0.2), 'Yield Trading Fees To LPs')
  totalSupplySideRevenue.add(dailyFees.clone(0.2), 'Yield Trading Fees To Curve DAO')
  
  return {
    dailyVolume,
    dailyFees: totalFees,
    dailyRevenue: totalRevenue,
    dailySupplySideRevenue: totalSupplySideRevenue,
    dailyProtocolRevenue: 0,
    dailyHoldersRevenue: totalRevenue,
  };
};

const methodology = {
  Volume: "Trades in Spectra's AMM pools plus limit and OTC order fills settled outside the AMM, in underlying value. An order fill counts the principal token (PT) it trades at the fill's price plus the taker fee; a yield token (YT) fill counts its PT leg, as AMM YT trades do.",
  Fees: "Yield trading fees paid by users plus voting fees and voting incentives distributed through Spectra governance.",
  Revenue: "Yield trading fees, voting fees, and voting incentives distributed to veSPECTRA holders.",
  ProtocolRevenue: "No protocol revenue.",
  HoldersRevenue: "Yield trading fees, voting fees, and voting incentives distributed to veSPECTRA holders.",
  SupplySideRevenue: "Yield trading fees distributed to LPs and Curve DAO.",
};

const breakdownMethodology = {
  Fees: {
    'Yield Trading Fees': 'Fees paid by users on Spectra yield trading transactions.',
    'Voting Fees': 'Voting fee rewards distributed through Spectra governance.',
    'Voting Incentives': 'Voting incentives distributed through Spectra governance.',
  },
  Revenue: {
    'Yield Trading Fees To Holders': 'Yield trading fees distributed to veSPECTRA holders.',
    'Voting Fees': 'Voting fee rewards distributed to veSPECTRA holders.',
    'Voting Incentives': 'Voting incentives distributed to veSPECTRA holders.',
  },
  HoldersRevenue: {
    'Yield Trading Fees To Holders': 'Yield trading fees distributed to veSPECTRA holders.',
    'Voting Fees': 'Voting fee rewards distributed to veSPECTRA holders.',
    'Voting Incentives': 'Voting incentives distributed to veSPECTRA holders.',
  },
  SupplySideRevenue: {
    'Yield Trading Fees To LPs': 'Yield trading fees distributed to LPs.',
    'Yield Trading Fees To Curve DAO': 'Yield trading fees distributed to Curve DAO.',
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
