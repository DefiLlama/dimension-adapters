import { ChainApi } from "@defillama/sdk";
import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Drakewell's USDdw vault on Arbitrum, issued on Venzo's vault contracts (https://drakewell.fi/rename)
const VAULT = "0x9519217E8926A2B39BAcD2d6EC3EfD02503595E2";

const abis = {
  reportOracle: "function reportOracle() view returns (address)",
  cachedActiveNav: "function cachedActiveNav() view returns (uint256 assets, uint256 reportId, address oracle)",
  latestReportId: "uint256:latestReportId",
  report: "function report(uint256 reportId) view returns ((uint256 externalValueAssets, uint256 activeNavAssets, uint256 navAssets, uint256 activeShareSupply, uint256 assetsPerShare, bytes32 metadataHash, uint64 computedAt, uint64 submittedAt, address reporter, bool exists))",
  deposit: "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
  redeemEpochSettled: "event RedeemEpochSettled(uint256 indexed epochId, uint256 indexed reportId, uint256 shares, uint256 assets, uint256 assetsPerShare)",
};

// NAV the vault prices its shares with (PricingModule._latestActiveNavAssets), minus its 24h staleness check that reverts the vault's own views
async function getActiveNav(api: ChainApi) {
  const [cached, oracle] = await api.batchCall([{ target: VAULT, abi: abis.cachedActiveNav }, { target: VAULT, abi: abis.reportOracle }]);
  const latestReportId = await api.call({ target: oracle, abi: abis.latestReportId });
  if (cached.oracle.toLowerCase() === oracle.toLowerCase() && BigInt(latestReportId) <= BigInt(cached.reportId)) return BigInt(cached.assets);
  const report = await api.call({ target: oracle, abi: abis.report, params: [latestReportId] });
  return BigInt(report.activeNavAssets);
}

const sumOf = (logs: any[], field: string) => logs.reduce((sum: bigint, log: any) => sum + BigInt(log[field]), 0n);

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  const [navBefore, navAfter, deposits, settlements] = await Promise.all([
    getActiveNav(options.fromApi),
    getActiveNav(options.toApi),
    options.getLogs({ target: VAULT, eventAbi: abis.deposit }),
    options.getLogs({ target: VAULT, eventAbi: abis.redeemEpochSettled }),
  ]);
  const reportedYield = navAfter - navBefore - sumOf(deposits, "assets") + sumOf(settlements, "assets");

  dailyFees.add(ADDRESSES.arbitrum.USDC_CIRCLE, reportedYield, METRIC.ASSETS_YIELDS);

  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-07-21",
  // a report below the previous one is a loss to USDdw holders
  allowNegativeValue: true,
  // Drakewell's cut is taken off-chain before the NAV is reported, so the revenue/supply split is unknown (fees/AGENTS.md)
  skipBreakdownValidation: true,
  // the USDdw listing is marked doublecounted on TVL: its Ethereum vault is also counted in Accountable
  doublecounted: true,
  methodology: {
    Fees: "Yield on USDdw on Arbitrum: the change of the vault's reported NAV, net of deposits and settled redemptions. It includes the performance fee shares minted out of it to Venzo, the vault platform. USDdw on Ethereum is an Accountable vault and is counted in Accountable.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.ASSETS_YIELDS]: "Change of the vault's reported NAV, net of deposits and settled redemptions, including the performance fee shares minted to Venzo.",
    },
  },
};

export default adapter;
