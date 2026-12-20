import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

// INOLAH's LI.FI integrator ids; LI.FI's FeeForwarder pays their fee share to
// 0x53a7fcdbB5D9a8d6A9f2b83D6e70cd1eFdAf76C6 (InoSwap.org) and 0x5c351ec169f98beED8fb2913Cf4Cca110d332383 (inolah)
const INTEGRATORS = ["inolah", "InoSwap.org"];
const SWAP_FEES = "Swap Integrator Fees";
const BRIDGE_FEES = "Bridge Integrator Fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, INTEGRATORS, options.chain);

  for (const { sending, receiving, substatus, feeCosts } of transfers) {
    if (substatus === "REFUNDED") continue;
    const label = receiving.chainId === sending.chainId ? SWAP_FEES : BRIDGE_FEES;
    for (const { feeSplit, token } of feeCosts ?? [])
      if (feeSplit) dailyFees.add(token.address, feeSplit.integratorFee, label);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const feeBreakdown = {
  [SWAP_FEES]: "INOLAH's integrator fee on same-chain swaps routed through LI.FI. LI.FI's own share is excluded.",
  [BRIDGE_FEES]: "INOLAH's integrator fee on cross-chain transfers routed through LI.FI. LI.FI's own share and bridge fees are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.CRONOS]: { start: "2026-12-11" },
    [CHAIN.ETHEREUM]: { start: "2026-12-18" },
  },
  methodology: {
    Fees: "INOLAH's integrator fee on swaps and cross-chain transfers routed through LI.FI. LI.FI's own share and bridge fees are excluded.",
    UserFees: "Users pay INOLAH's integrator fee on swaps and cross-chain transfers routed through LI.FI.",
    Revenue: "INOLAH keeps its whole integrator fee.",
    ProtocolRevenue: "INOLAH keeps its whole integrator fee.",
  },
  breakdownMethodology: { Fees: feeBreakdown, UserFees: feeBreakdown, Revenue: feeBreakdown, ProtocolRevenue: feeBreakdown },
};

export default adapter;
