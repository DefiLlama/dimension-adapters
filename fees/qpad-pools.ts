import { SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { fetchPoolFees, POOL_LABELS } from "./qpad";

// These are Ekubo Core pool swap fees, already included in Ekubo's own fee listing. They are kept
// apart from QPad's launch fees so chain and category totals do not count them twice.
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
    Revenue: "QPad's part of the swap fees: 0.3% of each trade (0.56% on the first launchpad version).",
    ProtocolRevenue: "QPad's part of the swap fees that is not spent on QPAD: all of it before the buyback vault, and after it the half of the STRK that the vault forwards to the team, plus launched tokens other than QPAD that QPad receives as its part of a sell fee. Those tokens stay in the vault for good and are unrealized; they are valued in STRK at the rate of the swap.",
    HoldersRevenue: "The half of the STRK received by the buyback vault that it spends on QPAD once a day, and the QPAD paid as the fee on QPAD's own sells. Both stay in the vault for good.",
    SupplySideRevenue: "The part of the swap fees paid to the creator of the token, to other wallets the creator chose and to the token's holders, and Ekubo's fifth of the pool fee.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "Ekubo pool swap fees, computed from the input of each swap and the pool's fee. A fee paid in the launched token is valued in STRK at the rate of that swap.",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "Swap fees paid by traders in the pools of tokens launched on QPad.",
    },
    Revenue: {
      [POOL_LABELS.protocolShare]: "0.3% of each trade (0.56% on the first launchpad version), taken from what the launchpad's liquidity position collects.",
      [POOL_LABELS.locked]: "QPad's part of fees paid in a launched token other than QPAD after the buyback vault became the treasury. The tokens stay in the vault for good, so this part is unrealized.",
    },
    ProtocolRevenue: {
      [POOL_LABELS.protocolShare]: "QPad's part of the swap fees paid to the treasury wallet, and the half of the STRK received by the buyback vault that it forwards to the team.",
      [POOL_LABELS.locked]: "QPad's part of fees paid in a launched token other than QPAD after the buyback vault became the treasury. The tokens stay in the vault for good, so this part is unrealized.",
    },
    HoldersRevenue: {
      [POOL_LABELS.buyback]: "Half of the STRK received by the buyback vault, which it spends on QPAD, and the QPAD paid as the fee on QPAD's own sells. The vault cannot move them out.",
    },
    SupplySideRevenue: {
      [POOL_LABELS.creators]: "What the position collects after QPad's part. The creator sets at launch how it is shared between the creator, other wallets and the token's holders.",
      [POOL_LABELS.ekubo]: "A fifth of the pool fee, kept by Ekubo.",
    },
  },
};

export default adapter;
