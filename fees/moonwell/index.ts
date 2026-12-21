import ADDRESSES from '../../helpers/coreAssets.json'
import { BaseAdapter, FetchOptions, IJSON, SimpleAdapter } from "../../adapters/types";
import * as sdk from "@defillama/sdk";
import { METRIC } from "../../helpers/metrics";

const comptrollerABI = {
    underlying: "address:underlying",
    exchangeRateCurrent: "uint256:exchangeRateCurrent",
    getAllMarkets: "address[]:getAllMarkets",
    liquidationIncentiveMantissa: "uint256:liquidationIncentiveMantissa",
    accrueInterest: "event AccrueInterest(uint256 cashPrior,uint256 interestAccumulated,uint256 borrowIndex,uint256 totalBorrows)",
    reservesAdded: "event ReservesAdded(address benefactor,uint256 addAmount,uint256 newTotalReserves)",
    liquidateBorrow: "event LiquidateBorrow (address liquidator, address borrower, uint256 repayAmount, address mTokenCollateral, uint256 seizeTokens)",
    reserveFactor: "uint256:reserveFactorMantissa",
    borrowBalanceStored: "function borrowBalanceStored(address account) view returns (uint256)",
    repayBorrow: "event RepayBorrow(address payer, address borrower, uint256 repayAmount, uint256 accountBorrows, uint256 totalBorrows)",
};

// Accounts whose debt will never be repaid. Interest keeps accruing on their borrow balance and is
// reported by AccrueInterest like any other interest, but nobody pays it, so it is taken back out.
// Base: the 2026-08-27 MAMO oracle exploiter borrowed ~$9.2M against worthless mMAMO collateral.
const excludedBorrowers: IJSON<{ account: string, start: string }[]> = {
    base: [{ account: "0x719eae70d4a83f35bf82a2740699f5db84be919d", start: "2026-08-28" }],
};

// Liquidations seizing collateral while that market's oracle price was broken. The incentive below values the
// seized collateral at its market price, so collateral the oracle prices near zero turns the borrowers' loss into
// "liquidation fees". Blocks are inclusive.
// Base: tx 0xd26baf29dcba7bf66db4be17b46a49bb4dacca41ace968c98c8a5b09a03ae812 (block 42194663, 2026-02-15 18:04 UTC)
// set cbETH to ~$1.12 instead of ~$2,200 until tx 0xd1c363dec8e159b5db38799fed885ad5a157aa1e237ccc74b312df7fad8043c5
// (block 42538949, 2026-02-23 17:20 UTC).
const excludedLiquidations: IJSON<{ collateral: string, fromBlock: number, toBlock: number }[]> = {
    base: [{ collateral: "0x3bf93770f2d4a794c3d9ebefbaebae2a8f09a5e5", fromBlock: 42194663, toBlock: 42538948 }],
};

const baseUnitroller = "0xfBb21d0380beE3312B33c4353c8936a0F13EF26C";
const moonbeamUnitroller = "0x8E00D5e02E65A19337Cdba98bbA9F84d4186a180";
const moonriverUnitroller = "0x0b7a0EAA884849c6Af7a129e899536dDDcA4905E";
const optimismUnitroller = "0xCa889f40aae37FFf165BccF69aeF1E82b5C511B9";
const ethereumUnitroller = "0xdec80bB934397575594E91970b37baf65f5b21bE";

async function getFees(market: string, { createBalances, api, getLogs, fromApi, toApi, chain, startTimestamp }: FetchOptions, {
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    abis = {},
}: {
    dailyFees?: sdk.Balances,
    dailyRevenue?: sdk.Balances,
    dailySupplySideRevenue?: sdk.Balances,
    abis?: any
}) {
    if (!dailyFees) dailyFees = createBalances()
    if (!dailyRevenue) dailyRevenue = createBalances()
    if (!dailySupplySideRevenue) dailySupplySideRevenue = createBalances()
    let markets
    try {
        markets = await api.call({ target: market, abi: comptrollerABI.getAllMarkets, })
    } catch (error) {
        return { dailyFees, dailyRevenue }
    }
    const liquidationIncentiveMantissa = await api.call({ target: market, abi: comptrollerABI.liquidationIncentiveMantissa, })
    const underlyings = await api.multiCall({ calls: markets, abi: comptrollerABI.underlying, permitFailure: true, });
    const exchangeRatesCurrent = await api.multiCall({ calls: markets, abi: comptrollerABI.exchangeRateCurrent, permitFailure: true, });
    underlyings.forEach((underlying, index) => {
        if (!underlying) underlyings[index] = ADDRESSES.null
    })
    const reserveFactors = await api.multiCall({ calls: markets, abi: abis.reserveFactor ?? comptrollerABI.reserveFactor, });
    const logs: any[] = (await getLogs({
        targets: markets,
        flatten: false,
        eventAbi: comptrollerABI.accrueInterest,
    })).map((log: any, index: number) => {
        return log.map((i: any) => ({
            ...i,
            interestAccumulated: Number(i.interestAccumulated),
            marketIndex: index,
        }));
    }).flat()

    const reservesAddedLogs: any[] = (await getLogs({
        targets: markets,
        flatten: false,
        eventAbi: comptrollerABI.reservesAdded,
    })).map((log: any, index: number) => {
        return log.map((i: any) => ({
            ...i,
            addAmount: Number(i.addAmount),
            marketIndex: index,
        }));
    }).flat()

    const excluded = excludedLiquidations[chain] ?? []
    const liquidateBorrowLogs: any[] = (await getLogs({
        targets: markets,
        flatten: false,
        eventAbi: comptrollerABI.liquidateBorrow,
        entireLog: true,
    })).map((log: any) => {
        return log.filter((l: any) => !excluded.some(e => l.args.mTokenCollateral.toLowerCase() === e.collateral
            && Number(l.blockNumber) >= e.fromBlock && Number(l.blockNumber) <= e.toBlock))
            .map((l: any) => ({
                ...l.args,
                seizeTokens: Number(l.args.seizeTokens),
                marketIndex: markets.indexOf(l.args.mTokenCollateral),
            }));
    }).flat()

    logs.forEach((log: any) => {
        const marketIndex = log.marketIndex;
        const underlying = underlyings[marketIndex]
        const reserveShare = log.interestAccumulated * Number(reserveFactors[marketIndex]) / 1e18;
        const lenderShare = log.interestAccumulated - reserveShare;
        dailyFees!.add(underlying, log.interestAccumulated, METRIC.BORROW_INTEREST);
        dailyRevenue!.add(underlying, reserveShare, METRIC.BORROW_INTEREST);
        dailySupplySideRevenue!.add(underlying, lenderShare, METRIC.BORROW_INTEREST);
    })

    // interest accrued on excluded borrowers = growth of their stored borrow balance over the window,
    // plus anything repaid on their behalf during it
    for (const { account, start } of excludedBorrowers[chain] ?? []) {
        if (startTimestamp < Date.parse(`${start}T00:00:00Z`) / 1000) continue
        const calls = markets.map((m: string) => ({ target: m, params: [account] }))
        const [debtFrom, debtTo] = await Promise.all([
            fromApi.multiCall({ calls, abi: comptrollerABI.borrowBalanceStored, permitFailure: true }),
            toApi.multiCall({ calls, abi: comptrollerABI.borrowBalanceStored, permitFailure: true }),
        ])
        const debtMarkets = markets.filter((_: string, i: number) => Number(debtFrom[i] ?? 0) > 0)
        const repaid: Record<string, number> = {}
        if (debtMarkets.length) {
            const repayLogs: any[] = await getLogs({ targets: debtMarkets, eventAbi: comptrollerABI.repayBorrow, flatten: false })
            repayLogs.forEach((logs: any[], i: number) => {
                for (const l of logs) if (l.borrower.toLowerCase() === account) repaid[debtMarkets[i].toLowerCase()] = (repaid[debtMarkets[i].toLowerCase()] ?? 0) + Number(l.repayAmount)
            })
        }
        markets.forEach((m: string, i: number) => {
            if (debtFrom[i] == null || debtTo[i] == null) return
            const interest = Number(debtTo[i]) - Number(debtFrom[i]) + (repaid[m.toLowerCase()] ?? 0)
            if (interest <= 0) return
            const reserveShare = interest * Number(reserveFactors[i]) / 1e18
            dailyFees!.add(underlyings[i], -interest, METRIC.BORROW_INTEREST)
            dailyRevenue!.add(underlyings[i], -reserveShare, METRIC.BORROW_INTEREST)
            dailySupplySideRevenue!.add(underlyings[i], -(interest - reserveShare), METRIC.BORROW_INTEREST)
        })
    }

    liquidateBorrowLogs.forEach((log: any) => {
        const marketIndex = log.marketIndex;
        const underlying = underlyings[marketIndex]
        const liquidationIncentive = (log.seizeTokens * ((liquidationIncentiveMantissa / 1e18) - 1) * (exchangeRatesCurrent[marketIndex] / 1e18))
        dailyFees!.add(underlying, liquidationIncentive, METRIC.LIQUIDATION_FEES);
        dailyRevenue.add(underlying, liquidationIncentive * 0.3, METRIC.LIQUIDATION_FEES);
        dailySupplySideRevenue.add(underlying, liquidationIncentive * 0.7, METRIC.LIQUIDATION_FEES);
    })

    return { dailyFees, dailyRevenue, dailySupplySideRevenue }
}

const methodology = {
    Fees: "Total interest paid by borrowers",
    Revenue: "Protocol's share of interest treasury",
    ProtocolRevenue: "Protocol's share of interest into treasury",
    HoldersRevenue: "No revenue for WELL holders.",
    SupplySideRevenue: "Interest paid to lenders in liquidity pools and liquidation incentives"
}

function moonwellExport(config: IJSON<string>) {
    const exportObject: BaseAdapter = {}
    Object.entries(config).map(([chain, market]) => {
        exportObject[chain] = {
            fetch: (async (options: FetchOptions) => {
                const { dailyFees, dailyRevenue, dailySupplySideRevenue } = await getFees(market, options, {})
                return { dailyFees, dailyRevenue, dailyHoldersRevenue: 0, dailySupplySideRevenue }
            }),
        }
    })
    // dailySupplySideRevenue could be negative if protocol revenue exceeds total fees, though unlikely in normal conditions(like bad liquidations)
    return {
        adapter: exportObject,
        version: 2,
        pullHourly: true,
        allowNegativeValue: true,
        methodology,
        breakdownMethodology: {
            Fees: {
                [METRIC.BORROW_INTEREST]: "Interest accrued daily by borrowers across all lending markets",
                [METRIC.LIQUIDATION_FEES]: "The Liquidation Incentive is equivalent to 10% of the outstanding borrow amount",
            },
            Revenue: {
                [METRIC.BORROW_INTEREST]: "Portion of borrow interest directed to protocol reserves, determined by each market's reserve factor",
                [METRIC.LIQUIDATION_FEES]: "3% of the liquidation incentive goes to the protocol reserves of the liquidated collateral",
            },
            SupplySideRevenue: {
                [METRIC.BORROW_INTEREST]: "Share of borrow interest distributed to lenders who supply assets to the lending pools",
                [METRIC.LIQUIDATION_FEES]: "7% of the Liquidation Incentive is awarded to the liquidator as a bonus",
            },
        },
    } as SimpleAdapter
}

export default moonwellExport({ base: baseUnitroller, moonbeam: moonbeamUnitroller, moonriver: moonriverUnitroller, optimism: optimismUnitroller, ethereum: ethereumUnitroller });
