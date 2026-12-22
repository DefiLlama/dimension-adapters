import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { isCoreAsset } from "../../helpers/prices";
import {METRIC} from "../../helpers/metrics";

const swapEvent =
  "event Swap(address indexed _from, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee)";

type ChainConfig = {
  routers: string[];
  start: string;
  deadFrom?: string;
  fetch: typeof fetch;
};

const isNativeOrCore = (chain: string, asset: string) =>
  asset === ADDRESSES.null || asset.toLowerCase() === ADDRESSES.GAS_TOKEN_2 || isCoreAsset(chain, asset);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const { routers } = chainConfig[options.chain];

  const logs = await options.getLogs({
    targets: routers,
    eventAbi: swapEvent,
  });

  for (const log of logs) {
    // book the native/core side, so a mispriced thin token can't inflate the day
    if (isNativeOrCore(options.chain, log.tokenIn)) dailyVolume.add(log.tokenIn, log.amountIn);
    else if (isNativeOrCore(options.chain, log.tokenOut)) dailyVolume.add(log.tokenOut, log.amountOut);
    dailyFees.add(log.tokenOut, log.fee, METRIC.SWAP_FEES);
    dailyRevenue.add(log.tokenOut, log.fee, "Swap fees to protocol");
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
};

const chainConfig: Record<string, ChainConfig> = {
  // AKKA Router on Ethereum; source: https://docs.akka.finance/smart-contracts
  [CHAIN.ETHEREUM]: {
    routers: ["0x0B00004Ccc39408Fa289e9F6853BFE4eac3E52c8"],
    // Deployment: https://etherscan.io/tx/0xd8f6b9fc54a1239c9fcd69b7244962a1c4a1c740a98c71440bc508e071ce6aeb
    start: "2026-07-12",
    fetch,
  },
  // AKKA Router on Arbitrum; source: https://docs.akka.finance/smart-contracts
  [CHAIN.ARBITRUM]: {
    routers: ["0xfB33E11e44547f31f55CAa5e77028b844a6d6fE3"],
    // Deployment: https://arbiscan.io/tx/0x225a0dac720d4a61d2d4fb84ecf6047f1fcbb87fc627dd7c01e7f16e31515916
    start: "2026-08-16",
    fetch,
  },
  // AKKA Router on Robinhood Chain; source: https://docs.akka.finance/smart-contracts
  [CHAIN.ROBINHOOD]: {
    routers: ["0x0B00004Ccc39408Fa289e9F6853BFE4eac3E52c8"],
    // Deployment: https://robinhoodchain.blockscout.com/tx/0xde781fa8766415dc3c23ba391f173ccf1f97b041f6de50f0e41cf5fb374091a2
    start: "2026-07-07",
    fetch,
  },
  // AKKA Router on Elysium (Kinetiq); source: https://elysium.kinetiq.xyz/address/0x0B00004Ccc39408Fa289e9F6853BFE4eac3E52c8
  [CHAIN.ELYSIUM]: {
    routers: ["0x0B00004Ccc39408Fa289e9F6853BFE4eac3E52c8"],
    // Deployment: https://elysium.kinetiq.xyz/tx/0x307ca55b530986098020ad5a88a60e1d1a63553d445e467962d9f993d4e13264
    start: "2026-11-10",
    fetch,
  },
  // AKKA Lean Router on BNB Chain; source: https://docs.akka.finance/smart-contracts
  [CHAIN.BSC]: {
    routers: ["0x4cd347763e3306924Ef720109Fac1112eB5bAa77"],
    // Deployment: https://bscscan.com/tx/0xfc1323722b41fd4027dbd13358bb60bb357b6be5f2b5fb597c00a2a60946ab1f
    start: "2026-11-19",
    fetch,
  },
  // AKKA Lean Router on Base; source: https://basescan.org/address/0x4cd347763e3306924Ef720109Fac1112eB5bAa77
  [CHAIN.BASE]: {
    routers: ["0x4cd347763e3306924Ef720109Fac1112eB5bAa77"],
    // Deployment: https://basescan.org/tx/0xf3ed54416a1f7d2f11a6e0b63b69a3a8eec7184445b2b2e90197be50f743b644
    start: "2026-11-23",
    fetch,
  },
  // AKKA Router on HyperEVM; source: https://docs.akka.finance/smart-contracts
  [CHAIN.HYPERLIQUID]: {
    routers: ["0xcce7452db4392b40aa0e1592a7c486e13bf69654"],
    start: "2026-01-20",
    fetch,
  },
  // AKKA Routers on XDC Network
  [CHAIN.XDC]: {
    routers: [
      // Historical AKKA XDC router; source: https://github.com/DefiLlama/dimension-adapters/blob/master/aggregators/akka/index.ts
      "0x9afd9c2c9cbe15ac03eb2f42555e0c6f484ec3f3",
      // Current AKKA XDC router; source: https://docs.akka.finance/smart-contracts
      // Deployment: https://xdcscan.com/tx/0x04714d83e7ac3def908deb63560a4bb7ad0f72f8098a9722f4fe3fed199cefdc
      "0x0B00004Ccc39408Fa289e9F6853BFE4eac3E52c8",
    ],
    start: "2024-10-29",
    fetch,
  },
  // Historical AKKA Router on Core; source: https://github.com/DefiLlama/dimension-adapters/blob/master/aggregators/akka/index.ts
  [CHAIN.CORE]: {
    routers: [
      // Historical AKKA Core router; source: https://github.com/DefiLlama/dimension-adapters/blob/master/aggregators/akka/index.ts
      "0x7C5Af181D9e9e91B15660830B52f7B7076Be0d64",
      // Historical AKKA Core router; source: https://github.com/DefiLlama/dimension-adapters/blob/master/aggregators/akka/index.ts
      "0x5f3B7b49c5763045a6571dEe9A2b13ccd2407daA",
      // Historical AKKA Core router; source: https://github.com/DefiLlama/dimension-adapters/blob/master/aggregators/akka/index.ts
      "0x0cfedb22dbda450077dc64d21f58ad8ff3646036",
    ],
    start: "2023-11-19",
    deadFrom: "2026-05-14",
    fetch,
  },
  // Historical AKKA Router on Bitlayer; source: https://github.com/DefiLlama/dimension-adapters/blob/master/aggregators/akka/index.ts
  [CHAIN.BITLAYER]: {
    routers: ["0x4822b754118e066bf9dccf8b8f105f8b47bb4502"],
    start: "2024-10-29",
    deadFrom: "2026-01-13",
    fetch,
  },
  // Historical AKKA Router on B2 Network; source: https://github.com/DefiLlama/dimension-adapters/blob/master/aggregators/akka/index.ts
  [CHAIN.BSQUARED]: {
    routers: ["0x70D80feb53005272E81F3493a69177911D458CbA"],
    start: "2024-10-29",
    deadFrom: "2026-01-26",
    fetch,
  },
};

const methodology = {
  Volume: "Volume is calculated from Swap events emitted by the AkkaRouter contracts.",
  Fees: "Fees are tracked from the fee field in Swap events in the output token, excluding charges not reported by router builds that emit zero fees.",
  Revenue: "All the fees from swap events go to the protocol.",
  ProtocolRevenue: "All the fees from swap events go to the protocol.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Fees are tracked from the fee field in Swap events in the output token, excluding charges not reported by router builds that emit zero fees.",
  },
  Revenue: {
    "Swap fees to protocol": "All the fees from swap events go to the protocol.",
  },
  ProtocolRevenue: {
    "Swap fees to protocol": "All the fees from swap events go to the protocol.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
