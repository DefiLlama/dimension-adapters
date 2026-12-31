import { FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { sumTronscanTrxTransfers } from "../../helpers/tron";

const CONFIG = {
    CATFEE_ADDRESS: "TCatFee7NWfcD7nD372Udn49H5ok8rYy6Q",
    START_TIMESTAMP: 1735210273,
} as const;

// Wallets that collect per-order energy payments (Transaction Handoff payee addresses), by first payment received.
// TCatFeeCUDo was retired in tx 872da4dfd2c9f2fa2adb99b27f7b58a0d0bf14bfd0d942a735f91cfbc3243771 (2026-01-17 10:58 UTC),
// minutes after TCatFeeJNs3 received its first payment.
const ORDER_PAYMENT_WALLETS = [
    { address: "TCatFeeCUDoSH2XV8ptSLuenZ74VXz9Bdr", start: 1760659200, end: 1768647501 }, // 2025-10-17
    { address: "TCatFeeAZBNnGSuEDDHK46UZ98sf3CYtFm", start: 1766275200 }, // 2025-12-21
    { address: "TCatFeeJNs3D8TeVs9frNz9DMDnjT832nb", start: 1768608000 }, // 2026-01-17
];

// CatFee's own wallets: transfers between them (sweeps, liquidity moved back from the operating pool) are not fees.
const INTERNAL_WALLETS = [
    CONFIG.CATFEE_ADDRESS,
    ...ORDER_PAYMENT_WALLETS.map(({ address }) => address),
    "TGVDse7geUTDT6CRTeE7dqpU5MrFuQMCTA", // operating pool the collection wallets sweep to
    "TMYUnKq6dNKM5aQ4ZA9oeBU8KB4mYAh3qt", // helper wallet the collection wallets sweep to
];

async function fetch({ createBalances, endTimestamp, fromTimestamp }: FetchOptions) {
    const dailyFees = createBalances();
    const wallets = [
        CONFIG.CATFEE_ADDRESS,
        ...ORDER_PAYMENT_WALLETS.filter(({ start, end }) => endTimestamp > start && (!end || fromTimestamp < end)).map(({ address }) => address),
    ];
    let totalFees = 0;
    for (const address of wallets)
        totalFees += await sumTronscanTrxTransfers({ address, fromTimestamp, endTimestamp, excludeFrom: INTERNAL_WALLETS });
    dailyFees.addCGToken('tron', totalFees, 'Buying Energy');

    return {
        dailyFees,
        dailySupplySideRevenue: dailyFees,
        dailyRevenue: 0, // catfee takes no comission or fees
    };
}

export default {
    methodology: {
        Fees: "All fees paid by users for buying energy: TRX received by CatFee's top-up wallet and its per-order payment wallets, excluding transfers between CatFee's own wallets.",
        SupplySideRevenue: "All fees are distributed to supply side TRX stakers.",
        Revenue: "No revenue for protocol.",
    },
    breakdownMethodology: {
        Fees: {
            'Buying Energy': "TRX paid by users for buying energy, as account top-ups and per-order payments, excluding transfers between CatFee's own wallets.",
        },
        SupplySideRevenue: {
            'Buying Energy': 'All fees are distributed to supply side TRX stakers.',
        },
        Revenue: {
            'Buying Energy': 'No revenue for protocol.',
        },
    },
    version: 2,
    fetch,
    chains: [CHAIN.TRON],
    start: CONFIG.START_TIMESTAMP,
    pullHourly: true,
};
