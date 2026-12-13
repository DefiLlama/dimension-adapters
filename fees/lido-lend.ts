import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getPositionedLogArgs } from "../helpers/logs";

// Lido Lend core, a Morpho Blue fork: https://docs.lido.fi/lend/deployed-contracts/
// Accrual and liquidation math are unchanged from Morpho Blue (verified source of the implementation
// 0xa40Bd2281F54A2D3845F9535b74D2abD946E1911). The market fee is minted as supply shares to
// feeRecipient(), the Lido DAO Agent 0x3e40D73EB977Dc6a537aF587D48316feE66E9C8c.
// Settle (a lender exiting against a borrower at the oracle price) and flash loans carry no fee, and
// the LidoLendERC4626 vaults charge none either.
const LIDO_LEND = "0x026a770badc7126c7252Ef8d407E5b9C56147491";

const WAD = 10n ** 18n;
const LIQUIDATION_CURSOR = 3n * 10n ** 17n; // 0.3, ConstantsLib.sol
const MAX_LIQUIDATION_INCENTIVE_FACTOR = 115n * 10n ** 16n; // 1.15, ConstantsLib.sol

const abis = {
  AccrueInterest: "event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)",
  SetFee: "event SetFee(bytes32 indexed id, uint256 newFee)",
  Liquidate: "event Liquidate(bytes32 indexed id, address indexed caller, address indexed borrower, uint256 repaidAssets, uint256 repaidShares, uint256 seizedAssets, uint256 badDebtAssets, uint256 badDebtShares)",
  idToMarketParams: "function idToMarketParams(bytes32) view returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
  market: "function market(bytes32) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
};

// LidoLend.liquidate: min(1.15, 1 / (1 - 0.3 * (1 - lltv)))
const getLiquidationIncentiveFactor = (lltv: bigint): bigint => {
  const factor = (WAD * WAD) / (WAD - (LIQUIDATION_CURSOR * (WAD - lltv)) / WAD);
  return factor > MAX_LIQUIDATION_INCENTIVE_FACTOR ? MAX_LIQUIDATION_INCENTIVE_FACTOR : factor;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const interestLogs = await getPositionedLogArgs(options, { target: LIDO_LEND, eventAbi: abis.AccrueInterest });
  const setFeeLogs = await getPositionedLogArgs(options, { target: LIDO_LEND, eventAbi: abis.SetFee });
  const liquidationLogs = await options.getLogs({ target: LIDO_LEND, eventAbi: abis.Liquidate });

  const ids = [...new Set([...interestLogs, ...liquidationLogs].map((log: any) => String(log.id)))];
  const params = await options.api.multiCall({ target: LIDO_LEND, abi: abis.idToMarketParams, calls: ids });
  const marketById: Record<string, any> = {};
  ids.forEach((id, i) => { marketById[id] = params[i]; });

  // Fee rate per market at the window's opening block (0 for a market not created yet), then
  // updated by SetFee events in log order: setFee accrues pending interest at the old rate first.
  const openingMarkets = await options.fromApi.multiCall({ target: LIDO_LEND, abi: abis.market, calls: ids });
  const feeRate: Record<string, bigint> = {};
  ids.forEach((id, i) => { feeRate[id] = BigInt(openingMarkets[i].fee); });

  const orderedLogs = [...interestLogs, ...setFeeLogs].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  for (const log of orderedLogs) {
    const id = String(log.id);
    if (log.newFee !== undefined) {
      feeRate[id] = BigInt(log.newFee);
      continue;
    }
    const { loanToken } = marketById[id];
    const interest = BigInt(log.interest);
    const marketFee = (interest * feeRate[id]) / WAD;
    dailyFees.add(loanToken, interest, METRIC.BORROW_INTEREST);
    dailyRevenue.add(loanToken, marketFee, "Borrow Interest To Treasury");
    dailySupplySideRevenue.add(loanToken, interest - marketFee, "Borrow Interest To Lenders");
  }

  for (const log of liquidationLogs) {
    const { collateralToken, lltv } = marketById[String(log.id)];
    const seized = BigInt(log.seizedAssets);
    // seized collateral = repaid debt value x incentive factor, the excess is the liquidator's bonus
    const bonus = seized - (seized * WAD) / getLiquidationIncentiveFactor(BigInt(lltv));
    dailyFees.add(collateralToken, bonus, METRIC.LIQUIDATION_FEES);
    dailySupplySideRevenue.add(collateralToken, bonus, "Liquidation Fees To Liquidators");
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Interest paid by borrowers on all Lido Lend markets, plus the liquidation bonus paid by liquidated borrowers.",
  Revenue: "The market fee Lido takes from borrow interest (10% on the WETH / wstETH market, set per market by Lido governance).",
  ProtocolRevenue: "The market fee Lido takes from borrow interest, sent to the Lido DAO treasury.",
  SupplySideRevenue: "Borrow interest paid to lenders after the market fee, plus the liquidation bonus earned by liquidators.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: "All interest paid by borrowers across Lido Lend markets.",
    [METRIC.LIQUIDATION_FEES]: "Bonus collateral paid by liquidated borrowers to liquidators.",
  },
  Revenue: {
    "Borrow Interest To Treasury": "Market fee share of borrow interest, sent to the Lido DAO treasury.",
  },
  ProtocolRevenue: {
    "Borrow Interest To Treasury": "Market fee share of borrow interest, sent to the Lido DAO treasury.",
  },
  SupplySideRevenue: {
    "Borrow Interest To Lenders": "Borrow interest kept by lenders after the market fee.",
    "Liquidation Fees To Liquidators": "Bonus collateral earned by liquidators.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-11-30", // first market (WETH / wstETH) created, tx 0x4d0f9b013caaa8d00930532d492caeab0006c9198956799631f42435e89499b1
  methodology,
  breakdownMethodology,
};

export default adapter;
