import * as sdk from "@defillama/sdk";
import { Chain } from "../adapters/types";
import request from "graphql-request";
import { Adapter, } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getTimestampAtStartOfDayUTC } from "../utils/date";
import { FetchOptions } from "../adapters/types";

const LYNX = '0x1a51b19ce03dbe0cb44c1528e34a7edd7771e9af';
const bveLYNX = '0xe8a4c9b6a2b79fd844c9e3adbc8dc841eece557b';
interface IPoolData {
    id: number;
    feesUSD: string;
}

type IURL = {
    [l: string | Chain]: string;
}

const endpoints: IURL = {
    [CHAIN.LINEA]: "https://api.studio.thegraph.com/query/59052/lynex-cl/v1.0.1"
}

const event_reward_added = 'event RewardAdded(address indexed rewardToken,uint256 reward,uint256 startTimestamp)';
const event_gauge_created = 'event GaugeCreated(address indexed gauge, address creator,address internal_bribe,address indexed external_bribe,address indexed pool)'

// gauges on these pairs belong to the lynex-v1 listing
const V1_PAIR_FACTORY = '0xbc7695fd00e3b32d08124b7a4287493aee99f9ee';
const DAY = 86400;
const VOTER_SHARE_WINDOW_DAYS = 28;

export const fees_bribes = async ({ getLogs, createBalances, getToBlock, getBlock, api, chain, startOfDay }: FetchOptions): Promise<{ bribes: sdk.Balances, clVoterFees: sdk.Balances }> => {
    const voter = '0x0B2c83B6e39E32f694a86633B4d1Fe69d13b63c5';
    const dailyFees = createBalances()
    const clVoterFees = createBalances()
    const logs_geuge_created = (await getLogs({
        target: voter,
        fromBlock: 2207763,
        toBlock: await getToBlock(),
        eventAbi: event_gauge_created,
        cacheInCloud: true,
    }))
    const bribes_contract: string[] = logs_geuge_created.map((e: any) => e.external_bribe.toLowerCase());
    const isV1Pair: boolean[] = logs_geuge_created.length ? await api.multiCall({ target: V1_PAIR_FACTORY, abi: 'function isPair(address) view returns (bool)', calls: logs_geuge_created.map((e: any) => e.pool) }) : []
    const cl_internal_bribes: string[] = logs_geuge_created.filter((_: any, i: number) => !isV1Pair[i]).map((e: any) => e.internal_bribe.toLowerCase());

    const addReward = (balances: sdk.Balances, e: any, label: string) => {
        // NOTE: bveLYNX is a derivative token 1:1 to LYNX and should be counted as LYNX as it is not tracked in coingecko
        if (e.rewardToken.toLowerCase() === bveLYNX)
            balances.add(LYNX, e.reward, label)
        else
            balances.add(e.rewardToken, e.reward, label)
    }

    const logs = bribes_contract.length ? await getLogs({
        targets: bribes_contract,
        eventAbi: event_reward_added,
    }) : []
    logs.map((e: any) => addReward(dailyFees, e, 'Bribes from external protocols'))

    const internalLogs = cl_internal_bribes.length ? await getLogs({
        targets: cl_internal_bribes,
        eventAbi: event_reward_added,
        fromBlock: await getBlock(startOfDay - (VOTER_SHARE_WINDOW_DAYS - 1) * DAY, chain, {}),
    }) : []
    internalLogs.map((e: any) => addReward(clVoterFees, e, 'Swap Fees To veLYNX Voters'))
    return { bribes: dailyFees, clVoterFees };
}

// communityFeeToken0/1 are per mille of each pool's swap fees
const getCommunityFeeUSD = async (options: FetchOptions, dailyFeeUSDValue: number): Promise<number> => {
    const poolDayDatas: { feesUSD: string, pool: { id: string } }[] = (await request(endpoints[options.chain], `{
        poolDayDatas(first: 1000, where: { date: ${options.startOfDay}, feesUSD_gt: 0 }) { feesUSD pool { id } }
    }`)).poolDayDatas
    if (!poolDayDatas.length) {
        if (dailyFeeUSDValue > 0) throw new Error("Lynex: no poolDayDatas on a day with fees")
        return 0
    }
    const states = await options.api.multiCall({
        abi: 'function globalState() view returns (uint160 price, int24 tick, uint16 fee, uint16 timepointIndex, uint8 communityFeeToken0, uint8 communityFeeToken1, bool unlocked)',
        calls: poolDayDatas.map((p) => p.pool.id),
        block: await options.getToBlock(),
    })
    return poolDayDatas.reduce((sum, p, i) => sum + Number(p.feesUSD) * (Number(states[i].communityFeeToken0) + Number(states[i].communityFeeToken1)) / 2 / 1000, 0)
}


const fetch: any = async (options: FetchOptions) => {
    const chain = options.chain;
    const dateId = Math.floor(getTimestampAtStartOfDayUTC(options.startOfDay) / 86400)
    const graphQuery = 
        `
                {
                    algebraDayData(id: ${dateId}) {
                    id
                    feesUSD
                    }
                }
            `;

    const graphRes: IPoolData = (await request(endpoints[chain], graphQuery)).algebraDayData;
    if (!graphRes?.feesUSD) throw new Error("Failed to fetch daily fees for Lynex")
    const dailyFeeUSDValue = Number(graphRes.feesUSD)
    const { bribes: dailyBribesRevenue, clVoterFees } = await fees_bribes(options)
    const communityFeeUSD = await getCommunityFeeUSD(options, dailyFeeUSDValue)
    const windowFeesUSD = ((await request(endpoints[chain], `{
        algebraDayDatas(where: { date_gte: ${options.startOfDay - (VOTER_SHARE_WINDOW_DAYS - 1) * DAY}, date_lte: ${options.startOfDay} }) { feesUSD }
    }`)).algebraDayDatas as { feesUSD: string }[]).reduce((sum, d) => sum + Number(d.feesUSD), 0)

    const dailyFees = options.createBalances()
    const dailyUserFees = options.createBalances()
    const dailyRevenue = options.createBalances()
    const dailyProtocolRevenue = options.createBalances()
    const dailyHoldersRevenue = options.createBalances()
    const dailySupplySideRevenue = options.createBalances()
    const voterShare = windowFeesUSD > 0 ? (await clVoterFees.getUSDValue()) / windowFeesUSD : 0
    const voterFeesUSD = Math.min(dailyFeeUSDValue - communityFeeUSD, dailyFeeUSDValue * voterShare)

    dailyFees.addUSDValue(dailyFeeUSDValue, 'Token Swap Fees');
    dailyUserFees.addUSDValue(dailyFeeUSDValue, 'Token Swap Fees');
    dailyFees.add(dailyBribesRevenue, 'Bribes Rewards');

    dailyProtocolRevenue.addUSDValue(communityFeeUSD, 'Swap Fees To Protocol');
    dailyHoldersRevenue.addUSDValue(voterFeesUSD, 'Swap Fees To veLYNX Voters');
    dailyHoldersRevenue.add(dailyBribesRevenue, 'Bribes Revenue');
    dailyRevenue.addUSDValue(communityFeeUSD, 'Swap Fees To Protocol');
    dailyRevenue.addUSDValue(voterFeesUSD, 'Swap Fees To veLYNX Voters');
    dailyRevenue.add(dailyBribesRevenue, 'Bribes Revenue');
    dailySupplySideRevenue.addUSDValue(dailyFeeUSDValue - communityFeeUSD - voterFeesUSD, 'Swap Fees To LPs');

    return {
        dailyFees,
        dailyUserFees,
        dailyRevenue,
        dailyHoldersRevenue,
        dailyProtocolRevenue,
        dailySupplySideRevenue,
    };
}

const methodology = {
    Fees: "Swap fees paid by users plus bribes rewards deposited for Lynex voters.",
    UserFees: "Swap fees paid by users.",
    Revenue: "The share of swap fees each Fusion pool sends to the protocol's community vault, the swap fees passed to veLYNX voters, and bribes deposited for veLYNX voters. Gauges pass fees to voters in weekly batches and sometimes skip weeks, so each day's swap fees are split at the share passed over the 28 days ending that day.",
    ProtocolRevenue: "The share of swap fees each Fusion pool sends to the protocol's community vault (communityFeeToken0/1 out of 1000, 3% once switched on).",
    HoldersRevenue: "Each day's swap fees at the share Fusion gauges passed to veLYNX voters through their internal bribes over the 28 days ending that day (gauges pass them in weekly batches and sometimes skip weeks), plus bribes deposited for veLYNX voters.",
    SupplySideRevenue: "Swap fees that are not sent to the community vault or passed to veLYNX voters: the fees manual-range liquidity providers keep, and the ALM vault fees kept by vault depositors or taken by the ALM managers.",
}

const breakdownMethodology = {
    Fees: {
        'Token Swap Fees': "Swap fees paid by users on Lynex swaps.",
        'Bribes Rewards': "Bribes rewards deposited by external protocols for Lynex voters.",
    },
    UserFees: {
        'Token Swap Fees': "Swap fees paid by users on Lynex swaps.",
    },
    Revenue: {
        'Swap Fees To Protocol': "Share of swap fees each Fusion pool sends to the protocol's community vault.",
        'Swap Fees To veLYNX Voters': "Each day's swap fees at the share Fusion gauges passed to veLYNX voters through their internal bribes over the 28 days ending that day.",
        'Bribes Revenue': "Bribes revenue distributed to LYNX governance token holders.",
    },
    ProtocolRevenue: {
        'Swap Fees To Protocol': "Share of swap fees each Fusion pool sends to the protocol's community vault.",
    },
    HoldersRevenue: {
        'Swap Fees To veLYNX Voters': "Each day's swap fees at the share Fusion gauges passed to veLYNX voters through their internal bribes over the 28 days ending that day.",
        'Bribes Revenue': "Bribes revenue distributed to LYNX governance token holders.",
    },
    SupplySideRevenue: {
        'Swap Fees To LPs': "Swap fees not sent to the community vault or passed to veLYNX voters: what manual-range liquidity providers keep, and the ALM vault fees kept by vault depositors or taken by the ALM managers.",
    },
}

const adapter: Adapter = {
    version: 1,
    adapter: {
        [CHAIN.LINEA]: {
            fetch,
            start: '2023-08-07',
        },
    },
    methodology,
    breakdownMethodology,
};

export default adapter;
