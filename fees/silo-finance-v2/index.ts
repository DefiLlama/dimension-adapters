import * as sdk from "@defillama/sdk";
import { Chain } from "../../adapters/types";
import { request } from "graphql-request";
import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { parseUnits } from "ethers";

const REVENUE_LABEL = {
  BORROW_INTEREST_TO_PROTOCOL: "Borrow Interest To Protocol",
  BORROW_INTEREST_TO_DEPLOYER: "Borrow Interest To Deployer",
  LIQUIDATION_TO_PROTOCOL: "Liquidation Fees To Protocol",
  LIQUIDATION_TO_DEPLOYER: "Liquidation Fees To Deployer",
  FLASHLOAN_TO_PROTOCOL: "Flashloan Fees To Protocol",
  FLASHLOAN_TO_DEPLOYER: "Flashloan Fees To Deployer",
  BORROW_INTEREST_TO_LENDERS: "Borrow Interest To Lenders",
};

type BadDebtSilo = {
  silo: string;
  timestamp: number;
};

type BadDebtSiloMapping = {
  [s: Chain]: BadDebtSilo[];
};

type SubgraphMapping = {
  [s: Chain]: string;
};

type SubgraphQueryResponse = {
  feeTimeseries_collection: {
    id: string;
    timestamp: string;
    tokenAmount: string;
    tokenAddress: string;
    origin: string;
    market: {
      id: string;
    };
  }[];
  tokens: {
    id: string;
    symbol: string;
    decimals: string;
  }[];
};

const subgraphMapping: SubgraphMapping = {
  [CHAIN.ETHEREUM]: sdk.graph.modifyEndpoint('2z5Mn4WW7K4yR1iH9KdignREkTq9EM1S4GX3yLaztRFg'),
  [CHAIN.ARBITRUM]: sdk.graph.modifyEndpoint('DK5qWsSJSqkeW2GHDQQCB7xHnHwVN3K1LPpP6CYNXMh8'),
  [CHAIN.AVAX]: sdk.graph.modifyEndpoint('6NLL9WmjPYima4NhUpNEWeDu5eBXFuhP9QheRXkoJXR5'),
  [CHAIN.SONIC]: sdk.graph.modifyEndpoint('8wcbzcdNirQvk1ETh25wpVzb5GWs8DvugpbwrYnTCcxj'),
};

// Some silos started to represent bad debt because of a token price drop,
// so we will filter out these silos from the data
const badDebtSiloMapping: BadDebtSiloMapping = {
  [CHAIN.ETHEREUM]: [
    {
      silo: '0x1dE3bA67Da79A81Bc0c3922689c98550e4bd9bc2',
      timestamp: 1762128000, // 2025-11-03
    }
  ],
  [CHAIN.ARBITRUM]: [
    {
      silo: '0xacb7432a4bb15402ce2afe0a7c9d5b738604f6f9',
      timestamp: 1762128000, // 2025-11-03
    }
  ],
  [CHAIN.AVAX]: [
    {
      silo: "0x672b77f0538b53Dc117C9dDfEb7377A678d321a6", // USDC - Avalanche (Stream-impacted)
      timestamp: 1762128000, // 2025-11-03
    },
    {
      silo: "0xE0fc62e685E2b3183b4B88b1fE674cFEc55a63F7", // USDT - Avalanche (Stream-impacted)
      timestamp: 1762128000, // 2025-11-03
    },
    {
      silo: "0x9C4D4800b489d217724155399CD64D07Eae603f3", // AUSD - Avalanche (Stream-impacted)
      timestamp: 1762128000, // 2025-11-03
    },
    {
      silo: "0x7437ac81457Fa98fFB2d0C8f9943ecfE4813e2f1", // BTC.b - Avalanche (Stream-impacted)
      timestamp: 1762128000, // 2025-11-03
    },
  ],
  [CHAIN.SONIC]: [
    {
      silo: "0xccddbbbd1e36a6eda3a84cdcee2040a86225ba71",
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0xed9777944a2fb32504a410d23f246463b3f40908",
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0x0ab02dd08c1555d1a20c76a6ea30e3e36f3e06d4",
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0x6e8c150224d6e9b646889b96eff6f7fd742e2c22",
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0x1c1791911483e98875d162355fec47f37613f0fb",
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0x8c98b43bf61f2b07c4d26f85732217948fca2a90",
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0x75c550776c191A8F6aE22EdC742aD2788723B66E", // wmetaUSD - Sonic
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0xc6ee9A58D5270e53fD1361946899b6D0553142B4", // scUSD (wmetaUSD) - Sonic
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0x501Ee3D6cB84004c7970cA24f3daC07D61A25e4D", // wmetaUSD - Sonic
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0x1A089424F52502139888fa4c0ED2FA088e9E1d51", // USDC (wmetaUSD) - Sonic
      timestamp: 1754265600, // 2025-08-04
    },
    {
      silo: "0xa1627a0e1d0ebca9326d2219b84df0c600bed4b1", //xUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0xbe0d3c8801206cc9f35a6626f90ef9f4f2983a3d",
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x172a687c397e315dbe56ed78ab347d7743d0d4fa", //xUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0xb1412442aa998950f2f652667d5Eba35fE66E43f", //xUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x27968d36b937DcB26F33902fA489E5b228b104BE", //dUSD
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x76DF755A9f40463F14d0a2b7Cba3Ccf05404eEdf", //dUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0xAF1BDaE843d90c546DE5001f7b107B46e1a26Aa9", //dUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x5954ce6671d97D24B782920ddCdBB4b1E63aB2De", //xUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x4935FaDB17df859667Cc4F7bfE6a8cB24f86F8d0", //xUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x219656F33c58488D09d518BaDF50AA8CdCAcA2Aa", //xUsd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x61ffbead1d4dc9ffba35eb16fd6cadee9b37b2aa", //smsUSD
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x6030ad53d90ec2fb67f3805794dbb3fa5fd6eb64", //pt-wstkusd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x2f5dc399b1e31f9808d1ef1256917abd2447c74f", //bscUsd
      timestamp: 1766275200 // 2025-12-21
    },
    {
      silo: "0x7184bea7743ccfbe390f9cd830095a13ef867941", //smsusd
      timestamp: 1762128000 // 2025-11-03
    },
    {
      silo: "0x04f124bf435545a3c79a8ee3ffb6c51213cf5175", //bwOS-54 migrated to market id 140
      timestamp: 1755043200 //2025-08-13
    }
  ],
};

const getFeeSumWithFilter = (
  feeData: SubgraphQueryResponse["feeTimeseries_collection"],
  asset: string,
  origins?: string[]
) => {
  const filteredByAsset = feeData.filter((item) => item.tokenAddress === asset);
  if (!origins) {
    return filteredByAsset.reduce(
      (acc, item) => acc + Number(item.tokenAmount),
      0
    );
  }

  return filteredByAsset
    .filter((item) => origins?.includes(item.origin))
    .reduce((acc, item) => acc + Number(item.tokenAmount), 0);
};

async function fetch(
  options: FetchOptions,
  subgraphURL: string,
  badDebtSilos: BadDebtSilo[]
): Promise<FetchResultV2> {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const query = `{
      feeTimeseries_collection(where: {timestamp_gte: ${options.startTimestamp}, timestamp_lt: ${options.endTimestamp}}, first: 1000) {
        id
        timestamp
        tokenAmount
        tokenAddress
        origin
        market {
          id
        }
      }
      tokens(where: {type: "Asset"}, first: 1000) {
        id
        symbol
        decimals
      }
  }`;

  const { feeTimeseries_collection, tokens } = await request<SubgraphQueryResponse>(subgraphURL, query);

  const dataWithoutBadDebtSilos = feeTimeseries_collection.filter(
    (item) =>
      !badDebtSilos.some(
        (silo) =>
          silo.silo.toLowerCase() === item.market.id.toLowerCase() &&
          Number(item.timestamp) >= silo.timestamp
      )
  );

  const uniqueAssets = [
    ...new Set(dataWithoutBadDebtSilos.map((item) => item.tokenAddress)),
  ];

  uniqueAssets.forEach((asset) => {
    const deployerRevenueAsset = getFeeSumWithFilter(
      dataWithoutBadDebtSilos,
      asset,
      ["deployer"]
    );

    const protocolRevenueAsset = getFeeSumWithFilter(
      dataWithoutBadDebtSilos,
      asset,
      ["protocol"]
    );

    const protocolRevenueRatioDenominator =
      protocolRevenueAsset + deployerRevenueAsset;

    const protocolRevenueRatio =
      protocolRevenueRatioDenominator > 0
        ? protocolRevenueAsset / protocolRevenueRatioDenominator
        : 0.5;

    const liquidationRevenueAsset = getFeeSumWithFilter(
      dataWithoutBadDebtSilos,
      asset,
      ["liquidation"]
    );

    const flashloanRevenueAsset = getFeeSumWithFilter(
      dataWithoutBadDebtSilos,
      asset,
      ["flashloan"]
    );

    const dailyProtocolRevenueFromLiquidationAsset =
      liquidationRevenueAsset * protocolRevenueRatio;
    const dailyProtocolRevenueFromFlashloanAsset =
      flashloanRevenueAsset * protocolRevenueRatio;
    const dailyDeployerRevenueFromLiquidationAsset =
      liquidationRevenueAsset - dailyProtocolRevenueFromLiquidationAsset;
    const dailyDeployerRevenueFromFlashloanAsset =
      flashloanRevenueAsset - dailyProtocolRevenueFromFlashloanAsset;

    const dailySupplySideRevenueAsset = getFeeSumWithFilter(
      dataWithoutBadDebtSilos,
      asset,
      ["collateral"]
    );

    const borrowInterestAsset =
      protocolRevenueAsset + deployerRevenueAsset + dailySupplySideRevenueAsset;

    const tokenDecimals = Number(
      tokens.find((token) => token.id === asset)?.decimals
    );

    if (!tokenDecimals) {
      throw new Error(`Token ${asset} not found in tokens`);
    }

    const toUnits = (amount: number) =>
      parseUnits(amount.toFixed(tokenDecimals), tokenDecimals);

    dailyFees.add(asset, toUnits(borrowInterestAsset), METRIC.BORROW_INTEREST);
    dailyFees.add(
      asset,
      toUnits(liquidationRevenueAsset),
      METRIC.LIQUIDATION_FEES
    );
    dailyFees.add(asset, toUnits(flashloanRevenueAsset), METRIC.FLASHLOAN_FEES);

    dailyRevenue.add(
      asset,
      toUnits(protocolRevenueAsset),
      REVENUE_LABEL.BORROW_INTEREST_TO_PROTOCOL
    );
    dailyRevenue.add(
      asset,
      toUnits(dailyProtocolRevenueFromLiquidationAsset),
      REVENUE_LABEL.LIQUIDATION_TO_PROTOCOL
    );
    dailyRevenue.add(
      asset,
      toUnits(dailyProtocolRevenueFromFlashloanAsset),
      REVENUE_LABEL.FLASHLOAN_TO_PROTOCOL
    );

    dailyProtocolRevenue.add(
      asset,
      toUnits(protocolRevenueAsset),
      REVENUE_LABEL.BORROW_INTEREST_TO_PROTOCOL
    );
    dailyProtocolRevenue.add(
      asset,
      toUnits(dailyProtocolRevenueFromLiquidationAsset),
      REVENUE_LABEL.LIQUIDATION_TO_PROTOCOL
    );
    dailyProtocolRevenue.add(
      asset,
      toUnits(dailyProtocolRevenueFromFlashloanAsset),
      REVENUE_LABEL.FLASHLOAN_TO_PROTOCOL
    );

    dailySupplySideRevenue.add(
      asset,
      toUnits(dailySupplySideRevenueAsset),
      REVENUE_LABEL.BORROW_INTEREST_TO_LENDERS
    );
    dailySupplySideRevenue.add(
      asset,
      toUnits(deployerRevenueAsset),
      REVENUE_LABEL.BORROW_INTEREST_TO_DEPLOYER
    );
    dailySupplySideRevenue.add(
      asset,
      toUnits(dailyDeployerRevenueFromLiquidationAsset),
      REVENUE_LABEL.LIQUIDATION_TO_DEPLOYER
    );
    dailySupplySideRevenue.add(
      asset,
      toUnits(dailyDeployerRevenueFromFlashloanAsset),
      REVENUE_LABEL.FLASHLOAN_TO_DEPLOYER
    );
  });

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
}

const methodology = {
  Fees: "Total fees paid by Silo V2 users, including borrow interest, liquidation fees, and flashloan fees.",
  Revenue: "The portion of Silo V2 fees kept by the protocol treasury.",
  ProtocolRevenue: "The portion of Silo V2 fees kept by the protocol treasury.",
  SupplySideRevenue:
    "Borrow interest paid to lenders and fees kept by market deployers.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]:
      "Interest paid by borrowers in active Silo V2 markets.",
    [METRIC.LIQUIDATION_FEES]:
      "Fees from liquidations in active Silo V2 markets.",
    [METRIC.FLASHLOAN_FEES]:
      "Fees paid by flashloan users in active Silo V2 markets.",
  },
  Revenue: {
    [REVENUE_LABEL.BORROW_INTEREST_TO_PROTOCOL]:
      "Protocol share of borrow interest from active Silo V2 markets.",
    [REVENUE_LABEL.LIQUIDATION_TO_PROTOCOL]:
      "Protocol share of liquidation fees, split using the protocol-to-deployer borrow-interest ratio.",
    [REVENUE_LABEL.FLASHLOAN_TO_PROTOCOL]:
      "Protocol share of flashloan fees, split using the protocol-to-deployer borrow-interest ratio.",
  },
  ProtocolRevenue: {
    [REVENUE_LABEL.BORROW_INTEREST_TO_PROTOCOL]:
      "Borrow interest kept by the Silo V2 protocol treasury.",
    [REVENUE_LABEL.LIQUIDATION_TO_PROTOCOL]:
      "Protocol share of liquidation fees kept by the Silo V2 protocol treasury.",
    [REVENUE_LABEL.FLASHLOAN_TO_PROTOCOL]:
      "Protocol share of flashloan fees kept by the Silo V2 protocol treasury.",
  },
  SupplySideRevenue: {
    [REVENUE_LABEL.BORROW_INTEREST_TO_LENDERS]:
      "Borrow interest paid to lenders.",
    [REVENUE_LABEL.BORROW_INTEREST_TO_DEPLOYER]:
      "Market deployer share of borrow interest from active Silo V2 markets.",
    [REVENUE_LABEL.LIQUIDATION_TO_DEPLOYER]:
      "Deployer share of liquidation fees, split using the protocol-to-deployer borrow-interest ratio.",
    [REVENUE_LABEL.FLASHLOAN_TO_DEPLOYER]:
      "Deployer share of flashloan fees, split using the protocol-to-deployer borrow-interest ratio.",
  },
};

const adapter: Adapter = {
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch: (options: FetchOptions) =>
        fetch(
          options,
          subgraphMapping[CHAIN.ETHEREUM],
          badDebtSiloMapping[CHAIN.ETHEREUM]
        ),
      start: "2025-06-02",
    },
    // [CHAIN.ARBITRUM]: {
    //   fetch: (options: FetchOptions) =>
    //     fetch(
    //       options,
    //       subgraphMapping[CHAIN.ARBITRUM],
    //       badDebtSiloMapping[CHAIN.ARBITRUM]
    //     ),
    //   start: "2025-05-08",
    // },
    [CHAIN.AVAX]: {
      fetch: (options: FetchOptions) =>
        fetch(
          options,
          subgraphMapping[CHAIN.AVAX],
          badDebtSiloMapping[CHAIN.AVAX]
        ),
      start: "2025-06-18",
    },
    [CHAIN.SONIC]: {
      fetch: (options: FetchOptions) =>
        fetch(
          options,
          subgraphMapping[CHAIN.SONIC],
          badDebtSiloMapping[CHAIN.SONIC]
        ),
      start: "2025-01-06",
    },
  },
  version: 2,
  pullHourly: false,
  methodology,
  breakdownMethodology,
};

export default adapter;
