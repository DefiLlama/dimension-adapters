/*
METHODOLOGY:
Graphite Protocol is part of a joint venture with LetsBONK.fun on Solana.

Revenue is distributed as follows (Source: https://revenue.letsbonk.fun/):

Before 1749513600:
Holders Revenue (43% of total Letsbonk share, 7.6% of total Graphite share):
- Buy/Burn (35% of total): BONK tokens are purchased and burned - Letsbonk: 35%
- SBR (4% of total): Ecosystem growth initiatives - Letsbonk: 4%
- BonkRewards (4% of total): User rewards and incentives - Letsbonk: 4%
- GP Reserve (7.67% of total): Protocol treasury - Graphite: 7.67%

Protocol Revenue (56.8% of total, split between Letsbonk and Graphite):
- BONKsol Staking (30% of total): Protocol-owned BONKsol purchases retaining SOL in ecosystem - Graphite: 30%
- Hiring/Growth (7.67% of total): Team expansion - Graphite: 7.67%
- Development/Integration (7.67% of total): Technical development - Graphite: 7.67%
- Marketing (4% of total): Platform promotion - Graphite: 4%, Bonk: 2%

After 1749513600:
Holders Revenue (58% of total Letsbonk share, 7.67% of total Graphite share):
- Buy/Burn (50% of total): BONK tokens are purchased and burned - Letsbonk: 50%
- SBR (4% of total): Ecosystem growth initiatives - Letsbonk: 4%
- BonkRewards (4% of total): User rewards and incentives - Letsbonk: 4%
- GP Reserve (7.67% of total): Protocol treasury - Graphite: 7.67%

Protocol Revenue (42% of total, split between Letsbonk and Graphite):
- BONKsol Staking (15% of total): Protocol-owned BONKsol purchases retaining SOL in ecosystem - Graphite: 15%
- Hiring/Growth (7.67% of total): Team expansion - Graphite: 7.67%
- Development/Integration (7.67% of total): Technical development - Graphite: 7.67%
- Marketing (4% of total): Platform promotion - Graphite: 2%, Bonk: 2%

Later changes (Distribution Changes Timeline on https://revenue.letsbonk.fun/):
- 2025-08-11: Buy/Burn 50% -> 40%, Bonk, Inc. 10% new
- 2025-09-10: Buy/Burn 40% -> 35%, BONKsol Staking 15% -> 10%, Community Marketing 10% new
- 2025-12-03: Buy/Burn and SBR removed, BonkRewards 4% -> 2%, Bonk, Inc. removed, Buy for BNKK 51% new
  (BONK bought for the treasury of Bonk, Inc., Nasdaq: BNKK, not burned or paid to BONK holders)
- 2026-04-16: split program BFCFe8NKKziDyKYVKEK7jk9aafxwEJjtBse7vkCJQ1Dk pays a 20% creator rebate first and the shares above
  out of the other 80%, so BonkRewards is 1.6% of platform fees

*/

import { CHAIN } from '../../helpers/chains'
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types'
import { queryAllium } from '../../helpers/allium'
import fetchURL from '../../utils/fetchURL';
import { getTimestampAtStartOfDayUTC } from '../../utils/date'

const PERCENTAGE_CHANGE_TIMESTAMP = 1749513600;

// Raydium LaunchLab. These two program-wide authorities own the fee vaults of every launchpad built on it, not only LetsBonk's.
const LAUNCHLAB_PROGRAM = 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj';
const PLATFORM_FEE_WALLET = '56XVRVAsgWv6ADaxzoNnbL38LMoWKM5WiSAhrAWUbd2p';
const CREATOR_FEE_WALLET = '9sHpTfmVpCfP2zexRNK6j38NBchMv1RWpdXPK5NEcZan';

// Every LaunchLab platform config whose platform fee wallet is LetsBonk's YvWXoyyRpD5fPVZHZV6SY8NS1nuTFmyewxudD3mwuE3
const LETSBONK_PLATFORM_CONFIGS = [
    'FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1',
    'BuM6KDpWiTcxvrpXywWFiw45R2RNH8WURdvqoTDV1BW4',
    '82NMHVCKwehXgbXMyzL41mvv3sdkypaMCtTxvJ4CtTzm',
    '4xR4cDGRtxLgha8AYiQ4vWEYuUkVGFghmpjVXWfR8nPT',
    '2bRkaGe364TLuNrTDvnvAnFH3aVDiGGwoyAWnwNHNT2W',
    '98u2SJXQi3X8Yq1zSXiuRVqwvN7mLDbCvjDALbfEVzvq',
];

export const getLetsbonkFees = async (options: FetchOptions) => {
    const platformFees = options.createBalances()
    const creatorFees = options.createBalances()

    const timeFilter = `block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`
    // LaunchLab buy/sell accounts: [3] platform config, [8] the pool's quote vault, which pays both fees
    const letsbonkQuoteVaults = (table: string) => `
        SELECT accounts[8]::STRING FROM ${table}
        WHERE program_id = '${LAUNCHLAB_PROGRAM}'
            AND parent_tx_success
            AND accounts[3]::STRING IN (${LETSBONK_PLATFORM_CONFIGS.map(c => `'${c}'`).join(', ')})
            AND ${timeFilter}`
    const rows = await queryAllium(`
        SELECT mint, to_address, SUM(raw_amount) AS amount
        FROM solana.assets.transfers
        WHERE to_address IN ('${PLATFORM_FEE_WALLET}', '${CREATOR_FEE_WALLET}')
            AND token_acc_from IN (${letsbonkQuoteVaults('solana.raw.instructions')} UNION ${letsbonkQuoteVaults('solana.raw.inner_instructions')})
            AND ${timeFilter}
        GROUP BY 1, 2
    `)
    rows.forEach(({ mint, to_address, amount }: any) => {
        const balances = to_address === PLATFORM_FEE_WALLET ? platformFees : creatorFees
        balances.add(mint, amount)
    })

    return { platformFees, creatorFees }
}

// LetsBONK keeps 60% of platform fees from 2025-06-10; HoldersRevenue is the part of it that goes to burns, SBR and BonkRewards
const getLetsbonkPercentages = (timestamp: number) => {
    // 2026-04-16: split program BFCFe8NK... takes a 20% creator rebate first (first CreatorRebatePaid: tx 2h1ywHSoEYJqz9RrPgBKgoR6QtD8S1zmGftZUPdmU5R1WUev7eJoNTB8qQ2qKiLKY4VPpWvxNRjfZ2mHti8cBeNj), so BonkRewards is 2% x 80% = 1.6%
    if (timestamp >= 1776297600) {
        return { holdersRevenuePercentage: 0.016, protocolRevenuePercentage: 0.584, totalPercentage: 0.60 };
    }
    if (timestamp >= 1764720000) { // 2025-12-03: only BonkRewards 2% left, Buy for BNKK 51% goes to Bonk, Inc.'s treasury
        return { holdersRevenuePercentage: 0.02, protocolRevenuePercentage: 0.58, totalPercentage: 0.60 };
    }
    if (timestamp >= 1757462400) { // 2025-09-10: Buy/Burn 35% + SBR 4% + BonkRewards 4%
        return { holdersRevenuePercentage: 0.43, protocolRevenuePercentage: 0.17, totalPercentage: 0.60 };
    }
    if (timestamp >= 1754870400) { // 2025-08-11: Buy/Burn 40% + SBR 4% + BonkRewards 4%, Bonk, Inc. 10%
        return { holdersRevenuePercentage: 0.48, protocolRevenuePercentage: 0.12, totalPercentage: 0.60 };
    }
    if (timestamp >= PERCENTAGE_CHANGE_TIMESTAMP) {
        return { holdersRevenuePercentage: 0.58, protocolRevenuePercentage: 0.02, totalPercentage: 0.60 };
    }
        return { holdersRevenuePercentage: 0.43, protocolRevenuePercentage: 0.02, totalPercentage: 0.45 };
};

const fetchFromApi = async (options: FetchOptions) => {
    const timestamp = options.startOfDay;
    const data = await fetchURL("https://revenue.letsbonk.fun/api/revenue");
    const targetDate = new Date(getTimestampAtStartOfDayUTC(timestamp) * 1000);
    const targetDateStr = targetDate.toISOString().split('T')[0];
    const prevDate = new Date(getTimestampAtStartOfDayUTC(timestamp - 86400) * 1000);
    const prevDateStr = prevDate.toISOString().split('T')[0];

    const currentEntry = data.find((entry: any) => entry.timestamp.split('T')[0] === targetDateStr);
    const prevEntry = data.find((entry: any) => entry.timestamp.split('T')[0] === prevDateStr);
    if (!currentEntry) {
        throw new Error('No data found for the current date');
    }
    if (!prevEntry) {
        throw new Error('No data found for the previous date');
    }
    const { holdersRevenuePercentage, protocolRevenuePercentage, totalPercentage } = getLetsbonkPercentages(timestamp);
    // the api has one cumulative value per UTC day, spread evenly over the day's windows
    const windowShareOfDay = (options.endTimestamp - options.startTimestamp) / 86400;
    const dailyRevenueSol = (currentEntry.solRevenue - (prevEntry?.solRevenue || 0)) * windowShareOfDay;

    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();
    const dailyHoldersRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    dailyFees.addCGToken("solana", dailyRevenueSol, "BonkFun Trading Fees");
    dailyRevenue.addCGToken("solana", dailyRevenueSol * totalPercentage, "BonkFun Trading Fees");
    dailyHoldersRevenue.addCGToken("solana", dailyRevenueSol * holdersRevenuePercentage, "BonkFun Trading Fees");
    dailyProtocolRevenue.addCGToken("solana", dailyRevenueSol * protocolRevenuePercentage, "BonkFun Trading Fees");
    dailySupplySideRevenue.addCGToken("solana", dailyRevenueSol * (1 - totalPercentage), "Graphite's share of BonkFun fees");

    return {
        dailyFees,
        dailyUserFees: dailyFees,
        dailyRevenue,
        dailyProtocolRevenue,
        dailyHoldersRevenue,
        dailySupplySideRevenue,
    };
}

const fetchAllium = async (options: FetchOptions) => {
    const timestamp = options.startOfDay;
    const { platformFees, creatorFees } = await getLetsbonkFees(options)

    const { holdersRevenuePercentage, protocolRevenuePercentage, totalPercentage } = getLetsbonkPercentages(timestamp);

    const dailyFees = options.createBalances()
    const dailySupplySideRevenue = creatorFees.clone(1, "BonkFun Creator Fees")

    dailyFees.addBalances(platformFees, "BonkFun Trading Fees")
    dailyFees.addBalances(creatorFees, "BonkFun Creator Fees")

    const graphitePortion = platformFees.clone(1 - totalPercentage)
    dailySupplySideRevenue.addBalances(graphitePortion, "Graphite's share of BonkFun fees")

    const dailyRevenue = platformFees.clone(totalPercentage, "BonkFun Trading Fees")
    const dailyProtocolRevenue = platformFees.clone(protocolRevenuePercentage, "BonkFun Trading Fees")
    const dailyHoldersRevenue = platformFees.clone(holdersRevenuePercentage, "BonkFun Trading Fees")

    return {
        dailyFees,
        dailyUserFees: dailyFees,
        dailyRevenue,
        dailyProtocolRevenue,
        dailyHoldersRevenue,
        dailySupplySideRevenue,
    };
};

const fetch = async (options: FetchOptions) => {
    const timestamp = options.startOfDay;
    return timestamp >= 1755475200 ? fetchAllium(options) : fetchFromApi(options)
}


const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    start: '2025-04-27',
    chains: [CHAIN.SOLANA],
    dependencies: [Dependencies.ALLIUM],
    methodology: {
        Fees: "Fees are collected from users and distributed to holders and protocol.",
        Revenue: "Total Letsbonk Protocol Revenue and Holders Revenue",
        SupplySideRevenue: "Fees for coin creators.",
        ProtocolRevenue: "The part of LetsBONK's 60% share not paid to BONK holders. Before 11th aug 2025: 2% of total fees (marketing). From 11th aug 2025: 12% (marketing 2% + Bonk, Inc. 10%). From 10th sep 2025: 17% (also the 5 points Buy/burn gave up to community marketing). From 3rd dec 2025: 58% (Buy for BNKK 51%, BONK bought for the treasury of Bonk, Inc., plus marketing and community marketing). From 16th apr 2026: 58.4% (also the 0.4 points of BonkRewards' 2% that the split program's 20% creator rebate takes first).",
        HoldersRevenue: "Before 10th jun 2025: 43% of total fees (Buy/burn 35% + SBR 4% + BonkRewards 4%). From 10th jun 2025: 58% (Buy/burn 50% + SBR 4% + BonkRewards 4%). From 11th aug 2025: 48% (Buy/burn 40% + SBR 4% + BonkRewards 4%). From 10th sep 2025: 43% (Buy/burn 35% + SBR 4% + BonkRewards 4%). From 3rd dec 2025: 2% (BonkRewards only; burns and SBR stopped). From 16th apr 2026: 1.6% (BonkRewards 2% of the 80% left after the split program's 20% creator rebate)."
    },
    breakdownMethodology: {
        Fees: {
            "BonkFun Trading Fees": "Platform trading fees collected by LetsBONK.",
            "BonkFun Creator Fees": "Fees paid to coin creators.",
        },
        Revenue: {
            "BonkFun Trading Fees": "The portion of trading fees kept by LetsBONK.",
        },
        ProtocolRevenue: {
            "BonkFun Trading Fees": "The part of LetsBONK's 60% share not paid to BONK holders. Before 11th aug 2025: 2% of total fees (marketing). From 11th aug 2025: 12% (marketing 2% + Bonk, Inc. 10%). From 10th sep 2025: 17% (also the 5 points Buy/burn gave up to community marketing). From 3rd dec 2025: 58% (Buy for BNKK 51%, BONK bought for the treasury of Bonk, Inc., plus marketing and community marketing). From 16th apr 2026: 58.4% (also the 0.4 points of BonkRewards' 2% that the split program's 20% creator rebate takes first).",
        },
        SupplySideRevenue: {
            "BonkFun Creator Fees": "Fees paid to coin creators.",
            "Graphite's share of BonkFun fees": "Graphite Protocol's share of platform fees (BONKsol staking, hiring/growth, development, GP reserve, and partial marketing)."
        },
        HoldersRevenue: {
            "BonkFun Trading Fees": "Before 10th jun 2025: 43% of total fees (Buy/burn 35% + SBR 4% + BonkRewards 4%). From 10th jun 2025: 58% (Buy/burn 50% + SBR 4% + BonkRewards 4%). From 11th aug 2025: 48% (Buy/burn 40% + SBR 4% + BonkRewards 4%). From 10th sep 2025: 43% (Buy/burn 35% + SBR 4% + BonkRewards 4%). From 3rd dec 2025: 2% (BonkRewards only; burns and SBR stopped). From 16th apr 2026: 1.6% (BonkRewards 2% of the 80% left after the split program's 20% creator rebate).",
        }
    },
};

export default adapter;
