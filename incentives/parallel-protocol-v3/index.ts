import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addMerklCampaignIncentives } from "../../helpers/incentives/merkl";
import { addTokensReceived } from "../../helpers/token";

// Liquidity incentives multisig funded by the DAO Treasury (PGP-29): https://gov.parallel.best/t/480
const INCENTIVES_MULTISIG = "0xd3Be6a96c4039971Bced2e92b72FAabb226a0412";

const LABEL_GAUGE = "Gauge Rewards";
const LABEL_VOTE = "Vote Incentives";
const LABEL_MERKL = "Merkl Campaigns";

type ChainConfig = {
  usdp: string;
  start: string;
  payments?: { recipients: string[]; label: string };
  merklChainId?: number;
};

const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.SONIC]: {
    usdp: "0x08417cdb7F52a5021bB4eb6E0deAf3f295c3f182",
    start: "2025-09-24",
    payments: {
      label: LABEL_GAUGE,
      recipients: ["0xCa5F92861649559FD87b936F5cD0D124c4B306dd"], // Beets scUSD-USDp gauge
    },
  },
  [CHAIN.BASE]: {
    usdp: "0x76A9A0062ec6712b99B4f63bD2b4270185759dd5",
    start: "2025-09-25",
    payments: {
      label: LABEL_VOTE,
      recipients: [
        "0x8c2c5A295450DDFf4CB360cA73FCCC12243D14D9", // Votemarket
        "0x4DE4F3477fD62c5C0b0983fc77ae6F5301C6976E", // Hydrex BribeBatchesSimple
      ],
    },
  },
  [CHAIN.AVAX]: {
    usdp: "0x9eE1963f05553eF838604Dd39403be21ceF26AA4",
    start: "2025-12-17",
    payments: {
      label: LABEL_GAUGE,
      recipients: ["0xB86DEe1c91A4573F80A3C0c67F3F30D8116fd850"], // Balancer ChildChainGaugeInjectorV2 of the USDp-gamiUSDC gauge
    },
    merklChainId: 43114,
  },
  [CHAIN.HYPERLIQUID]: {
    usdp: "0xBE65F0F410A72BeC163dC65d46c83699e957D588",
    start: "2026-02-26",
    merklChainId: 999,
  },
};

const fetch = async (options: FetchOptions) => {
  const { usdp, payments, merklChainId } = chainConfig[options.chain];
  const dailyTokenIncentives = options.createBalances();

  if (payments) {
    const paid = await addTokensReceived({
      options,
      tokens: [usdp],
      targets: payments.recipients,
      fromAddressFilter: INCENTIVES_MULTISIG,
    });
    dailyTokenIncentives.addBalances(paid, payments.label);
  }

  if (merklChainId) {
    await addMerklCampaignIncentives(options, dailyTokenIncentives, {
      chainId: merklChainId,
      token: usdp,
      tokenSymbol: "USDp",
      label: LABEL_MERKL,
    });
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    TokenIncentives:
      "USDp paid from the DAO Treasury's liquidity incentives budget to reward USDp liquidity: gauge rewards, vote incentives and Merkl campaigns. Excludes the fee Merkl charges on each campaign.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_GAUGE]:
        "USDp paid to the Beets scUSD-USDp gauge on Sonic and to the reward injector of the Balancer USDp-gamiUSDC gauge on Avalanche, counted on the day it is paid.",
      [LABEL_VOTE]:
        "USDp paid on Base to the Votemarket and Hydrex vote markets, for votes that direct gauge emissions to USDp pools, counted on the day it is paid.",
      [LABEL_MERKL]:
        "USDp budgets of the Merkl campaigns on Avalanche and HyperEVM, net of Merkl's fee and spread evenly over each campaign's duration. Budget returned unspent is not deducted.",
    },
  },
};

export default adapter;
