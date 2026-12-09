import { CHAIN } from "../helpers/chains";
import { merklIncentivesExport } from "../helpers/incentives/merkl";

const LABEL_MERKL = "Merkl Campaigns";

export default merklIncentivesExport({
  methodology: "Tracks MEGA token incentives distributed through Merkl campaigns on MegaETH.",
  breakdownMethodology: {
    [LABEL_MERKL]: "MEGA distributed via Merkl campaigns on MegaETH, attributed pro-rata over each campaign's active duration.",
  },
  chains: {
    [CHAIN.MEGAETH]: {
      start: "2026-04-30",
      campaigns: [
        {
          chainId: 4326,
          token: "0x28b7e77f82b25b95953825f1e3ea0e36c1c29861", // MEGA
          tokenSymbol: "MEGA",
          priceToken: "coingecko:megaeth",
          label: LABEL_MERKL,
        },
      ],
    },
  },
});
