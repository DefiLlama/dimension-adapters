import { ChainApi, util } from "@defillama/sdk";
import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPositionedLogArgs, PositionedLogArgs } from "../../helpers/logs";
import { METRIC } from "../../helpers/metrics";

const USDAT = "0x23238f20b894f29041f48D88eE91131C395Aaa71";
const sUSDat = "0xD166337499E176bbC38a1FBd113Ab144e5bd2Df7";
const STRC_ORACLE = "0x5f7eCD0D045c393da6cb6c933c671AC305A871BF";
const STRC_MIRROR_MODULE = "0xa2Cf4B9410cEbcDCeb3cFf772aC0219F6D1105C9";
const STRCON_MODULE = "0x3C0f0b502aa7C2ed85620f7f52B8eFb8049b1ECf";
// sUSDat.getWithdrawalQueue() since the V2 upgrade; it settles requests through sUSDat.redeemQueuedShares, which keeps the fee in the vault
const SUSDAT_WITHDRAWAL_QUEUE = "0x4Bc9FEC04F0F95e9b42a3EF18F3C96fB57923D2e";

const BALANCE_DECIMALS = 6;
const STRCON_DECIMALS = 18;

const BPS = 10000;
// STRC backing left sUSDat.strcBalance for the STRC mirror module and the STRCon module.
// https://saturncredit.gitbook.io/saturn-docs/solution
const STRCON_MIGRATION = 1790780327; // 2026-09-30 14:58:47 UTC, block 26091045
// sUSDat V2 upgrade (proxy initializer): https://etherscan.io/tx/0xead3a4bde840e188af9dfdd42f5aaa1187dd3b60abb628f461df6d9d5406f50f
const SUSDAT_V2_UPGRADE_BLOCK = 26091045;

const METRICS = {
    STRC_PRICE_FLUCTUATIONS: "Effect of STRC price fluctuations",
    STRC_YIELD_TO_STAKERS: "STRC rewards to stakers",
    USDAT_YIELD_TO_PROTOCOL: "Tbill yields to protocol",
    USDAT_YIELD_TO_RISK_RESERVE: "Tbill yields to risk reserve",
}

// Sources:
// - USDat / sUSDat docs: https://saturncredit.gitbook.io/saturn-docs/solution
// - Fees (no performance fee in V2, deposit and withdrawal fees stay in the vault): https://saturncredit.gitbook.io/saturn-docs/get-started/saturn-faqs
// - Risk reserve funded by the USDat reserve yield until the V2 upgrade: https://web.archive.org/web/20260929081634/https://saturncredit.gitbook.io/saturn-docs/operations-and-governance/fees-and-risk-reserve
// - Verified contracts: https://etherscan.io/address/0xD166337499E176bbC38a1FBd113Ab144e5bd2Df7#code
// - M0 JMI yield model: https://docs.m0.org/build/models/treasury/jmi/overview/
const Event = {
    Deposit: "event Deposit(address indexed sender,address indexed owner,uint256 assets,uint256 shares)",
    RewardsReceived: "event RewardsReceived(uint256 amount,uint256 newVestingAmount)",
    YieldClaimed: "event YieldClaimed(uint256 amount)",
    DepositFeeUpdated: "event DepositFeeUpdated(uint256 newFee)",
    RedemptionFeesUpdated: "event RedemptionFeesUpdated(uint16 baseBps, uint16 elevatedBps)",
    MarketModeChanged: "event MarketModeChanged(uint8 oldMode, uint8 newMode)",
    RegularModeAuthorized: "event RegularModeAuthorized(uint64 validUntil)",
    WithdrawalProcessed: "event WithdrawalProcessed(uint256 indexed tokenId, uint256 shares, uint256 usdatAmount)",
};
const ABI = {
    depositFeeBps: "uint256:depositFeeBps",
    elevatedDepositFeeBps: "uint256:elevatedDepositFeeBps",
    baseRedemptionFeeBps: "uint16:baseRedemptionFeeBps",
    elevatedRedemptionFeeBps: "uint16:elevatedRedemptionFeeBps",
    regularModeValidUntil: "uint64:regularModeValidUntil",
    getPrice: "function getPrice() view returns (uint256 price, uint8 priceDecimals)",
    strconPrice: "function getPrice() view returns (uint256)",
    primaryFeed: "address:primaryFeed",
    latestAnswer: "int256:latestAnswer",
};

// Replays the V2 market mode: deposits pay elevatedDepositFeeBps and withdrawals elevatedRedemptionFeeBps,
// except while a Regular-mode authorization is live (no deposit fee, baseRedemptionFeeBps on withdrawals).
async function getV2VaultFees(options: FetchOptions, deposits: PositionedLogArgs[], withdrawals: PositionedLogArgs[]) {
    const fromBlock = Math.max(await options.getFromBlock(), SUSDAT_V2_UPGRADE_BLOCK);
    let depositFeeBps = 0n;
    let baseRedemptionFeeBps = 0n;
    let elevatedRedemptionFeeBps = 0n;
    let validUntil = 0;
    // The upgrade block's initializer emits the fee events, so later windows read the opening state.
    if (fromBlock > SUSDAT_V2_UPGRADE_BLOCK) {
        const api = new ChainApi({ chain: options.chain, block: fromBlock - 1 });
        depositFeeBps = BigInt(await api.call({ target: sUSDat, abi: ABI.elevatedDepositFeeBps }));
        baseRedemptionFeeBps = BigInt(await api.call({ target: sUSDat, abi: ABI.baseRedemptionFeeBps }));
        elevatedRedemptionFeeBps = BigInt(await api.call({ target: sUSDat, abi: ABI.elevatedRedemptionFeeBps }));
        validUntil = Number(await api.call({ target: sUSDat, abi: ABI.regularModeValidUntil }));
    }

    const [depositFeeLogs, redemptionFeeLogs, modeLogs, regularLogs] = await Promise.all([Event.DepositFeeUpdated, Event.RedemptionFeesUpdated, Event.MarketModeChanged, Event.RegularModeAuthorized]
        .map(eventAbi => getPositionedLogArgs(options, { target: sUSDat, eventAbi, fromBlock })));
    const tag = (name: string, logs: PositionedLogArgs[]) => logs.map(log => ({ name, log }));
    const events = [...tag("Deposit", deposits), ...tag("WithdrawalProcessed", withdrawals), ...tag("DepositFeeUpdated", depositFeeLogs),
        ...tag("RedemptionFeesUpdated", redemptionFeeLogs), ...tag("MarketModeChanged", modeLogs), ...tag("RegularModeAuthorized", regularLogs)]
        .sort((a, b) => a.log.blockNumber - b.log.blockNumber || a.log.logIndex - b.log.logIndex);

    // An authorization that outlives the window covers all of it; only one ending inside the window needs the event's time.
    const isRegular = async (log: PositionedLogArgs) => validUntil > options.toTimestamp
        || (validUntil > options.fromTimestamp && await util.getTimestamp(log.blockNumber, options.chain) < validUntil);
    let total = 0n;
    for (const { name, log } of events) {
        if (name === "DepositFeeUpdated") depositFeeBps = BigInt(log.newFee);
        else if (name === "RedemptionFeesUpdated") [baseRedemptionFeeBps, elevatedRedemptionFeeBps] = [BigInt(log.baseBps), BigInt(log.elevatedBps)];
        else if (name === "MarketModeChanged") validUntil = 0;
        else if (name === "RegularModeAuthorized") validUntil = Number(log.validUntil);
        // V2 logs gross deposit assets and rounds the fee up on each deposit.
        else if (name === "Deposit") total += (await isRegular(log)) ? 0n : (BigInt(log.assets) * depositFeeBps + 9999n) / 10000n;
        else {
            // No event carries the withdrawal fee: the queue logs the net payout, the gross minus the fee at the mode's rate.
            const feeBps = (await isRegular(log)) ? baseRedemptionFeeBps : elevatedRedemptionFeeBps;
            total += BigInt(log.usdatAmount) * feeBps / (10000n - feeBps);
        }
    }
    return total;
}

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    // the withdrawal queue came with the V2 upgrade
    const postUpgrade = (await options.getToBlock()) >= SUSDAT_V2_UPGRADE_BLOCK;
    const [depositLogs, withdrawalLogs, strcRewardLogs, usdatYieldLogs] = await Promise.all([
        getPositionedLogArgs(options, { target: sUSDat, eventAbi: Event.Deposit }),
        postUpgrade ? getPositionedLogArgs(options, { target: SUSDAT_WITHDRAWAL_QUEUE, eventAbi: Event.WithdrawalProcessed }) : [],
        options.getLogs({ targets: [sUSDat, STRC_MIRROR_MODULE], eventAbi: Event.RewardsReceived }),
        options.getLogs({ target: USDAT, eventAbi: Event.YieldClaimed }),
    ]);

    const v1Deposits = depositLogs.filter(log => log.blockNumber < SUSDAT_V2_UPGRADE_BLOCK);
    const v2Deposits = depositLogs.filter(log => log.blockNumber >= SUSDAT_V2_UPGRADE_BLOCK);

    if (v1Deposits.length) {
        // The window that spans the upgrade reads the V1 rate at its start.
        const api = postUpgrade ? options.fromApi : options.api;
        const feeBps = Number(await api.call({ target: sUSDat, abi: ABI.depositFeeBps }));
        if (feeBps) {
            v1Deposits.forEach(log => {
                // V1 logs net assets, so gross up the deposit to recover the fee.
                const fee = Number(log.assets) * feeBps / (BPS - feeBps);
                dailyFees.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
                dailyRevenue.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
            });
        }
    }

    if (v2Deposits.length || withdrawalLogs.length) {
        const fee = await getV2VaultFees(options, v2Deposits, withdrawalLogs);
        dailyFees.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
        dailySupplySideRevenue.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
    }

    const postMigration = options.toTimestamp >= STRCON_MIGRATION;

    const strcBalanceBackingSUSDat = postMigration
        ? await options.api.call({ target: STRC_MIRROR_MODULE, abi: 'uint256:balance' })
        : await options.api.call({ target: sUSDat, abi: 'uint256:strcBalance' });

    const strcBalance = strcBalanceBackingSUSDat / (10 ** BALANCE_DECIMALS)

    // the STRC oracle reverts on a stale weekend price; read it only when there is STRC to value
    if (strcBalance > 0 || strcRewardLogs.length) {
        const strcDataBefore = await options.fromApi.call({ target: STRC_ORACLE, abi: ABI.getPrice });
        const strcDataAfter = await options.toApi.call({ target: STRC_ORACLE, abi: ABI.getPrice });
        const strcPriceBefore = Number(strcDataBefore.price) / (10 ** Number(strcDataBefore.priceDecimals));
        const strcPriceAfter = Number(strcDataAfter.price) / (10 ** Number(strcDataAfter.priceDecimals));

        const strcValueDelta = (strcPriceAfter - strcPriceBefore) * strcBalance;
        dailyFees.addUSDValue(strcValueDelta, METRICS.STRC_PRICE_FLUCTUATIONS);
        dailySupplySideRevenue.addUSDValue(strcValueDelta, METRICS.STRC_PRICE_FLUCTUATIONS);

        strcRewardLogs.forEach((log: any) => {
            // `amount` is the raw STRC reward (6 dec) passed to transferInRewards(strcAmount); it vests in full to sUSDat holders.
            const strcYield = (Number(log.amount) / 10 ** BALANCE_DECIMALS) * (strcPriceAfter);
            dailyFees.addUSDValue(strcYield, 'Asset yields - STRC');
            dailySupplySideRevenue.addUSDValue(strcYield, METRICS.STRC_YIELD_TO_STAKERS);
        })
    }

    if (postMigration) {
        const strconBalance = await options.api.call({ target: STRCON_MODULE, abi: 'uint256:balance' })
        if (Number(strconBalance) > 0) {
            const strconOracle = await options.api.call({ target: STRCON_MODULE, abi: 'address:oracle' })
            const getStrconPrice = async (api: any) => {
                const price = await api.call({ target: strconOracle, abi: ABI.strconPrice, permitFailure: true })
                if (price !== null && price !== undefined) return Number(price) / 1e8
                const feed = await api.call({ target: strconOracle, abi: ABI.primaryFeed })
                return Number(await api.call({ target: feed, abi: ABI.latestAnswer })) / 1e8
            }
            const [strconPriceBefore, strconPriceAfter] = await Promise.all([getStrconPrice(options.fromApi), getStrconPrice(options.toApi)])
            const strconValueDelta = (strconPriceAfter - strconPriceBefore) * Number(strconBalance) / (10 ** STRCON_DECIMALS)
            dailyFees.addUSDValue(strconValueDelta, METRICS.STRC_PRICE_FLUCTUATIONS);
            dailySupplySideRevenue.addUSDValue(strconValueDelta, METRICS.STRC_PRICE_FLUCTUATIONS);
        }
    }

    // USDat mints its reserve yield to Saturn's yield recipient; USDat held by sUSDat earns none of it.
    usdatYieldLogs.forEach((log: any) => {
        dailyFees.add(USDAT, log.amount, 'Asset yields - Tbill');
        if (postMigration) dailyRevenue.add(USDAT, log.amount, METRICS.USDAT_YIELD_TO_PROTOCOL);
        else dailySupplySideRevenue.add(USDAT, log.amount, METRICS.USDAT_YIELD_TO_RISK_RESERVE);
    })

    return {
        dailyFees,
        dailyRevenue,
        dailySupplySideRevenue,
        dailyProtocolRevenue: dailyRevenue,
    };
};

const methodology = {
    Fees: "Yield on the reserves backing USDat, STRC dividends paid into sUSDat, the change in value of the STRC and STRCon held by sUSDat, and sUSDat deposit and withdrawal fees.",
    Revenue: "Yield on the reserves backing USDat since the 2026-09-30 V2 upgrade, all kept by Saturn, and sUSDat deposit fees before it.",
    ProtocolRevenue: "Yield on the reserves backing USDat since the 2026-09-30 V2 upgrade, which USDat mints to Saturn's yield recipient, and sUSDat deposit fees before it.",
    SupplySideRevenue: "STRC dividends, the change in value of the STRC and STRCon held by sUSDat, the yield on the reserves backing USDat until the 2026-09-30 V2 upgrade, which funded Saturn's risk reserve, and sUSDat deposit and withdrawal fees kept in the vault since then; excludes the separately funded USDat surplus that vests into sUSDat.",
};

const breakdownMethodology = {
  Fees: {
        [METRICS.STRC_PRICE_FLUCTUATIONS]: "Effect of STRC price fluctuations on sUSDat, on STRC held directly and, from the 2026-10-01 migration, on STRCon (Ondo tokenized STRC) held by the vault's STRCon module",
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Fees paid when users deposit USDat into sUSDat, and since the 2026-09-30 V2 upgrade when the withdrawal queue pays out their sUSDat.",
        'Asset yields - STRC': "STRC dividends paid into sUSDat until the 2026-09-30 V2 upgrade; after it, Ondo reinvests them into the STRCon price.",
        'Asset yields - Tbill': "Yield on USDat reserves (T-bills through the M0 yield model), minted to Saturn's yield recipient.",
    },
    Revenue: {
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Deposit fees kept by Saturn until the 2026-09-30 V2 upgrade.",
        [METRICS.USDAT_YIELD_TO_PROTOCOL]: "USDat reserve yield since the 2026-09-30 V2 upgrade, minted to Saturn's yield recipient.",
    },
    ProtocolRevenue: {
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Deposit fees kept by Saturn until the 2026-09-30 V2 upgrade.",
        [METRICS.USDAT_YIELD_TO_PROTOCOL]: "USDat reserve yield since the 2026-09-30 V2 upgrade, minted to Saturn's yield recipient.",
    },
    SupplySideRevenue: {
        [METRICS.STRC_PRICE_FLUCTUATIONS]: "Effect of STRC price fluctuations on sUSDat",
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "sUSDat deposit and withdrawal fees kept in the vault for its holders since the 2026-09-30 V2 upgrade.",
        [METRICS.STRC_YIELD_TO_STAKERS]: "STRC dividends, which vest in full to sUSDat holders.",
        [METRICS.USDAT_YIELD_TO_RISK_RESERVE]: "USDat reserve yield until the 2026-09-30 V2 upgrade, which funded Saturn's risk reserve.",
    },
};

const adapter: Adapter = {
    version: 2,
    pullHourly: true,
    chains: [CHAIN.ETHEREUM],
    start: "2026-03-10",
    fetch,
    methodology,
    breakdownMethodology,
    allowNegativeValue: true, // Effect of STRC price fluctuations can make loss
    doublecounted: true
};

export default adapter;
