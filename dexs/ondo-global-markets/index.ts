import { CHAIN } from "../../helpers/chains";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryDuneSql } from "../../helpers/dune";
import { METRIC } from "../../helpers/metrics";

const TRADE_EXECUTED_ABI = "event TradeExecuted (uint256 executionId, uint256 attestationId, uint256 chainId, bytes32 userId, uint8 side, address asset, uint256 price, uint256 quantity, uint256 expiration, bytes32 additionalData)";
const SIDE_REDEEM = 1;

// 0.05% per redemption, no mint fee: https://docs.ondo.finance/ondo-stocks/fees-and-taxes
// The docs listed no redemption fee until the 2026-11-10 snapshot (EU base prospectus expired 2026-11-11)
const REDEMPTION_FEE = 0.0005;
const REDEMPTION_FEE_START = '2026-11-12';
const REDEMPTION_FEES_TO_ONDO = 'Redemption Fees To Ondo';

const chainConfig : Record<string, { contract: string; start: string }> = {
    [CHAIN.ETHEREUM]: {
        contract: '0x2c158BC456e027b2AfFCCadF1BDBD9f5fC4c5C8c',
        start: '2025-07-15',
    },
    [CHAIN.BSC]: {
        contract: '0x91f8Aff3738825e8eB16FC6f6b1A7A4647bDB299',
        start: '2025-10-09',
    },
    [CHAIN.SOLANA]: {
        contract: 'XzTT4XB8m7sLD2xi6snefSasaswsKCxx5Tifjondogm',
        start: '2026-01-20',
    },
}

const fetchEvmTrades = async (options: FetchOptions) => {
    const trades = await options.getLogs({
        target: chainConfig[options.chain].contract,
        eventAbi: TRADE_EXECUTED_ABI,
    });

    let volume = 0;
    let redemptionVolume = 0;
    trades.forEach((trade: any) => {
        const notional = (Number(trade.quantity) / 1e18) * (Number(trade.price) / 1e18);
        volume += notional;
        if (Number(trade.side) === SIDE_REDEEM) redemptionVolume += notional;
    });

    return { volume, redemptionVolume };
}

// On Solana the GM program emits TradeExecuted with only an execution_id; the
// notional lives in the mint/redeem instruction args. Decode price+amount from
// the instruction data (Anchor: 8-byte discriminator, 16-byte attestation_id,
// then u64 price at byte 25 and u64 amount at byte 33, both scaled by 1e9).
const SOLANA_MINT_DISCRIMINATORS = [
    '0x19745c2d2bbc5f3a', // mint_with_usdon
    '0x801c85ad478eb9ce', // mint_with_usdc
];
const SOLANA_REDEEM_DISCRIMINATORS = [
    '0xe7795d218ffc520d', // redeem_for_usdon
    '0x9609d7dcff9d4a4e', // redeem_for_usdc
];

const fetchSolanaTrades = async (options: FetchOptions) => {
    const [row] = await queryDuneSql(options, `
        SELECT
            COALESCE(SUM(notional), 0) AS volume,
            COALESCE(SUM(IF(is_redeem, notional)), 0) AS redemption_volume
        FROM (
            SELECT
                bytearray_substring(data, 1, 8) IN (${SOLANA_REDEEM_DISCRIMINATORS.join(', ')}) AS is_redeem,
                (bytearray_to_uint256(bytearray_reverse(bytearray_substring(data, 25, 8))) / 1e9)
                * (bytearray_to_uint256(bytearray_reverse(bytearray_substring(data, 33, 8))) / 1e9) AS notional
            FROM solana.instruction_calls
            WHERE TIME_RANGE
                AND tx_success
                AND executing_account = '${chainConfig[options.chain].contract}'
                AND bytearray_substring(data, 1, 8) IN (${[...SOLANA_MINT_DISCRIMINATORS, ...SOLANA_REDEEM_DISCRIMINATORS].join(', ')})
        )
    `);

    return { volume: row.volume, redemptionVolume: row.redemption_volume };
}

const fetch = async (options: FetchOptions) => {
    let trades;
    if (options.chain === CHAIN.SOLANA) {
        const tenHoursAgo = Date.now() - (10 * 60 * 60 * 1000);
        if ((options.toTimestamp * 1000) > tenHoursAgo) {
            throw new Error("End timestamp is less than 10 hours ago, skipping due to dune indexing delay");
        }
        trades = await fetchSolanaTrades(options);
    } else {
        trades = await fetchEvmTrades(options);
    }

    const dailyVolume = options.createBalances();
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    dailyVolume.addUSDValue(trades.volume);

    if (options.dateString >= REDEMPTION_FEE_START) {
        const redemptionFees = trades.redemptionVolume * REDEMPTION_FEE;
        dailyFees.addUSDValue(redemptionFees, METRIC.MINT_REDEEM_FEES);
        dailyRevenue.addUSDValue(redemptionFees, REDEMPTION_FEES_TO_ONDO);
    }

    return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
}

const methodology = {
    Volume: 'Buy and sell volume of Ondo tokenized stocks and ETFs on Ondo Global Markets: on Ethereum and BNB Chain from on-chain TradeExecuted events, and on Solana from the program mint/redeem trades (price times quantity) routed through Jupiter.',
    Fees: 'The 0.05% fee users pay when they redeem Ondo tokenized stocks and ETFs, counted from 2026-11-12, when Ondo introduced it. Minting is free. Excludes the quote spread Ondo keeps, which is not visible on-chain.',
    Revenue: 'All 0.05% redemption fees paid by users, kept by Ondo.',
    ProtocolRevenue: 'All 0.05% redemption fees paid by users, kept by Ondo Global Markets.',
};

const breakdownMethodology = {
    Fees: {
        [METRIC.MINT_REDEEM_FEES]: '0.05% of the value of each redemption. Minting has no fee.',
    },
    Revenue: {
        [REDEMPTION_FEES_TO_ONDO]: 'All redemption fees, kept by Ondo.',
    },
    ProtocolRevenue: {
        [REDEMPTION_FEES_TO_ONDO]: 'All redemption fees, kept by Ondo Global Markets.',
    },
};

const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    chains: [CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.SOLANA],
    adapter: chainConfig,
    methodology,
    breakdownMethodology,
    dependencies: [Dependencies.DUNE],
    isExpensiveAdapter: true,
};

export default adapter;
