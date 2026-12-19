import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

// INOLAH's LI.FI integrator ids; LI.FI's FeeForwarder pays their fee share to
// 0x53a7fcdbB5D9a8d6A9f2b83D6e70cd1eFdAf76C6 (InoSwap.org) and 0x5c351ec169f98beED8fb2913Cf4Cca110d332383 (inolah)
const INTEGRATORS = ["inolah", "InoSwap.org"];
const INTEGRATOR_FEES = "LI.FI Integrator Fees";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, INTEGRATORS, options.chain);

  for (const { sending, receiving, substatus, feeCosts } of transfers) {
    // same-chain swaps only; a refunded bridge reports its source chain as receiving chain
    if (receiving.chainId !== sending.chainId || substatus === "REFUNDED") continue;
    dailyVolume.addUSDValue(Number(sending.amountUSD));
    for (const { feeSplit, token } of feeCosts ?? [])
      if (feeSplit) dailyFees.add(token.address, feeSplit.integratorFee, INTEGRATOR_FEES);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const feeBreakdown = { [INTEGRATOR_FEES]: "INOLAH's integrator fee on same-chain swaps routed through LI.FI. LI.FI's own share is excluded." };

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.CRONOS]: { start: "2026-12-11" },
    [CHAIN.ETHEREUM]: { start: "2026-12-18" }, // first swap routed on Ethereum, 18:16 UTC
  },
  doublecounted: true, // swaps are executed by LI.FI, which is listed itself
  methodology: {
    Volume: "USD value of same-chain swaps made in INOLAH and routed through LI.FI.",
    Fees: "INOLAH's integrator fee on same-chain swaps routed through LI.FI. LI.FI's own share is excluded.",
    UserFees: "Users pay INOLAH's integrator fee on same-chain swaps routed through LI.FI.",
    Revenue: "INOLAH keeps its whole integrator fee.",
    ProtocolRevenue: "INOLAH keeps its whole integrator fee.",
  },
  breakdownMethodology: { Fees: feeBreakdown, UserFees: feeBreakdown, Revenue: feeBreakdown, ProtocolRevenue: feeBreakdown },
};

export default adapter;
