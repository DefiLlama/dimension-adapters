import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { httpPost } from "../../utils/fetchURL";

// TxFlow pays these out of the trading fees in USDC to perp accounts, in one batch during the UTC day after the trading day.
// sentEveryDayFrom: first trading day from which the wallet has sent a batch on every following day, so an empty day means missing data
const PAYOUT_WALLETS = {
    "Referral And Affiliate Commissions": { wallet: "0x7f88054a0ddb88bfccf3b0b7226468682a90cf48", sentEveryDayFrom: "2026-06-18" },
    "Fee Credit Reimbursements": { wallet: "0x7a2db8204108c2148cdf747c8e114df147fa038b", sentEveryDayFrom: "2026-07-17" },
}
const LEDGER_PAGE_SIZE = 300

// USDC the wallet sent during [startMs, endMs), read newest first in pages of 300
async function getUsdcSent(wallet: string, startMs: number, endMs: number) {
    const sends = new Map<string, number>();
    let endTimeMs = endMs - 1;
    while (true) {
        const rows = await httpPost("https://rpc.txflow.com/info", { type: "userNonFundingLedgerUpdates", user: wallet, startTimeMs: startMs, endTimeMs });
        if (!Array.isArray(rows)) throw new Error(`Unexpected ledger response for ${wallet}`);
        const before = sends.size;
        for (const { hash, delta } of rows) {
            if (delta.type === "tokenSend" && delta.user.toLowerCase() === wallet && delta.token.startsWith("USDC:"))
                sends.set(hash, Number(delta.usdcValue));
        }
        if (rows.length < LEDGER_PAGE_SIZE) break;
        if (sends.size === before) throw new Error(`Ledger pagination stalled for ${wallet} at ${endTimeMs}`);
        endTimeMs = Math.min(...rows.map((row: any) => row.time));
    }
    return [...sends.values()].reduce((sum, amount) => sum + amount, 0);
}

async function fetch(options: FetchOptions) {
    // each day's payouts are sent during the next UTC day, so the day is only complete once that day has ended
    const payoutStart = options.startOfDay + 86400;
    const payoutEnd = payoutStart + 86400;
    if (Date.now() / 1000 < payoutEnd) {
        throw new Error(`Payouts for ${options.dateString} are not settled yet`);
    }

    const duneQuery = `
        SELECT
            volume,
            fee
        FROM
            dune.txflow_mainnet.platform_daily_trades
        WHERE
            date = DATE '${options.dateString}'
        ORDER BY fee
        LIMIT 1
    `;

    const result = await queryDuneSql(options, duneQuery);

    if (!result || result.length === 0) {
        throw new Error(`No data found for date ${options.dateString}`);
    }

    const dailyVolume = options.createBalances();
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const sentByLabel: Record<string, number> = {};
    let payouts = 0;
    for (const [label, { wallet, sentEveryDayFrom }] of Object.entries(PAYOUT_WALLETS)) {
        sentByLabel[label] = await getUsdcSent(wallet, payoutStart * 1000, payoutEnd * 1000);
        if (sentByLabel[label] === 0 && options.dateString >= sentEveryDayFrom) {
            throw new Error(`No ${label} sent by ${wallet} for ${options.dateString}`);
        }
        payouts += sentByLabel[label];
    }

    // a batch that settles more than the day's fees (the first commission batch, sent 2026-06-15, covered more than one day)
    // is capped at the day's fees, so Revenue stops at zero instead of going negative
    const share = payouts > result[0].fee ? result[0].fee / payouts : 1;
    for (const [label, sent] of Object.entries(sentByLabel)) {
        dailySupplySideRevenue.addUSDValue(sent * share, label);
    }

    // payouts come out of maker and taker fees in the same 1:3 split as Fees
    const kept = share < 1 ? 0 : result[0].fee - payouts;
    dailyVolume.addUSDValue(result[0].volume);
    dailyFees.addUSDValue(result[0].fee / 4, "Maker Fees");
    dailyFees.addUSDValue(result[0].fee * 3 / 4, "Taker Fees");
    dailyRevenue.addUSDValue(kept / 4, "Maker Fees");
    dailyRevenue.addUSDValue(kept * 3 / 4, "Taker Fees");

    return {
        dailyVolume,
        dailyFees,
        dailyUserFees: dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
        dailySupplySideRevenue,
    }
}

const methodology = {
    Volume: "Total daily trading volume from all perpetual markets on TxFlow.",
    Fees: 'Fees collected from user trading fees and funding fees on TxFlow perpetual markets.',
    UserFees: 'Fees collected from user trading fees on TxFlow perpetual markets.',
    Revenue: "Trading fees TxFlow keeps after paying referral and affiliate commissions and Fee Credit reimbursements out of them.",
    ProtocolRevenue: "Trading fees TxFlow keeps after paying referral and affiliate commissions and Fee Credit reimbursements out of them, all of it kept by the protocol.",
    SupplySideRevenue: "Referral and affiliate commissions and Fee Credit reimbursements TxFlow pays out of each day's trading fees, in USDC the next day, capped at that day's fees.",
}

const breakdownMethodology = {
    Fees: {
        "Maker Fees": "0.015% of the trade volume is collected as maker fees.",
        "Taker Fees": "0.045% of the trade volume is collected as taker fees.",
    },
    Revenue: {
        "Maker Fees": "Maker fees TxFlow keeps after the referral, affiliate and Fee Credit payouts.",
        "Taker Fees": "Taker fees TxFlow keeps after the referral, affiliate and Fee Credit payouts.",
    },
    ProtocolRevenue: {
        "Maker Fees": "Maker fees TxFlow keeps after the referral, affiliate and Fee Credit payouts.",
        "Taker Fees": "Taker fees TxFlow keeps after the referral, affiliate and Fee Credit payouts.",
    },
    SupplySideRevenue: {
        "Referral And Affiliate Commissions": "USDC commissions paid to referrers, affiliates and builders from 0x7f88054a0ddb88bfccf3b0b7226468682a90cf48 for the day's trading fees of the users they referred.",
        "Fee Credit Reimbursements": "USDC paid back from 0x7a2db8204108c2148cdf747c8e114df147fa038b to traders whose Fee Credits cover the day's trading fees.",
    },
}

const adapter: SimpleAdapter = {
    fetch,
    chains: [CHAIN.TXFLOW],
    start: '2026-03-26',
    methodology,
    breakdownMethodology,
    isExpensiveAdapter: true,
    dependencies: [Dependencies.DUNE],
}

export default adapter;