import ADDRESSES from '../../helpers/coreAssets.json';
import { FetchOptions, SimpleAdapter } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import { METRIC } from '../../helpers/metrics';

// R25's vRPC vaults, in USDC. pCredit, apc and axilpot hold vRPC shares through escrows, so they are not added again
const VRPC_VAULTS = [
  '0x1c2bc8b553d9a7e61f7531a3a4bf2162f4569268', // vRPCWeeklyVault
  '0x94f7ebc6ae0819a4b4e231ae6ddaaf9bfd2a1a86', // vRPCQuarterlyVault
  '0xee26bb0989691735c997dfdc49a4a607f75e190b', // vRPCSemiYearlyVault
];

// each vault's oracle sets a new share price once a day. the vault source is not verified on Pharos, so the field names
// are ours: at report blocks totalShares equals totalSupply() and oldRate / newRate equal convertToAssets(1e6)
// just before / at the report, scaled to 1e13 per share
const ORACLE_REPORT_HANDLED = 'event OracleReportHandled(uint64 reportTimestamp, uint64 reportId, uint256 totalShares, uint256 oldRate, uint256 newRate, uint256 unknown, address oracle)';
const RATE_SCALE = 10n ** 13n;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const reports = await options.getLogs({ targets: VRPC_VAULTS, eventAbi: ORACLE_REPORT_HANDLED });

  for (const { totalShares, oldRate, newRate } of reports) {
    dailyFees.add(ADDRESSES.pharos.USDC, (newRate - oldRate) * totalShares / RATE_SCALE, METRIC.ASSETS_YIELDS);
  }

  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.PHAROS],
  start: '2026-04-17',
  // a report below the previous share price is a loss to vault holders
  allowNegativeValue: true,
  // R25's docs describe fees paid in minted vault shares, but none were minted so far, so the revenue/supply split is unknown
  skipBreakdownValidation: true,
  methodology: {
    Fees: "Yield of the R25 vRPC vaults on Pharos: at each daily oracle report, the change in share price times the share supply. Not included: the rcUSDp staking pool on Sui and axilpot's assets that are not vRPC shares.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.ASSETS_YIELDS]: 'Share price change of the vRPC vaults at each oracle report, times the share supply.',
    },
  },
};

export default adapter;
