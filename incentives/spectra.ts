import { CHAIN } from "../helpers/chains";
import { merklIncentivesExport } from "../helpers/incentives/merkl";

const SPECTRA_ETH = "ethereum:0x6a89228055c7c28430692e342f149f37462b478b";
const LABEL_MERKL = "Merkl Campaigns";

export default merklIncentivesExport({
  methodology: "Tracks SPECTRA gauge emissions distributed through Merkl campaigns across Ethereum, Base, Arbitrum, and Optimism.",
  breakdownMethodology: {
    [LABEL_MERKL]: "SPECTRA distributed via Merkl campaigns, attributed pro-rata over each campaign's active duration.",
  },
  chains: {
    [CHAIN.ETHEREUM]: {
      campaigns: [
        {
          chainId: 1,
          token: "0x6a89228055c7c28430692e342f149f37462b478b", // SPECTRA
          tokenSymbol: "SPECTRA",
          priceToken: SPECTRA_ETH,
          label: LABEL_MERKL,
        },
      ],
    },
    [CHAIN.BASE]: {
      campaigns: [
        {
          chainId: 8453,
          token: "0x64fcc3a02eeeba05ef701b7eed066c6ebd5d4e51", // SPECTRA
          tokenSymbol: "SPECTRA",
          priceToken: SPECTRA_ETH,
          label: LABEL_MERKL,
        },
      ],
    },
    [CHAIN.ARBITRUM]: {
      campaigns: [
        {
          chainId: 42161,
          token: "0x64fcc3a02eeeba05ef701b7eed066c6ebd5d4e51", // SPECTRA
          tokenSymbol: "SPECTRA",
          priceToken: SPECTRA_ETH,
          label: LABEL_MERKL,
        },
      ],
    },
    [CHAIN.OPTIMISM]: {
      campaigns: [
        {
          chainId: 10,
          token: "0x248f43b622ce2f35a14db3fc528284730b619cd5", // SPECTRA
          tokenSymbol: "SPECTRA",
          priceToken: SPECTRA_ETH,
          label: LABEL_MERKL,
        },
      ],
    },
  },
});
