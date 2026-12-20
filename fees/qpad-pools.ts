import { SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { fetchPoolFees, LABELS } from "./qpad";

// Ekubo Core pool swap fees, already counted by Ekubo
const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-12-07",
  fetch: fetchPoolFees,
  doublecounted: true,
  methodology: {
    Fees: "Swap fees paid in the Ekubo pools QPad opens for the tokens launched on it. The creator of a token picks the pool fee at launch: 1, 2, 3, 5 or 10% of each trade. These fees are also reported by Ekubo.",
    UserFees: "Swap fees paid by traders of tokens launched on QPad.",
    Revenue: "QPad's part of the swap fees: 0.3% of each trade (0.56% on the first launchpad version), plus the creator share of the QPAD pool, which the team sends to QPAD holders. Launched tokens that reach the buyback vault as fees are not counted, because nothing can move them out of it.",
    ProtocolRevenue: "QPad's part of the swap fees that reaches the team: all of it before the buyback vault, and after it the half of the STRK that the vault forwards.",
    HoldersRevenue: "The half of the STRK received by the buyback vault that it spends on QPAD once a day, the QPAD paid as the fee on QPAD's own sells (both stay in the vault for good), and the creator share of the QPAD pool, which is distributed to QPAD holders.",
    SupplySideRevenue: "The part of the swap fees paid to the creator of the token, to other wallets the creator chose and to the token's holders (except the QPAD pool), Ekubo's fifth of the pool fee, and launched tokens locked in the buyback vault.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Ekubo pool swap fees, computed from the input of each swap and the pool's fee. A fee paid in the launched token is valued in STRK at the rate of that swap.",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders in the pools of tokens launched on QPad.",
    },
    Revenue: {
      [LABELS.protocolShare]: "0.3% of each trade (0.56% on the first launchpad version), taken from what the launchpad's liquidity position collects.",
      [LABELS.qpadHolders]: "What the QPAD pool's position collects after QPad's part, all of which the team set to go to QPAD holders.",
    },
    ProtocolRevenue: {
      [LABELS.protocolShare]: "QPad's part of the swap fees paid to the treasury wallet, and the half of the STRK received by the buyback vault that it forwards to the team.",
    },
    HoldersRevenue: {
      [LABELS.buyback]: "Half of the STRK received by the buyback vault, which it spends on QPAD, and the QPAD paid as the fee on QPAD's own sells. The vault cannot move them out.",
      [LABELS.qpadHolders]: "What the QPAD pool's position collects after QPad's part, distributed to QPAD holders.",
    },
    SupplySideRevenue: {
      [LABELS.creators]: "What the position collects after QPad's part, for every pool except QPAD's. The creator sets at launch how it is shared between the creator, other wallets and the token's holders.",
      [LABELS.ekubo]: "A fifth of the pool fee, kept by Ekubo.",
      [LABELS.locked]: "QPad's part of fees paid in a launched token other than QPAD after the buyback vault became the treasury. The tokens stay in the vault for good.",
    },
  },
};

export default adapter;
