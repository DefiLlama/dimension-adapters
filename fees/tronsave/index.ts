import PromisePool from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getTronscanTrxTransfers, TronscanTrxTransfer } from "../../helpers/tron";
import { postURL } from "../../utils/fetchURL";

const CONFIG = {
    TRON_SAVE_ADDRESS: "TWZEhq5JuUVvGtutNgnRBATbF8BnHGyn4S",
    // TronSave operator key granted active permission by Energy/Bandwidth providers
    // and owner permission by Early Unstake users (https://docs.tronsave.io/guides/unstake/register-unstake).
    BOT_ADDRESS: "TXUwRhntqX3kyALhtpC74JP8Nt6m2VMiYC",
    START_DATE: "2023-06-28",
} as const;

// Provider Profit Share (PS = 0.75) documented at https://docs.tronsave.io/concepts/pricing-and-apy
const PROVIDER_PROFIT_SHARE = 0.75;
const PROTOCOL_FEE_RATE = 1 - PROVIDER_PROFIT_SHARE;

// TronSave treasury wallets (daily 00:03 UTC profit sweeps that also return liquidity to the order wallet)
// and liquidity wallet funding Early Unstake advances.
const INTERNAL_WALLETS = new Set([
    "TLNmNnyPkJGC2266S7Goeutrmop97rZJiy", // treasury (2026-06-24+)
    "TDkELeW1T3n79zWALLQpstS2SpqBGFGY1c", // liquidity wallet
    "TJnH5nWMUxTU9MYnpw7Zkg8nyEsgk2YWKC", // treasury (2026-05..2026-06)
    "TBZx3NbVPyR4hAqQ1J1FDUQTyiPEk2MPwT", // treasury (2026-04)
    "TK4NkizTQsS4reJr9GFQbrH2LLeBw2Uv6r", // treasury (2026-01..2026-03)
    "TQho1NdotF85oRUjTSyQrgZMGvzMQpMpT1", // treasury (2023..2025)
]);

const REFUND_LOOKBACK_SECONDS = 2 * 86400;
const EARLY_UNSTAKE_CHECK_MIN_TRX = 500;
const BATCH_PAYOUT_MIN_RECIPIENTS = 30;
const TRON_ACCOUNT_RPC = "https://tron-rpc.publicnode.com/wallet/getaccount";

const FEES_LABEL = "Energy & Bandwidth Rental Fees";
const REVENUE_LABEL = "Rental Fees To Protocol";
const SUPPLY_LABEL = "Rental Fees To Providers";

const earlyUnstakeCache = new Map<string, boolean>();

function isSuccessfulTransfer(tx: TronscanTrxTransfer): boolean {
    if (tx.revert === 1) return false;
    if (tx.contract_ret && tx.contract_ret !== "SUCCESS") return false;
    return true;
}

async function isEarlyUnstakeWallet(address: string): Promise<boolean> {
    const cached = earlyUnstakeCache.get(address);
    if (cached !== undefined) return cached;

    const account = await postURL(TRON_ACCOUNT_RPC, { address, visible: true });
    if (!account || typeof account !== "object" || !account.address) {
        throw new Error(`tronsave: missing TRON account response for ${address}`);
    }
    const keys: Array<{ address?: string }> = account.owner_permission?.keys ?? [];
    const ownedByBot = keys.some((k) => k?.address === CONFIG.BOT_ADDRESS);
    earlyUnstakeCache.set(address, ownedByBot);
    return ownedByBot;
}

async function fetch({ createBalances, endTimestamp, fromTimestamp }: FetchOptions) {
    const fromMs = fromTimestamp * 1000;
    const endMs = endTimestamp * 1000;
    const lookbackFromTimestamp = fromTimestamp - REFUND_LOOKBACK_SECONDS;
    const lookbackFromMs = lookbackFromTimestamp * 1000;

    // Fetch incoming transfers with a 48h prior lookback so refunds landing a day or two
    // after a buyer's rental payment match that buyer's prior inflows.
    const incomingAll = await getTronscanTrxTransfers({
        address: CONFIG.TRON_SAVE_ADDRESS,
        fromTimestamp: lookbackFromTimestamp,
        endTimestamp,
        direction: "2",
    });
    const outgoingRaw = await getTronscanTrxTransfers({
        address: CONFIG.TRON_SAVE_ADDRESS,
        fromTimestamp,
        endTimestamp,
        direction: "1",
    });

    const windowInBySender = new Map<string, number>();
    const lookbackInBySender = new Map<string, number>();

    for (const tx of incomingAll) {
        if (!isSuccessfulTransfer(tx)) continue;
        if (tx.block_timestamp < lookbackFromMs || tx.block_timestamp >= endMs) continue;
        const sender = tx.from;
        if (!sender || sender === CONFIG.TRON_SAVE_ADDRESS || INTERNAL_WALLETS.has(sender)) continue;
        const trx = Number(tx.amount || 0) / 1_000_000;
        if (trx <= 0) continue;

        lookbackInBySender.set(sender, (lookbackInBySender.get(sender) ?? 0) + trx);
        if (tx.block_timestamp >= fromMs) {
            windowInBySender.set(sender, (windowInBySender.get(sender) ?? 0) + trx);
        }
    }

    // Early Unstake users permanently transfer owner_permission to BOT_ADDRESS; when their
    // unstaked TRX matures 14 days later, the principal is swept to TRON_SAVE_ADDRESS.
    const largeSenders = [...windowInBySender.entries()]
        .filter(([, trx]) => trx >= EARLY_UNSTAKE_CHECK_MIN_TRX)
        .map(([sender]) => sender);

    const earlyUnstakeSenders = new Set<string>();
    const { errors } = await PromisePool.withConcurrency(5)
        .for(largeSenders)
        .process(async (sender) => {
            if (await isEarlyUnstakeWallet(sender)) {
                earlyUnstakeSenders.add(sender);
            }
        });
    if (errors.length) throw errors[0];

    let buyerInTrx = 0;
    for (const [sender, trx] of windowInBySender.entries()) {
        if (earlyUnstakeSenders.has(sender)) continue;
        buyerInTrx += trx;
    }

    // Identify daily provider payout batches (minutes with >= 30 distinct non-internal payees)
    // so batch earnings to resellers who also buy energy are not treated as buyer refunds.
    const windowOut = outgoingRaw.filter(
        (tx) =>
            isSuccessfulTransfer(tx) &&
            tx.block_timestamp >= fromMs &&
            tx.block_timestamp < endMs &&
            tx.to &&
            tx.to !== CONFIG.TRON_SAVE_ADDRESS &&
            !INTERNAL_WALLETS.has(tx.to)
    );

    const minutePayees = new Map<number, Set<string>>();
    for (const tx of windowOut) {
        const minute = Math.floor(tx.block_timestamp / 60_000);
        let set = minutePayees.get(minute);
        if (!set) {
            set = new Set<string>();
            minutePayees.set(minute, set);
        }
        set.add(tx.to);
    }

    const batchMinutes = new Set<number>();
    for (const [minute, payees] of minutePayees.entries()) {
        if (payees.size >= BATCH_PAYOUT_MIN_RECIPIENTS) batchMinutes.add(minute);
    }

    const nonBatchOutByRecipient = new Map<string, number>();
    for (const tx of windowOut) {
        if (batchMinutes.has(Math.floor(tx.block_timestamp / 60_000))) continue;
        const trx = Number(tx.amount || 0) / 1_000_000;
        if (trx <= 0) continue;
        nonBatchOutByRecipient.set(tx.to, (nonBatchOutByRecipient.get(tx.to) ?? 0) + trx);
    }

    // Subtract buyer refunds (unused rental duration / cancelled orders) while ignoring
    // Early Unstake advance payouts whose outgoing amount exceeds any recent buyer payments.
    let buyerRefundTrx = 0;
    for (const [recipient, outTrx] of nonBatchOutByRecipient.entries()) {
        if (earlyUnstakeSenders.has(recipient)) continue;
        const recentIn = lookbackInBySender.get(recipient) ?? 0;
        if (recentIn > 0 && outTrx <= recentIn) {
            buyerRefundTrx += outTrx;
        }
    }

    const netRentalTrx = buyerInTrx - buyerRefundTrx;
    const protocolTrx = netRentalTrx * PROTOCOL_FEE_RATE;
    const supplySideTrx = netRentalTrx - protocolTrx;

    const dailyFees = createBalances();
    const dailyRevenue = createBalances();
    const dailySupplySideRevenue = createBalances();

    dailyFees.addCGToken("tron", netRentalTrx, FEES_LABEL);
    dailyRevenue.addCGToken("tron", protocolTrx, REVENUE_LABEL);
    dailySupplySideRevenue.addCGToken("tron", supplySideTrx, SUPPLY_LABEL);

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
        dailySupplySideRevenue,
    };
}

const methodology = {
    Fees: "Net TRX paid by buyers to TronSave's order wallet for TRON Energy and Bandwidth rentals, excluding internal treasury and liquidity transfers, matured Early Unstake principal recoveries, and refunded orders.",
    Revenue: "TronSave's 25% protocol share of net Energy and Bandwidth rental fees (1 minus the documented 0.75 provider profit share).",
    ProtocolRevenue: "TronSave's 25% protocol share of net Energy and Bandwidth rental fees, retained by the protocol treasury.",
    SupplySideRevenue: "The 75% provider profit share of net Energy and Bandwidth rental fees paid out to external TRX stakers supplying resources on TronSave.",
};

const breakdownMethodology = {
    Fees: {
        [FEES_LABEL]: "Net TRX paid by buyers for TRON Energy and Bandwidth rentals after excluding internal transfers, Early Unstake principal recoveries, and buyer refunds.",
    },
    Revenue: {
        [REVENUE_LABEL]: "Protocol share (25%) of net Energy and Bandwidth rental fees.",
    },
    ProtocolRevenue: {
        [REVENUE_LABEL]: "Protocol share (25%) of net Energy and Bandwidth rental fees retained by the treasury.",
    },
    SupplySideRevenue: {
        [SUPPLY_LABEL]: "Provider profit share (75%) of net Energy and Bandwidth rental fees paid to TRX stakers.",
    },
};

const adapter: SimpleAdapter = {
    methodology,
    breakdownMethodology,
    version: 2,
    adapter: {
        [CHAIN.TRON]: {
            fetch,
            start: CONFIG.START_DATE,
        },
    },
    // Buyer refunds for unused rental duration can land hours after payment, so hourly slices can go negative.
    pullHourly: false,
    // A large refund of a prior day's unfilled rental order can exceed the current day's new inflows.
    allowNegativeValue: true,
};

export default adapter;
