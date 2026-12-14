import { ChainApi } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// USDdw on Arbitrum is the share of Venzo's "JPEG Fixed-Rate Credit" vault, a USDC vault priced by the NAV its report oracle publishes (addresses: https://drakewell.fi/rename)
const VAULT = "0x9519217E8926A2B39BAcD2d6EC3EfD02503595E2";

const abis = {
  asset: "address:asset",
  reportOracle: "address:reportOracle",
  cachedActiveNav: "function cachedActiveNav() view returns (uint256 assets, uint256 reportId, address oracle)",
  latestReportId: "uint256:latestReportId",
  report: "function report(uint256 reportId) view returns ((uint256 externalValueAssets, uint256 activeNavAssets, uint256 navAssets, uint256 activeShareSupply, uint256 assetsPerShare, bytes32 metadataHash, uint64 computedAt, uint64 submittedAt, address reporter, bool exists))",
  activeShareSupply: "uint256:activeShareSupply",
  deposit: "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
  redeemEpochSettled: "event RedeemEpochSettled(uint256 indexed epochId, uint256 indexed reportId, uint256 shares, uint256 assets, uint256 assetsPerShare)",
  feeCharged: "event FeeCharged(uint8 indexed feeType, uint256 indexed epochId, address indexed controller, uint256 feeShares)",
};

// NAV as the vault prices its shares (PricingModule._latestActiveNavAssets), without its staleness check: its views revert with StaleReport() once the latest report is 24 hours old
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

  const [asset, shareSupply] = await options.toApi.batchCall([
    { target: VAULT, abi: abis.asset },
    { target: VAULT, abi: abis.activeShareSupply },
  ]);
  const navBefore = await getActiveNav(options.fromApi);
  const navAfter = await getActiveNav(options.toApi);
  const deposits = await options.getLogs({ target: VAULT, eventAbi: abis.deposit });
  const settlements = await options.getLogs({ target: VAULT, eventAbi: abis.redeemEpochSettled });
  const chargedFees = await options.getLogs({ target: VAULT, eventAbi: abis.feeCharged });

  // NAV change minus deposits plus settled redemptions = the return the reports booked; the fee shares minted to Venzo (performance, management) come out of it, so they are not added again
  const reportedYield = navAfter - navBefore - sumOf(deposits, "assets") + sumOf(settlements, "assets");
  // entry and exit fee shares are paid by the depositor or redeemer, valued at the closing share price (no shares before the first deposit on 2026-07-21)
  const activeShareSupply = BigInt(shareSupply);
  const depositWithdrawFees = activeShareSupply === 0n ? 0n : (sumOf(chargedFees, "feeShares") * navAfter) / activeShareSupply;

  dailyFees.add(asset, reportedYield, METRIC.ASSETS_YIELDS);
  dailyFees.add(asset, depositWithdrawFees, METRIC.DEPOSIT_WITHDRAW_FEES);

  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-07-21", // vault deployed 2026-07-20 15:03 UTC
  // deposits and settled redemptions move the NAV by exactly their assets, so a negative value is a report below the previous one: a loss to USDdw holders
  allowNegativeValue: true,
  // the fee shares go to Venzo, but how much of the strategy's return Drakewell keeps before it reports the NAV is not public, so no revenue split (fees/AGENTS.md)
  skipBreakdownValidation: true,
  methodology: {
    Fees: "Interest paid on USDdw on Arbitrum: the change of the Venzo vault's reported NAV net of deposits and settled redemptions, which includes the fee shares minted to Venzo out of it, plus the deposit and withdrawal fees the vault charges. USDdw on Ethereum is an Accountable vault and is counted in Accountable.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.ASSETS_YIELDS]: "Change of the vault's reported NAV net of deposits and settled redemptions, including the fee shares minted to Venzo out of it.",
      [METRIC.DEPOSIT_WITHDRAW_FEES]: "Entry and exit fee shares the vault charges depositors and redeemers for Venzo (FeeCharged), valued at the closing share price.",
    },
  },
};

export default adapter;
