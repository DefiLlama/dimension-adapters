import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addLiquidationFees, getFees, LIQUIDATION_FEES_TO_LIQUIDATORS } from "../helpers/compoundV2";
import { METRIC } from "../helpers/metrics";

const comptrollers: Array<string> = [
  '0x8041680Fb73E1Fe5F851e76233DCDfA0f2D2D7c8', // core pool
  '0xDcce91d46Ecb209645A26B5885500127819BeAdd', // isolated pool: USDC.e, JOULE, FLR
  '0x15F69897E6aEBE0463401345543C26d1Fd994abB', // isolated pool: USDT0, FXRP, stXRP
]

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  for (const comptroller of comptrollers) {
    const { dailyFees: interest, dailyRevenue: interestToReserves, markets } = await getFees(comptroller, options, {})
    dailyFees.add(interest)
    dailyRevenue.add(interestToReserves)
    dailySupplySideRevenue.add(interest)
    dailySupplySideRevenue.subtract(interestToReserves, METRIC.BORROW_INTEREST)

    await addLiquidationFees(comptroller, markets, options, { dailyFees, dailyRevenue, dailySupplySideRevenue })
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.FLARE],
  methodology: {
    Fees: "Interest paid by borrowers and the penalties paid by liquidated borrowers.",
    Revenue: "Share of borrow interest and of liquidation penalties that Kinetic keeps in its market reserves.",
    ProtocolRevenue: "Share of borrow interest and of liquidation penalties that Kinetic keeps in its market reserves.",
    SupplySideRevenue: "Interest paid to lenders and the share of liquidation penalties paid to liquidators.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: 'Total interest paid by borrowers.',
      [METRIC.LIQUIDATION_FEES]: 'Collateral that liquidated borrowers lose above the debt repaid for them.',
    },
    Revenue: {
      [METRIC.BORROW_INTEREST]: 'Share of borrow interest added to market reserves.',
      [METRIC.LIQUIDATION_FEES]: 'Part of the seized collateral that the market adds to its reserves.',
    },
    ProtocolRevenue: {
      [METRIC.BORROW_INTEREST]: 'Share of borrow interest added to market reserves.',
      [METRIC.LIQUIDATION_FEES]: 'Part of the seized collateral that the market adds to its reserves.',
    },
    SupplySideRevenue: {
      [METRIC.BORROW_INTEREST]: 'Borrow interest paid to lenders.',
      [LIQUIDATION_FEES_TO_LIQUIDATORS]: 'Liquidation penalty left to liquidators after the part added to market reserves.',
    },
  },
};

export default adapter;
