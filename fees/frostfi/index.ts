import { CHAIN } from '../../helpers/chains';
import { SimpleAdapter, FetchOptions } from '../../adapters/types';
import { METRIC } from '../../helpers/metrics';
import { getSwaps } from '../../dexs/frostfi/helper';

// Every swap pays a fee in its input coin. The protocol keeps its share (10% by default, at most 30%); a partner
// that routed the swap takes its referral share out of the protocol's; liquidity providers earn the rest.
const PROTOCOL_FEES = 'Swap Fees To Protocol';
const REFERRAL_FEES = 'Swap Fees To Referrers';

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const swaps = await getSwaps(options);
    for (const { coinIn, fee, protocolFee, refFee } of swaps) {
        const lpFee = fee - protocolFee - refFee;
        if (lpFee < 0n) throw new Error(`FrostFi swap fee split exceeds the fee: ${fee} < ${protocolFee} + ${refFee}`);

        dailyFees.add(coinIn, fee, METRIC.SWAP_FEES);
        dailyRevenue.add(coinIn, protocolFee, PROTOCOL_FEES);
        dailySupplySideRevenue.add(coinIn, lpFee, METRIC.LP_FEES);
        dailySupplySideRevenue.add(coinIn, refFee, REFERRAL_FEES);
    }

    return {
        dailyFees,
        dailyUserFees: dailyFees.clone(),
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue.clone(),
        dailySupplySideRevenue,
    };
};

const methodology = {
    Fees: 'Swap fees paid by traders on FrostFi concentrated-liquidity pools. Fees are dynamic: each pool has a base fee from its tier, raised during volatile trading.',
    UserFees: 'Swap fees paid by traders on FrostFi concentrated-liquidity pools.',
    Revenue: 'The protocol\'s share of swap fees, net of referral fees.',
    ProtocolRevenue: 'The protocol\'s share of swap fees, net of referral fees.',
    SupplySideRevenue: 'Swap fees earned by liquidity providers, plus fees paid to referral partners.',
};

const breakdownMethodology = {
    Fees: {
        [METRIC.SWAP_FEES]: 'Swap fees paid by traders, charged on the input coin of each swap.',
    },
    Revenue: {
        [PROTOCOL_FEES]: 'The protocol\'s share of swap fees.',
    },
    ProtocolRevenue: {
        [PROTOCOL_FEES]: 'The protocol\'s share of swap fees.',
    },
    SupplySideRevenue: {
        [METRIC.LP_FEES]: 'Swap fees earned by liquidity providers.',
        [REFERRAL_FEES]: 'Swap fees paid to referral partners that routed the swap.',
    },
};

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    adapter: {
        [CHAIN.SUI]: {
            fetch,
            start: '2026-12-29',
        },
    },
    methodology,
    breakdownMethodology,
};

export default adapter;
