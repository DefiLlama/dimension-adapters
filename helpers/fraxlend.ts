import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { METRIC } from "./metrics";

interface FraxlenExportConfigs {
  protocolRevenueRatioFromRevenue: number;

  // chain => registry address
  registries: {
    [key: string]: string;
  }
}

const FUNCTION_ABI = {
  BORROW_ASSET: "function asset() view returns (address)",
  COLLATERAL_CONTRACT: "function collateralContract() view returns (address)",
  ALL_PAIRS: "function getAllPairAddresses() view returns (address[])"
};

const EVENT_ABI = {
  ADD_INTEREST: "event AddInterest(uint256 interestEarned, uint256 rate, uint256 deltaTime, uint256 feesAmount, uint256 feesShare)",
  ADD_INTEREST2: "event AddInterest(uint256 interestEarned, uint256 rate, uint256 feesAmount, uint256 feesShare)",
  LIQUIDATION: "event Liquidate (address indexed borrower, uint256 collateralForLiquidator, uint256 sharesToLiquidate, uint256 amountLiquidatorToRepay, uint256 feesAmount, uint256 sharesToAdjust, uint256 amountToAdjust)"
};

const LABELS = {
  InterestToProtocol: 'Borrow Interest To Protocol',
  InterestToLenders: 'Borrow Interest To Lenders',
  LiquidationToProtocol: 'Liquidation Fees To Protocol',
};

const getFees = async (options: FetchOptions, configs: FraxlenExportConfigs) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const allPairs = await options.api.call({
    target: configs.registries[options.chain],
    abi: FUNCTION_ABI.ALL_PAIRS,
  });

  await Promise.all(
    allPairs.map(async (pairAddress: string) => {
      const [asset, collateralContract, interestOccuralLogs1, interestOccuralLogs2, liquidationLogs] = await Promise.all([
        options.api.call({
          target: pairAddress,
          abi: FUNCTION_ABI.BORROW_ASSET,
        }),
        options.api.call({
          target: pairAddress,
          abi: FUNCTION_ABI.COLLATERAL_CONTRACT,
        }),
        options.getLogs({
          target: pairAddress,
          eventAbi: EVENT_ABI.ADD_INTEREST,
        }),
        options.getLogs({
          target: pairAddress,
          eventAbi: EVENT_ABI.ADD_INTEREST2,
        }),
        options.getLogs({
          target: pairAddress,
          eventAbi: EVENT_ABI.LIQUIDATION,
        })
      ]);

      const interestOccuralLogs = interestOccuralLogs1.length > 0 ? interestOccuralLogs1 : interestOccuralLogs2;

      interestOccuralLogs.forEach((interest) => {
        // feesAmount is minted to the protocol out of interestEarned
        const interestEarned = BigInt(interest.interestEarned);
        const feesAmount = BigInt(interest.feesAmount);
        dailyFees.add(asset, interestEarned, METRIC.BORROW_INTEREST);
        dailyRevenue.add(asset, feesAmount, LABELS.InterestToProtocol);
        dailySupplySideRevenue.add(asset, interestEarned - feesAmount, LABELS.InterestToLenders);
      });

      liquidationLogs.forEach(liquidation => {
        // fees in collateral asset
        dailyFees.add(collateralContract, liquidation.feesAmount, METRIC.LIQUIDATION_FEES);
        dailyRevenue.add(collateralContract, liquidation.feesAmount, LABELS.LiquidationToProtocol);
      });
    })
  );

  return {
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue
  };
}

export function fraxlendExport(exportConfig: FraxlenExportConfigs) {
  const adapter: SimpleAdapter = {
    pullHourly: true,
    version: 2,
    methodology: {
      Fees: 'Interest paid by borrowers, plus liquidation fees. The protocol fee is taken out of borrow interest.',
      Revenue: 'Protocol fee taken out of borrow interest, plus liquidation fees.',
      ProtocolRevenue: 'Protocol fee taken out of borrow interest, plus liquidation fees.',
      SupplySideRevenue: 'Borrow interest left for lenders after the protocol fee.',
    },
    breakdownMethodology: {
      Fees: {
        [METRIC.BORROW_INTEREST]: 'Interest paid by borrowers, including the protocol fee.',
        [METRIC.LIQUIDATION_FEES]: 'Liquidation fees paid in the collateral asset.',
      },
      Revenue: {
        [LABELS.InterestToProtocol]: 'Protocol fee taken out of borrow interest.',
        [LABELS.LiquidationToProtocol]: 'Liquidation fees collected by the protocol.',
      },
      ProtocolRevenue: {
        [LABELS.InterestToProtocol]: 'Protocol fee taken out of borrow interest.',
        [LABELS.LiquidationToProtocol]: 'Liquidation fees collected by the protocol.',
      },
      SupplySideRevenue: {
        [LABELS.InterestToLenders]: 'Borrow interest left for lenders after the protocol fee.',
      },
    },
    fetch: (async (options: FetchOptions) => {
      const { dailyFees, dailyRevenue, dailySupplySideRevenue } = await getFees(options, exportConfig)

      return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue.clone(exportConfig.protocolRevenueRatioFromRevenue),
        dailySupplySideRevenue,
      }
    }),
    chains: Object.keys(exportConfig.registries),
  }
  return adapter
}
