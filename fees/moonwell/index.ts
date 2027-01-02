import ADDRESSES from '../../helpers/coreAssets.json'
import { BaseAdapter, FetchOptions, IJSON, SimpleAdapter } from "../../adapters/types";
import * as sdk from "@defillama/sdk";
import { PositionedLogArgs, toPositionedLogArgs } from "../../helpers/logs";
import { METRIC } from "../../helpers/metrics";

const comptrollerABI = {
    underlying: "address:underlying",
    exchangeRateCurrent: "uint256:exchangeRateCurrent",
    getAllMarkets: "address[]:getAllMarkets",
    liquidationIncentiveMantissa: "uint256:liquidationIncentiveMantissa",
    accrueInterest: "event AccrueInterest(uint256 cashPrior,uint256 interestAccumulated,uint256 borrowIndex,uint256 totalBorrows)",
    reservesAdded: "event ReservesAdded(address benefactor,uint256 addAmount,uint256 newTotalReserves)",
    newReserveFactor: "event NewReserveFactor(uint256 oldReserveFactorMantissa,uint256 newReserveFactorMantissa)",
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
    let markets: string[]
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
    const marketLogs = async (eventAbi: string, targets = markets): Promise<PositionedLogArgs[][]> => {
        const logs = await getLogs({ targets, eventAbi, flatten: false, onlyArgs: false })
        return logs.map(group => group.map(toPositionedLogArgs))
    }
    const logs = (await marketLogs(comptrollerABI.accrueInterest)).flatMap((group, marketIndex) =>
        group.map(log => ({ ...log, marketIndex, interestAccumulated: BigInt(log.interestAccumulated) })))
    const changes = await marketLogs(comptrollerABI.newReserveFactor)
    const byPosition = (a: PositionedLogArgs, b: PositionedLogArgs) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex

    const reservesAddedLogs = await getLogs({ targets: markets, eventAbi: comptrollerABI.reservesAdded, onlyArgs: false })
    const reservesAddedByPosition: Record<string, number> = {}
    reservesAddedLogs.map(toPositionedLogArgs).forEach(({ blockNumber, logIndex, addAmount }) => {
        reservesAddedByPosition[`${blockNumber}-${logIndex}`] = Number(addAmount)
    })

    // NewReserveFactor carries the rate used up to that log, including the accrual in the same transaction.
    // https://github.com/moonwell-fi/moonwell-contracts-v2/blob/a1678882e027ce3e78ce0dcfa9f905a6856a512b/src/MToken.sol#L1817-L1879
    const periods = changes.map((updates, i) => {
        const rates = updates.sort(byPosition).map(log => ({ ...log, factor: BigInt(log.oldReserveFactorMantissa) }))
        rates.push({ blockNumber: Infinity, logIndex: 0, factor: BigInt(reserveFactors[i]) })
        for (const [j, log] of updates.entries()) {
            if (BigInt(log.newReserveFactorMantissa) !== rates[j + 1].factor) throw new Error(`Inconsistent reserve factor for ${markets[i]}`)
        }
        return rates
    })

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
                ...toPositionedLogArgs(l),
                seizeTokens: Number(l.args.seizeTokens),
                marketIndex: markets.indexOf(l.args.mTokenCollateral),
            }));
    }).flat()

    logs.forEach(log => {
        const marketIndex = log.marketIndex;
        const underlying = underlyings[marketIndex]
        const { factor } = periods[marketIndex].find(end => byPosition(end, log) > 0)!
        const reserveShare = log.interestAccumulated * factor / 10n ** 18n;
        const lenderShare = log.interestAccumulated - reserveShare;
        dailyFees!.add(underlying, log.interestAccumulated, METRIC.BORROW_INTEREST);
        dailyRevenue!.add(underlying, reserveShare, METRIC.BORROW_INTEREST);
        dailySupplySideRevenue!.add(underlying, lenderShare, METRIC.BORROW_INTEREST);
    })

    // interest accrued on excluded borrowers = growth of their stored borrow balance over the window,
    // plus anything repaid on their behalf during it
    for (const { account, start } of excludedBorrowers[chain] ?? []) {
        if (startTimestamp < Date.parse(`${start}T00:00:00Z`) / 1000) continue
        const listed: string[] = await fromApi.call({ target: market, abi: comptrollerABI.getAllMarkets })
        const debtAt = (reader: FetchOptions["api"], targets: string[]) => reader.multiCall({
            calls: targets.map(target => ({ target, params: [account] })), abi: comptrollerABI.borrowBalanceStored,
        })
        const debtFrom = await debtAt(fromApi, listed)
        const debtMarkets = listed.filter((m, i) => markets.includes(m) && BigInt(debtFrom[i]) > 0n)
        if (!debtMarkets.length) continue
        const debtTo = await debtAt(toApi, debtMarkets)
        const repayments = await marketLogs(comptrollerABI.repayBorrow, debtMarkets)
        debtMarkets.forEach((target, j) => {
            const i = markets.indexOf(target)
            const repaid = repayments[j]
                .filter(log => log.borrower.toLowerCase() === account)
                .reduce((sum, log) => sum + BigInt(log.repayAmount), 0n)
            const interest = BigInt(debtTo[j]) - BigInt(debtFrom[listed.indexOf(target)]) + repaid
            if (interest <= 0n) return
            const reserveShare = interest * periods[i][0].factor / 10n ** 18n
            dailyFees.add(underlyings[i], -interest, METRIC.BORROW_INTEREST)
            dailyRevenue.add(underlyings[i], -reserveShare, METRIC.BORROW_INTEREST)
            dailySupplySideRevenue.add(underlyings[i], reserveShare - interest, METRIC.BORROW_INTEREST)
        })
    }

    liquidateBorrowLogs.forEach((log: any) => {
        const marketIndex = log.marketIndex;
        const underlying = underlyings[marketIndex]
        // seizeTokens = debt repaid x liquidation incentive, so the bonus is only the part above the repaid debt
        // https://github.com/moonwell-fi/moonwell-contracts-v2/blob/a1678882e027ce3e78ce0dcfa9f905a6856a512b/src/Comptroller.sol#L824-L849
        const seizedAmount = log.seizeTokens * exchangeRatesCurrent[marketIndex] / 1e18
        const liquidationBonus = seizedAmount * (1 - 1e18 / liquidationIncentiveMantissa)
        // the collateral market emits ReservesAdded for the protocol's cut right before LiquidateBorrow
        const protocolShare = reservesAddedByPosition[`${log.blockNumber}-${log.logIndex - 1}`]
        if (protocolShare === undefined) throw new Error(`Moonwell: no ReservesAdded log before the liquidation at block ${log.blockNumber}, log ${log.logIndex}`)
        dailyFees!.add(underlying, liquidationBonus, METRIC.LIQUIDATION_FEES);
        dailyRevenue.add(underlying, protocolShare, METRIC.LIQUIDATION_FEES);
        dailySupplySideRevenue.add(underlying, liquidationBonus - protocolShare, METRIC.LIQUIDATION_FEES);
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
                [METRIC.LIQUIDATION_FEES]: "Liquidation bonus: value of the seized collateral above the debt repaid (10% of the repaid debt)",
            },
            Revenue: {
                [METRIC.BORROW_INTEREST]: "Borrow interest allocated to reserves at the market's reserve factor when the interest accrued",
                [METRIC.LIQUIDATION_FEES]: "Protocol's cut of the seized collateral (3%), added to the collateral market's reserves",
            },
            SupplySideRevenue: {
                [METRIC.BORROW_INTEREST]: "Share of borrow interest distributed to lenders who supply assets to the lending pools",
                [METRIC.LIQUIDATION_FEES]: "Rest of the liquidation bonus, kept by the liquidator",
            },
        },
    } as SimpleAdapter
}

export default moonwellExport({ base: baseUnitroller, moonbeam: moonbeamUnitroller, moonriver: moonriverUnitroller, optimism: optimismUnitroller, ethereum: ethereumUnitroller });
