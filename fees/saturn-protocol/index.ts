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
};
const ABI = {
    depositFeeBps: "uint256:depositFeeBps",
    getPrice: "function getPrice() view returns (uint256 price, uint8 priceDecimals)",
    strconPrice: "function getPrice() view returns (uint256)",
    primaryFeed: "address:primaryFeed",
    latestAnswer: "int256:latestAnswer",
};

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const [depositLogs, strcRewardLogs, usdatYieldLogs] = await Promise.all([
        options.getLogs({ target: sUSDat, eventAbi: Event.Deposit }),
        options.getLogs({ targets: [sUSDat, STRC_MIRROR_MODULE], eventAbi: Event.RewardsReceived }),
        options.getLogs({ target: USDAT, eventAbi: Event.YieldClaimed }),
    ]);

    if (depositLogs.length) {
        const feeBps = await options.api.call({ target: sUSDat, abi: ABI.depositFeeBps });
        if (feeBps) {
            depositLogs.forEach((log: any) => {
                // Deposit.assets is net of fees, so gross up the net amount to recover the deposit fee.
                const denominator = BPS - feeBps;
                const fee = Number(log.assets) * feeBps / denominator;
                dailyFees.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
                dailyRevenue.add(USDAT, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
            });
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
            // `amount` is the raw STRC reward (6 dec) passed to transferInRewards(strcAmount).
            const strcYield = (Number(log.amount) / 10 ** BALANCE_DECIMALS) * (strcPriceAfter);
            // 10% performance fee on gross yield (Saturn docs); mirror the USDat block below.
            const protocolFee = strcYield * PERFORMANCE_FEE_BPS / BPS;

            dailyFees.addUSDValue(strcYield, 'Asset yields - STRC');
            dailyRevenue.addUSDValue(protocolFee, METRICS.STRC_PERFORMANCE_FEE);
            dailySupplySideRevenue.addUSDValue(strcYield - protocolFee, METRICS.STRC_YIELD_TO_STAKERS);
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
