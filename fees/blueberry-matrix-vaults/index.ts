import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const vaultAssets: Record<string, string> = {
  "0xf1227c2419f3535d918B0174b7Df5AbC602d718e": ADDRESSES.fuse.WFUSE,
  "0x1d8E8039BB0579AbAD230f4B9Cc05dF8815c8b52": ADDRESSES.fuse.USDC_3,
};

const ProtocolFeesAccrued =
  "event ProtocolFeesAccrued(uint256 feeAssets, uint256 totalProtocolFees)";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const vaults = Object.keys(vaultAssets);
  const logsByVault = await options.getLogs({
    targets: vaults,
    eventAbi: ProtocolFeesAccrued,
    flatten: false,
  });

  logsByVault.forEach((logs: any[], index: number) => {
    const asset = vaultAssets[vaults[index]];
    logs.forEach((log) => {
      dailyFees.add(asset, log.feeAssets, METRIC.PERFORMANCE_FEES);
      dailyRevenue.add(asset, log.feeAssets, "Performance Fees To Treasury");
    });
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
};

const methodology = {
  Fees: "2.5% performance fee charged in WFUSE and USDC on vault profits.",
  Revenue: "100% of performance fees retained by protocol treasury.",
  ProtocolRevenue: "100% of performance fees allocated to protocol treasury.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.PERFORMANCE_FEES]:
      "2.5% performance fee on vault yield, accrued via accrueFees().",
  },
  Revenue: {
    "Performance Fees To Treasury":
      "100% of performance fees kept by protocol.",
  },
  ProtocolRevenue: {
    "Performance Fees To Treasury":
      "100% of performance fees allocated to treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.FUSE],
  start: "2026-11-01",
  methodology,
  breakdownMethodology,
};

export default adapter;
