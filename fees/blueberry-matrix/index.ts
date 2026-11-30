import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const WFUSE_VAULT = "0xf1227c2419f3535d918B0174b7Df5AbC602d718e";
const USDC_VAULT = "0x1d8E8039BB0579AbAD230f4B9Cc05dF8815c8b52";
const WFUSE = "0x0BE9e53fd7EDaC9F859882AfdDa116645287C629";
const USDC = "0xc6Bc407706B7140EE8Eef2f86F9504651b63e7f9";

// Current AutoRebalanceVault event:
// event ProtocolFeesAccrued(uint256 feeAssets, uint256 totalProtocolFees)
const ProtocolFeesAccrued =
  "event ProtocolFeesAccrued(uint256 feeAssets, uint256 totalProtocolFees)";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();

  for (const [vault, token] of [
    [WFUSE_VAULT, WFUSE],
    [USDC_VAULT, USDC],
  ]) {
    const logs: any[] = await options.getLogs({
      target: vault,
      eventAbi: ProtocolFeesAccrued,
    });

    for (const log of logs) {
      // feeAssets is the newly accrued fee. The second field is the running
      // total in the vault and must NOT be subtracted from it.
      const accrued = BigInt(log.feeAssets);
      if (accrued <= 0n) continue;

      dailyFees.add(token, accrued, METRIC.PERFORMANCE_FEES);
      dailyRevenue.add(
        token,
        accrued,
        "Performance Fees To Treasury",
      );
      dailyProtocolRevenue.add(
        token,
        accrued,
        "Performance Fees To Treasury",
      );
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
  };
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
