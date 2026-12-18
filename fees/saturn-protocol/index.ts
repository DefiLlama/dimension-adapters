import { ChainApi, util } from "@defillama/sdk";
import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const USDAT = "0x23238f20b894f29041f48D88eE91131C395Aaa71";
const sUSDat = "0xD166337499E176bbC38a1FBd113Ab144e5bd2Df7";
const STRC_ORACLE = "0x5f7eCD0D045c393da6cb6c933c671AC305A871BF";
const STRC_MIRROR_MODULE = "0xa2Cf4B9410cEbcDCeb3cFf772aC0219F6D1105C9";
const STRCON_MODULE = "0x3C0f0b502aa7C2ed85620f7f52B8eFb8049b1ECf";

const BALANCE_DECIMALS = 6;
const STRCON_DECIMALS = 18;

const BPS = 10000;
const PERFORMANCE_FEE_BPS = 1000;
const STAKERS_REVENUE_BPS = 1000; // Saturn returns 10% of revenue to sUSDat holders
// STRC backing left sUSDat.strcBalance for the STRC mirror module and the STRCon module.
// https://saturncredit.gitbook.io/saturn-docs/solution
const STRCON_MIGRATION = 1790780327; // 2026-09-30 14:58:47 UTC, block 26091045
// sUSDat V2 upgrade (proxy initializer): https://etherscan.io/tx/0xead3a4bde840e188af9dfdd42f5aaa1187dd3b60abb628f461df6d9d5406f50f
const SUSDAT_V2_UPGRADE_BLOCK = 26091045;

const METRICS = {
    STRC_PRICE_FLUCTUATIONS: "Effect of STRC price fluctuations",
    STRC_PERFORMANCE_FEE: "Performance fee on STRC rewards",
    STRC_YIELD_TO_STAKERS: "STRC rewards to stakers",
    USDAT_PERFORMANCE_FEE: "Performance fee on Tbill Yields",
    USDAT_YIELD_TO_STAKERS: "Tbill yields to stakers",
    USDAT_YIELD_TO_PROTOCOL: "Tbill yields to protocol",
    REVENUE_SHARE_TO_STAKERS: "Revenue share passed to sUSDat stakers",
}

// Sources:
// - USDat / sUSDat docs: https://saturncredit.gitbook.io/saturn-docs/solution
// - Fee and reserve docs: https://saturncredit.gitbook.io/saturn-docs/operations-and-governance/protocol-fee-and-risk-reserve
// - Verified contracts: https://etherscan.io/address/0xD166337499E176bbC38a1FBd113Ab144e5bd2Df7#code
// - M0 JMI yield model: https://docs.m0.org/build/models/treasury/jmi/overview/
const Event = {
    Deposit: "event Deposit(address indexed sender,address indexed owner,uint256 assets,uint256 shares)",
    RewardsReceived: "event RewardsReceived(uint256 amount,uint256 newVestingAmount)",
    YieldClaimed: "event YieldClaimed(uint256 amount)",
    DepositFeeUpdated: "event DepositFeeUpdated(uint256 newFee)",
    MarketModeChanged: "event MarketModeChanged(uint8 oldMode, uint8 newMode)",
    RegularModeAuthorized: "event RegularModeAuthorized(uint64 validUntil)",
};
const ABI = {
    depositFeeBps: "uint256:depositFeeBps",
    elevatedDepositFeeBps: "uint256:elevatedDepositFeeBps",
    regularModeValidUntil: "uint64:regularModeValidUntil",
    getPrice: "function getPrice() view returns (uint256 price, uint8 priceDecimals)",
    strconPrice: "function getPrice() view returns (uint256)",
    primaryFeed: "address:primaryFeed",
    latestAnswer: "int256:latestAnswer",
};

function logTimestamp(value: unknown) {
    // Indexers may return UTC dates without a time zone. RPC logs use seconds.
    if (typeof value === "string" && /^\d{4}-\d\d-\d\d[ T]/.test(value)) {
        const date = value.replace(" ", "T");
        value = Math.floor(Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(date) ? date : date + "Z") / 1000);
    }
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

// A waiver expires without an event. Search only when a deposit time is missing.
async function findExpiryBlock(options: FetchOptions, deadline: number, blocks: number[], timestamps: Map<number, number>) {
    let low = 0, high = blocks.length;
    let mid = Math.floor(high / 2);
    // Window bounds are approximate. Check the nearest end first if expiry looks outside.
    if (deadline <= options.fromTimestamp) mid = 0;
    else if (deadline > options.toTimestamp) mid = high - 1;

    while (low < high) {
        const block = blocks[mid];
        let time = timestamps.get(block);
        if (time === undefined) {
            time = await util.getTimestamp(block, options.chain);
            if (!Number.isSafeInteger(time) || time <= 0) throw new Error(`sUSDat: invalid time for block ${block}`);
            timestamps.set(block, time);
        }
        if (time < deadline) low = mid + 1;
        else high = mid;
        mid = Math.floor((low + high) / 2);
    }
    return blocks[low] ?? Infinity;
}

async function getV2DepositFees(options: FetchOptions, deposits: any[]) {
    const fromBlock = Math.max(await options.getFromBlock(), SUSDAT_V2_UPGRADE_BLOCK);
    let feeBps: bigint | undefined;
    let validUntil = 0;

    // At the upgrade the initializer emits DepositFeeUpdated. Earlier state is V1.
    if (fromBlock > SUSDAT_V2_UPGRADE_BLOCK) {
        const [rate, deadline] = await Promise.all([
            options.fromApi.call({ target: sUSDat, abi: ABI.elevatedDepositFeeBps }),
            options.fromApi.call({ target: sUSDat, abi: ABI.regularModeValidUntil }),
        ]);
        feeBps = BigInt(rate);
        validUntil = Number(deadline);
    }

    const timestamps = new Map<number, number>();
    function event(name: string, log: any) {
        const block = Number(log.blockNumber);
        const index = Number(log.logIndex ?? log.index ?? NaN);
        if (!Number.isSafeInteger(block) || block <= 0 || !Number.isSafeInteger(index) || index < 0 || !log.args)
            throw new Error(`sUSDat: invalid ${name} log or missing position`);
        const timestamp = logTimestamp(log.blockTimestamp) ?? logTimestamp(log.timestamp);
        if (timestamp !== undefined) timestamps.set(block, timestamp);
        return { name, block, index, args: log.args };
    }

    const changes = ["DepositFeeUpdated", "MarketModeChanged", "RegularModeAuthorized"] as const;
    const updates = await Promise.all(changes.map(async name => {
        const logs = await options.getLogs({ target: sUSDat, eventAbi: Event[name], fromBlock, entireLog: true, parseLog: true });
        return logs.map(log => event(name, log));
    }));
    const events = deposits.map(log => event("Deposit", log)).concat(...updates);
    events.sort((a, b) => a.block - b.block || a.index - b.index);

    let depositBlocks: number[] | undefined;
    let firstCharged: number | undefined;
    const denominator = BigInt(BPS);
    let total = 0n;
    for (const { name, block, args } of events) {
        if (feeBps === undefined && (name === "Deposit" || block > SUSDAT_V2_UPGRADE_BLOCK))
            throw new Error("sUSDat: missing V2 DepositFeeUpdated at the upgrade");
        if (name === "DepositFeeUpdated") {
            feeBps = BigInt(args.newFee);
            continue;
        }
        if (name === "MarketModeChanged" || name === "RegularModeAuthorized") {
            validUntil = name === "MarketModeChanged" ? 0 : Number(args.validUntil);
            firstCharged = undefined;
            continue;
        }
        if (!feeBps) continue;

        const time = timestamps.get(block);
        if (time !== undefined) {
            if (time < validUntil) continue;
        } else if (validUntil) {
            depositBlocks ??= [...new Set(events.filter(e => e.name === "Deposit").map(e => e.block))];
            firstCharged ??= await findExpiryBlock(options, validUntil, depositBlocks, timestamps);
            if (block < firstCharged) continue;
        }
        // V2 logs gross assets and rounds the fee up on each deposit.
        total += (BigInt(args.assets) * feeBps + denominator - 1n) / denominator;
    }
    return total;
}

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const [depositLogs, strcRewardLogs, usdatYieldLogs] = await Promise.all([
        options.getLogs({ target: sUSDat, eventAbi: Event.Deposit, entireLog: true, parseLog: true }),
        options.getLogs({ targets: [sUSDat, STRC_MIRROR_MODULE], eventAbi: Event.RewardsReceived }),
        options.getLogs({ target: USDAT, eventAbi: Event.YieldClaimed }),
    ]);

    let v1FeeBps: number | undefined;
    const v2Deposits = [];
    for (const log of depositLogs) {
        const block = Number(log.blockNumber);
        if (!Number.isSafeInteger(block) || block <= 0) throw new Error("sUSDat: missing deposit block");
        if (block >= SUSDAT_V2_UPGRADE_BLOCK) {
            v2Deposits.push(log);
            continue;
        }

        // Read the closing V1 rate once, even if the window ends in V2.
        if (v1FeeBps === undefined) {
            const api = (await options.getToBlock()) < SUSDAT_V2_UPGRADE_BLOCK
                ? options.api
                : new ChainApi({ chain: options.chain, block: SUSDAT_V2_UPGRADE_BLOCK - 1 });
            v1FeeBps = Number(await api.call({ target: sUSDat, abi: ABI.depositFeeBps }));
        }
        if (!v1FeeBps) continue;
        // V1 logs net assets, so gross up the deposit to recover the fee.
        const fee = Number(log.args.assets) * v1FeeBps / (BPS - v1FeeBps);
        dailyFees.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
        dailyRevenue.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
    }

    if (v2Deposits.length) {
        const fee = await getV2DepositFees(options, v2Deposits);
        if (fee > 0n) {
            dailyFees.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
            dailySupplySideRevenue.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
        }
    }

    const postMigration = options.toTimestamp >= STRCON_MIGRATION;

    const [strcBalanceBackingSUSDat, usdatBalanceBackingSUSDat, usdatTotalSupply] = await Promise.all([
        postMigration
            ? options.api.call({ target: STRC_MIRROR_MODULE, abi: 'uint256:balance' })
            : options.api.call({ target: sUSDat, abi: 'uint256:strcBalance' }),
        options.api.call({
            target: sUSDat,
            abi: 'uint256:usdatBalance',
        }),
        options.api.call({
            target: USDAT,
            abi: 'uint256:totalSupply',
        }),
    ])

    const [strcDataBefore, strcDataAfter] = await Promise.all([
        options.fromApi.call({
            target: STRC_ORACLE,
            abi: ABI.getPrice,
        }),
        options.toApi.call({
            target: STRC_ORACLE,
            abi: ABI.getPrice,
        }),
    ])

    const strcPriceBefore = Number(strcDataBefore.price) / (10 ** Number(strcDataBefore.priceDecimals));
    const strcPriceAfter = Number(strcDataAfter.price) / (10 ** Number(strcDataAfter.priceDecimals));

    const strcPriceDelta = (strcPriceAfter - strcPriceBefore);
    const strcBalance = strcBalanceBackingSUSDat / (10 ** BALANCE_DECIMALS)

    dailyFees.addUSDValue(strcPriceDelta * strcBalance, METRICS.STRC_PRICE_FLUCTUATIONS);
    dailySupplySideRevenue.addUSDValue(strcPriceDelta * strcBalance, METRICS.STRC_PRICE_FLUCTUATIONS);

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

    strcRewardLogs.forEach((log: any) => {
        // `amount` is the raw STRC reward (6 dec) passed to transferInRewards(strcAmount).
        const strcYield = (Number(log.amount) / 10 ** BALANCE_DECIMALS) * (strcPriceAfter);
        // 10% performance fee on gross yield (Saturn docs); mirror the USDat block below.
        const protocolFee = strcYield * PERFORMANCE_FEE_BPS / BPS;

        dailyFees.addUSDValue(strcYield, 'Asset yields - STRC');
        dailyRevenue.addUSDValue(protocolFee, METRICS.STRC_PERFORMANCE_FEE);
        dailySupplySideRevenue.addUSDValue(strcYield - protocolFee, METRICS.STRC_YIELD_TO_STAKERS);
    })

    const usdatYieldRatioToStakers = usdatTotalSupply ? usdatBalanceBackingSUSDat / usdatTotalSupply : 0;

    usdatYieldLogs.forEach((log: any) => {
        const yieldShareOfStakers = Number(log.amount) * usdatYieldRatioToStakers;
        const performanceFee = yieldShareOfStakers * PERFORMANCE_FEE_BPS / BPS;
        const actualYieldToStakers = yieldShareOfStakers - performanceFee;
        const yieldToProtocol = Number(log.amount) - yieldShareOfStakers;

        dailyFees.add(USDAT, Number(log.amount), 'Asset yields - Tbill');
        dailyRevenue.add(USDAT, performanceFee, METRICS.USDAT_PERFORMANCE_FEE);
        dailyRevenue.add(USDAT, yieldToProtocol, METRICS.USDAT_YIELD_TO_PROTOCOL);
        dailySupplySideRevenue.add(USDAT, actualYieldToStakers, METRICS.USDAT_YIELD_TO_STAKERS);
    })

    // sUSDat is a staking token, so this 10% is supply-side revenue (stakers), not holders revenue.
    dailySupplySideRevenue.addBalances(dailyRevenue.clone(STAKERS_REVENUE_BPS / BPS), METRICS.REVENUE_SHARE_TO_STAKERS);
    const protocolRevenue = dailyRevenue.clone((BPS - STAKERS_REVENUE_BPS) / BPS);

    return {
        dailyFees,
        dailyRevenue: protocolRevenue,
        dailySupplySideRevenue,
        dailyProtocolRevenue: protocolRevenue,
    };
};

const methodology = {
    Fees: "Fees include sUSDat deposit fees if any, asset yields from sUSDat price appreciation and 10% performance fee on the yield generated by sUSDat",
    Revenue: "Saturn earns sUSDat deposit fees, and 10% performance fee on the yield generated by sUSDat.",
    ProtocolRevenue: "Saturn keeps 90% of revenue (sUSDat deposit fees and 10% performance fee on sUSDat yield); the remaining 10% of revenue is returned to sUSDat holders.",
    SupplySideRevenue: "Yield generated by sUSDat price appreciation.",
};

const breakdownMethodology = {
  Fees: {
        [METRICS.STRC_PRICE_FLUCTUATIONS]: "Effect of STRC price fluctuations on sUSDat, on STRC held directly and, from the 2026-10-01 migration, on STRCon (Ondo tokenized STRC) held by the vault's STRCon module",
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Fees paid when users deposit USDat into sUSDat.",
        'Asset yields - STRC': "Yields from STRC dividends",
        'Asset yields - Tbill': "Yields from Tbill through M0 yield model",
    },
    Revenue: {
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Deposit fees kept by Saturn.",
        [METRICS.STRC_PERFORMANCE_FEE]: "Performance fee on STRC rewards",
        [METRICS.USDAT_PERFORMANCE_FEE]: "Performance fee on Tbill Yields",
        [METRICS.USDAT_YIELD_TO_PROTOCOL]: "Yields from Tbill gained through M0 yield model, which dont back sUSDat",
    },
    ProtocolRevenue: {
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "Deposit fees kept by Saturn.",
        [METRICS.STRC_PERFORMANCE_FEE]: "Performance fee on STRC rewards",
        [METRICS.USDAT_PERFORMANCE_FEE]: "Performance fee on Tbill Yields",
        [METRICS.USDAT_YIELD_TO_PROTOCOL]: "Yields from Tbill gained through USDAT which dont back sUSDat",
    },
    SupplySideRevenue: {
        [METRICS.STRC_PRICE_FLUCTUATIONS]: "Effect of STRC price fluctuations on sUSDat",
        [METRIC.DEPOSIT_WITHDRAW_FEES]: "V2 sUSDat deposit fees retained in the vault for stakers.",
        [METRICS.STRC_YIELD_TO_STAKERS]: "Yields from STRC dividends to USDAT stakers",
        [METRICS.USDAT_YIELD_TO_STAKERS]: "Yields from Tbill through M0 yield model to USDAT stakers",
        [METRICS.REVENUE_SHARE_TO_STAKERS]: "10% of Saturn revenue passed through to sUSDat stakers",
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
