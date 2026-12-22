import { SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { ALGEBRA_INTEGRAL_LABELS, getAlgebraIntegralFetch } from "../../helpers/algebraIntegral";

const fetch = getAlgebraIntegralFetch({
  factory: "0x215fDE4B415B9Ce21DEE6CAcEfc27Aa92441C4AA",
  fromBlock: 65913036,
  swapFees: "inSwap",
});

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.POLYGON],
  start: "2025-01-15",
  methodology: {
    Volume: "Value swapped across the W-DEX (Algebra Integral) pools created by its factory on Polygon, counting one side of each trade.",
    Fees: "Swap fees paid by traders, at the fee each swap was charged: the override fee the pool plugin logs with the swap, or the pool fee when no override is set.",
    UserFees: "Swap fees paid by traders.",
    Revenue: "The community fee share of swap fees, read per pool on-chain (15% on every pool today), minus Algebra's cut taken by the community vault.",
    ProtocolRevenue: "The community fee share of swap fees after Algebra's cut, paid to the fee receiver set in the W-DEX community vault.",
    SupplySideRevenue: "Swap fees kept by liquidity providers, plus Algebra's licensing cut of the community fee (10% of it today).",
    HoldersRevenue: "No swap fees go to token holders.",
  },
  breakdownMethodology: {
    Fees: {
      [ALGEBRA_INTEGRAL_LABELS.SWAP_FEES]: "Every swap fee charged, at the rate the trade actually paid.",
    },
    SupplySideRevenue: {
      [ALGEBRA_INTEGRAL_LABELS.LP_FEES]: "The part of swap fees that stays in the pool for liquidity providers.",
      [ALGEBRA_INTEGRAL_LABELS.ALGEBRA_FEES]: "Algebra's licensing cut, taken by the community vault from the fees pools send it.",
    },
    Revenue: {
      [ALGEBRA_INTEGRAL_LABELS.PROTOCOL_FEES]: "Community fees forwarded to the W-DEX fee receiver.",
    },
    ProtocolRevenue: {
      [ALGEBRA_INTEGRAL_LABELS.PROTOCOL_FEES]: "Community fees forwarded to the W-DEX fee receiver.",
    },
  },
};

export default adapter;
