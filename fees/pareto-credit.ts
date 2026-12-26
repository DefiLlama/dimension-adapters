import { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import { METRIC } from '../helpers/metrics';

// Performance and management fees (read from AccrueInterest on stopEpoch) -> treasury, minus the share a vault sends to an outside fee receiver; rest -> depositors. No buyback => no holders revenue. Owns every credit vault.
// the legacy tranches/best-yield stay in fees/idle (same parent: parent#pareto).
// Vaults are IdleCDOEpochVariant proxies, listed in the Pareto API (https://docs.pareto.credit/developers/api)
// and labeled "Pareto: Credit Vault ..." on the explorers.
// Factories and hardcoded vaults are the ones of the TVL adapter (projects/pareto/index.js in DefiLlama-Adapters).

const abis = {
  creditVaultDeployed: 'event CreditVaultDeployed(address vault)',
  creditVaultDeployedV3: 'event CreditVaultDeployed(address vault, address strategy, address queue, address programmableBorrower, address keyringWhitelist, address writeOffEscrow)',
  accrueInterest: 'event AccrueInterest(uint256 interest, uint256 fees)',
  token: 'function token() view returns (address)',
  owner: 'function owner() view returns (address)',
  feeReceiver: 'function feeReceiver() view returns (address)',
  feeSplit: 'function feeSplit() view returns (uint256)',
};

const PARETO_FEES = 'Performance And Management Fees';
const FULL_ALLOC = 100000n; // 100% in feeSplit units, constant of the vault contract

const config: Record<string, { start: string; factories?: { targets: string[]; fromBlock: number; eventAbi: string }[]; credits?: string[] }> = {
  [CHAIN.ETHEREUM]: {
    start: '2024-10-14',
    factories: [
      { targets: ['0x59aabdad8fdabd227cc71543b128765f93906626', '0xa8da4580dc0f1bb5b6761677184b58e611736cd5'], fromBlock: 22938055, eventAbi: abis.creditVaultDeployed },
      { targets: ['0xd6c6f31091bf6e4a6a48c91cfa4c341f1bab44ff'], fromBlock: 25144298, eventAbi: abis.creditVaultDeployedV3 },
    ],
    // deployed before the first factory
    credits: [
      '0xf6223C567F21E33e859ED7A045773526E9E3c2D5', // Fasanara Yield
      '0x4462eD748B8F7985A4aC6b538Dfc105Fce2dD165', // Bastion
      '0x14B8E918848349D1e71e806a52c13D4e0d3246E0', // Adaptive Frontier
      '0x433D5B175148dA32Ffe1e1A37a939E1b7e79be4d', // FalconX
    ],
  },
  [CHAIN.POLYGON]: {
    start: '2025-03-31',
    credits: ['0xF9E2AE779a7d25cDe46FccC41a27B8A4381d4e52'], // Bastion
  },
  [CHAIN.OPTIMISM]: {
    start: '2025-01-31',
    credits: ['0xD2c0D848aA5AD1a4C12bE89e713E70B73211989B'], // FalconX
  },
  [CHAIN.ARBITRUM]: {
    start: '2024-12-31',
    factories: [
      { targets: ['0xbe73a30e9b9ae208dfe615889bb4eff32a0e9208'], fromBlock: 522666203, eventAbi: abis.creditVaultDeployedV3 },
    ],
    credits: ['0x3919396Cd445b03E6Bb62995A7a4CB2AC544245D'], // Bastion
  },
  [CHAIN.BASE]: {
    start: '2026-11-02',
    factories: [
      { targets: ['0x4220714a44eaf70810ab8742a8875facee2de004'], fromBlock: 49481557, eventAbi: abis.creditVaultDeployedV3 },
    ],
  },
};

const fetch = async (options: FetchOptions) => {
  const { chain, createBalances, getLogs, getToBlock, api } = options;
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const { factories = [], credits = [] } = config[chain];
  const vaults = [...credits];

  const toBlock = await getToBlock();
  for (const factory of factories.filter(({ fromBlock }) => fromBlock <= toBlock)) {
    const deployments = await getLogs({ ...factory, cacheInCloud: true });
    vaults.push(...deployments.map(({ vault }: any) => vault));
  }

  // flatten: false keeps one log array per vault, aligned with vaults[i]
  const logsPerVault = await getLogs({ targets: vaults, eventAbi: abis.accrueInterest, flatten: false });

  // only vaults with interest in this window: token() reverts on a vault that is not deployed yet
  const accruals = vaults.map((vault, i) => ({ vault, logs: logsPerVault[i] })).filter(({ logs }) => logs.length);

  // per-vault underlying (AccrueInterest amounts use its decimals); no permitFailure,
  // a vault that cannot resolve token() should fail the run, not silently drop its fees
  const calls = accruals.map(({ vault }) => vault);
  const tokens = await api.multiCall({ abi: abis.token, calls });

  // feeSplit is the receiver's share of the fees, the vault owner (Pareto treasury) gets the rest
  const owners = await api.multiCall({ abi: abis.owner, calls });
  const feeReceivers = await api.multiCall({ abi: abis.feeReceiver, calls });
  const feeSplits = await api.multiCall({ abi: abis.feeSplit, calls });

  accruals.forEach(({ logs }, i) => {
    const token = tokens[i];
    const outsideSplit = feeReceivers[i] === owners[i] ? 0n : BigInt(feeSplits[i]);
    logs.forEach((log: any) => {
      const interest = BigInt(log.interest.toString());
      const fees = BigInt(log.fees.toString());
      dailyFees.add(token, interest, METRIC.BORROW_INTEREST);
      const outsideFees = fees * outsideSplit / FULL_ALLOC;
      dailyRevenue.add(token, fees - outsideFees, PARETO_FEES);
      dailyProtocolRevenue.add(token, fees - outsideFees, PARETO_FEES);
      dailySupplySideRevenue.add(token, interest - fees, METRIC.BORROW_INTEREST);
      dailySupplySideRevenue.add(token, outsideFees, METRIC.CURATORS_FEES);
    });
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: 'Interest paid by borrowers across all Pareto credit vaults, counted when each lending epoch closes.',
  Revenue: 'Performance and management fees taken from borrower interest (per-vault rates), excluding the share sent to outside fee receivers.',
  ProtocolRevenue: 'Performance and management fees collected to the Pareto treasury multisig.',
  SupplySideRevenue: 'Borrower interest distributed to credit vault depositors (lenders) after fees, plus the share of the fees sent to outside fee receivers.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'Interest paid by borrowers on funds drawn from each credit vault.',
  },
  Revenue: {
    [PARETO_FEES]: 'Performance and management fees taken from borrower interest, excluding the share sent to outside fee receivers.',
  },
  ProtocolRevenue: {
    [PARETO_FEES]: 'Performance and management fees sent to the Pareto treasury multisig.',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: 'Net borrower interest distributed to vault depositors after performance and management fees.',
    [METRIC.CURATORS_FEES]: 'Share of the fees sent to the fee receiver of a vault when that is not Pareto.',
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: config,
  methodology,
  breakdownMethodology,
};

export default adapter;
