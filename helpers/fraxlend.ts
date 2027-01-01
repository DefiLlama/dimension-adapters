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

  const allPairs: string[] = await options.api.call({
    target: configs.registries[options.chain],
    abi: FUNCTION_ABI.ALL_PAIRS,
  });
  const pairSet = new Set(allPairs.map((p) => p.toLowerCase()));
  if (!pairSet.size) return { dailyFees, dailyRevenue, dailySupplySideRevenue };

  const [rawInterest1, rawInterest2, rawLiquidations] = await Promise.all([
    // allowParseFailure: other contracts' same-topic logs with a different layout must not fail the scan
    options.getLogs({ noTarget: true, eventAbi: EVENT_ABI.ADD_INTEREST, onlyArgs: false, allowParseFailure: true }),
    options.getLogs({ noTarget: true, eventAbi: EVENT_ABI.ADD_INTEREST2, onlyArgs: false, allowParseFailure: true }),
    options.getLogs({ noTarget: true, eventAbi: EVENT_ABI.LIQUIDATION, onlyArgs: false, allowParseFailure: true }),
  ]);

  const interest1ByPair = new Map<string, any[]>();
  const interest2ByPair = new Map<string, any[]>();
  const liqByPair = new Map<string, any[]>();
  const activePairsSet = new Set<string>();

  const collect = (logs: any[], map: Map<string, any[]>) => {
    for (const log of logs) {
      const pair = String(log.address).toLowerCase();
      if (!pairSet.has(pair)) continue;
      activePairsSet.add(pair);
      const list = map.get(pair);
      if (list) list.push(log.args);
      else map.set(pair, [log.args]);
    }
  };
  collect(rawInterest1, interest1ByPair);
  collect(rawInterest2, interest2ByPair);
  collect(rawLiquidations, liqByPair);

  const activePairs = Array.from(activePairsSet);
  if (activePairs.length) {
    const [assets, collaterals] = await Promise.all([
      options.api.multiCall({ abi: FUNCTION_ABI.BORROW_ASSET, calls: activePairs, permitFailure: true }),
      options.api.multiCall({ abi: FUNCTION_ABI.COLLATERAL_CONTRACT, calls: activePairs, permitFailure: true }),
    ]);

    activePairs.forEach((pair, i) => {
      const asset = assets[i];
      const collateralContract = collaterals[i];
      // a failed read skips only this pair
      if (!asset || !collateralContract) return;
      const logs1 = interest1ByPair.get(pair) ?? [];
      const logs2 = interest2ByPair.get(pair) ?? [];
      const interestOccuralLogs = logs1.length > 0 ? logs1 : logs2;

      interestOccuralLogs.forEach((interest) => {
        // feesAmount is minted to the protocol out of interestEarned
        const interestEarned = BigInt(interest.interestEarned);
        const feesAmount = BigInt(interest.feesAmount);
        dailyFees.add(asset, interestEarned, METRIC.BORROW_INTEREST);
        dailyRevenue.add(asset, feesAmount, LABELS.InterestToProtocol);
        dailySupplySideRevenue.add(asset, interestEarned - feesAmount, LABELS.InterestToLenders);
      });

      (liqByPair.get(pair) ?? []).forEach((liquidation) => {
        // fees in collateral asset
        dailyFees.add(collateralContract, liquidation.feesAmount, METRIC.LIQUIDATION_FEES);
        dailyRevenue.add(collateralContract, liquidation.feesAmount, LABELS.LiquidationToProtocol);
      });
    });
  }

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
