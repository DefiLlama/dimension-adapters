import { SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { fetchPoolFees } from "./qubyt";

// Every Qubyt token trades in a plain Ekubo pool, so Ekubo's listing already includes these swap fees. Kept apart
// from Qubyt's launch fees so those still count toward chain and category totals.
const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-12-06",
  fetch: fetchPoolFees,
  doublecounted: true,
  methodology: {
    Fees: "Swap fees (1-5%, chosen by the creator at launch) paid in Ekubo pools launched through Qubyt. Also counted by Ekubo.",
    UserFees: "Swap fees paid by traders.",
    Revenue: "Qubyt's share of swap fees after Ekubo's 20% cut.",
    ProtocolRevenue: "Half of Qubyt's share, sent to the treasury.",
    HoldersRevenue: "Half of Qubyt's share, reserved for buying back and burning QBYT.",
    SupplySideRevenue: "The creator side of the fees (creator, launched-token holders and launched-token burns), Ekubo's cut, and fees added to locked liquidity after a token graduates.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.SWAP_FEES]: "Pool fee rate applied to the input of each swap in a Qubyt-launched Ekubo pool." },
    UserFees: { [METRIC.SWAP_FEES]: "Pool fee rate applied to the input of each swap in a Qubyt-launched Ekubo pool." },
    Revenue: {
      "Swap Fees To Treasury": "Half of Qubyt's share of swap fees, sent to the treasury.",
      "Swap Fees To QBYT Buybacks": "Half of Qubyt's share of swap fees, reserved for buying back and burning QBYT.",
    },
    ProtocolRevenue: { "Swap Fees To Treasury": "Half of Qubyt's share of swap fees, sent to the treasury." },
    HoldersRevenue: { "Swap Fees To QBYT Buybacks": "Half of Qubyt's share of swap fees, reserved for buying back and burning QBYT." },
    SupplySideRevenue: {
      "Creator Side Share": "Split at launch between the creator, holders of the launched token and burning the launched token.",
      "Ekubo Fee Share": "Ekubo's 20% cut of collected swap fees.",
      "Fees To Locked Liquidity": "After a token graduates, part of its fees added to liquidity that can never be withdrawn: half of Qubyt's and the creator side's fees on the earlier launchers, grad_lp_bps (read on-chain, 10% by default) of the creator side on the v3 launchers.",
    },
  },
};

export default adapter;
