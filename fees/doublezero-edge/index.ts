import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";
import coreAssets from "../../helpers/coreAssets.json"

const NETWORK_CONTRIBUTORS = "DoubleZero Network Contributors";
const SHRED_ORIGINATING_VALIDATORS = "Shred-Originating Validators";
const PROTOCOL_CLIENT_TEAMS = "Protocol Client Teams";
const PROTOCOL_SECURITY_BURN = "Protocol Security Burn";
const EDGE_SHRED_SUBSCRIPTIONS = "Edge Shred Subscriptions";
const EDGE_FEED_SUBSCRIPTIONS = "Edge Feed Subscriptions";

const SHRED_PROGRAM = "dzshrr3yL57SB13sJPYHYo3TV8Bo1i1FxkyrZr3bKNE";
const FEED_PROGRAM = "J9gupbyffs4XAoKn5NrJ4hrbdqW5ZfvMDaaas3FtH8yC";
const CROSSMINT_PROGRAM = "XmSwiXQsxSZYKVYbSAkkvQVvdrKo1nwwfvZBPQrLzbU";
// closed in tx 2ZGMjo6vAhKPi1ruii4FRvcHEWsTtXxK3yFwdUgFcMffFxjdNGDyRJwSQEpVB9wd6RactXJcmHHqv75LUNgDZDwx
const SHRED_PROGRAM_CLOSED_AT = Date.UTC(2026, 10, 6) / 1000;
// collect feed payment crypto v1, crypto v2, crossmint v1, crossmint v2
const COLLECT_FEED_PAYMENT_DISCRIMINATORS = ["0x23ebb2ff9f939f09", "0xfb3b81029df1e10b", "0x1d2379d62bdced95", "0x335a09d763640dde"];

const shredSettlementsQuery = `
    WITH settlement_ix AS (
        SELECT DISTINCT
            tx_id
        FROM solana.instruction_calls
        WHERE executing_account = '${SHRED_PROGRAM}'
            AND tx_success
            AND array_join(log_messages, ' ') LIKE '%Transferred % USDC to shred distribution%'
            AND TIME_RANGE
    )
    SELECT SUM(t.amount) AS usdc_amount
    FROM tokens_solana.transfers t
    JOIN settlement_ix i
        ON t.tx_id = i.tx_id
        AND TIME_RANGE
    WHERE t.token_mint_address = '${coreAssets.solana.USDC}'
        AND t.outer_executing_account = '${SHRED_PROGRAM}'
        AND TIME_RANGE`;

const feedPaymentsQuery = `
    WITH feed_payment_ix AS (
        SELECT DISTINCT
            tx_id,
            outer_instruction_index
        FROM solana.instruction_calls
        WHERE executing_account = '${FEED_PROGRAM}'
            AND tx_success
            AND varbinary_substring(data, 1, 8) IN (${COLLECT_FEED_PAYMENT_DISCRIMINATORS.join(", ")})
            AND TIME_RANGE
    )
    SELECT SUM(t.amount) AS usdc_amount
    FROM tokens_solana.transfers t
    JOIN feed_payment_ix i
        ON t.tx_id = i.tx_id
        AND t.outer_instruction_index = i.outer_instruction_index
    WHERE t.token_mint_address = '${coreAssets.solana.USDC}'
        AND t.outer_executing_account IN ('${FEED_PROGRAM}', '${CROSSMINT_PROGRAM}')
        AND TIME_RANGE`;

const fetch: any = async (options: FetchOptions) => {
    assertDuneSolanaIndexed(options);
    const dailyFees = options.createBalances();
    if (options.startTimestamp < SHRED_PROGRAM_CLOSED_AT) {
        const [shredSettlements] = await queryDuneSql(options, shredSettlementsQuery);
        dailyFees.add(coreAssets.solana.USDC, shredSettlements?.usdc_amount ?? 0, EDGE_SHRED_SUBSCRIPTIONS);
    }
    const [feedPayments] = await queryDuneSql(options, feedPaymentsQuery);
    dailyFees.add(coreAssets.solana.USDC, feedPayments?.usdc_amount ?? 0, EDGE_FEED_SUBSCRIPTIONS);

    const dailySupplySideRevenue = options.createBalances();
    dailySupplySideRevenue.addBalances(dailyFees.clone(0.45), NETWORK_CONTRIBUTORS);
    dailySupplySideRevenue.addBalances(dailyFees.clone(0.2925), SHRED_ORIGINATING_VALIDATORS);
    dailySupplySideRevenue.addBalances(dailyFees.clone(0.1575), PROTOCOL_CLIENT_TEAMS);
    const dailyHoldersRevenue = dailyFees.clone(0.1, PROTOCOL_SECURITY_BURN)

    return {
    dailyFees,
    dailyRevenue: dailyHoldersRevenue,
    dailyProtocolRevenue: 0,
    dailyHoldersRevenue,
    dailySupplySideRevenue
    }
}

const breakdownMethodology = {
    Fees: {
        [EDGE_SHRED_SUBSCRIPTIONS]: "USDC payments for DoubleZero Edge shred subscriptions, measured from settled transfers into the shred distribution flow.",
        [EDGE_FEED_SUBSCRIPTIONS]: "USDC paid by subscribers for DoubleZero Edge feeds (Solana shreds and market data), directly or through Crossmint, counted on the day paid.",
    },
    Revenue: {
        [PROTOCOL_SECURITY_BURN]: "10% of gross Edge revenue is burned in 2Z for protocol security.",
    },
    SupplySideRevenue: {
        [NETWORK_CONTRIBUTORS]: "45% of gross Edge revenue, equal to 50% of the post-burn remainder, is distributed to DoubleZero network contributors proportional to contribution.",
        [SHRED_ORIGINATING_VALIDATORS]: "29.25% of gross Edge revenue, equal to 32.5% of the post-burn remainder, is distributed to shred-originating validators proportional to leader shreds.",
        [PROTOCOL_CLIENT_TEAMS]: "15.75% of gross Edge revenue, equal to 17.5% of the post-burn remainder, is distributed to protocol client teams proportional to shred distribution.",
    },
    HoldersRevenue: {
        [PROTOCOL_SECURITY_BURN]: "10% of gross Edge revenue is burned in 2Z for protocol security.",
    },
}

const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    chains: [CHAIN.SOLANA],
    start: '2026-05-01',
    dependencies: [Dependencies.DUNE],
    isExpensiveAdapter: true,
    methodology: {
        Fees: "USDC paid by DoubleZero Edge subscribers for Solana shred and market-data feeds, counted on the day the payment settles on-chain.",
        Revenue: "10% of Edge revenue is burned in 2Z for protocol security.",
        ProtocolRevenue: "No protocol revenue",
        HoldersRevenue: "10% of Edge revenue is burned in 2Z for protocol security.",
        SupplySideRevenue: "90% of Edge revenue is distributed: 50% of the remainder to DoubleZero network contributors, 32.5% to shred-originating validators, and 17.5% to protocol client teams."
    },
    breakdownMethodology,
};

export default adapter;
