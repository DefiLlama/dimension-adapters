import { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import { METRIC } from '../helpers/metrics';

// Performance fee on borrower interest only (per-vault rate, read from AccrueInterest on stopEpoch) -> treasury; rest -> depositors. No buyback => no holders revenue. Owns every credit vault.
// the legacy tranches/best-yield stay in fees/idle (same parent: parent#pareto).
// Vaults are IdleCDOEpochVariant proxies, listed in the Pareto API (https://docs.pareto.credit/developers/api)
// and labeled "Pareto: Credit Vault ..." on the explorers.
// Factories and hardcoded vaults are the ones of the TVL adapter (projects/pareto/index.js in DefiLlama-Adapters).

const abis = {
  creditVaultDeployed: 'event CreditVaultDeployed(address vault)',
  creditVaultDeployedV3: 'event CreditVaultDeployed(address vault, address strategy, address queue, address programmableBorrower, address keyringWhitelist, address writeOffEscrow)',
  accrueInterest: 'event AccrueInterest(uint256 interest, uint256 fees)',
  token: 'function token() view returns (address)',
};

const config: Record<string, { start: string; factories?: { target: string; fromBlock: number; eventAbi: string }[]; credits?: string[] }> = {
  [CHAIN.ETHEREUM]: {
    start: '2024-10-14',
    factories: [
      { target: '0x59aabdad8fdabd227cc71543b128765f93906626', fromBlock: 22938055, eventAbi: abis.creditVaultDeployed },
      { target: '0xa8da4580dc0f1bb5b6761677184b58e611736cd5', fromBlock: 24669729, eventAbi: abis.creditVaultDeployed },
      { target: '0xd6c6f31091bf6e4a6a48c91cfa4c341f1bab44ff', fromBlock: 25144298, eventAbi: abis.creditVaultDeployedV3 },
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
      { target: '0xbe73a30e9b9ae208dfe615889bb4eff32a0e9208', fromBlock: 522666203, eventAbi: abis.creditVaultDeployedV3 },
    ],
    credits: ['0x3919396Cd445b03E6Bb62995A7a4CB2AC544245D'], // Bastion
  },
  [CHAIN.BASE]: {
    start: '2026-11-02',
    factories: [
      { target: '0x4220714a44eaf70810ab8742a8875facee2de004', fromBlock: 49481557, eventAbi: abis.creditVaultDeployedV3 },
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
  const tokens = await api.multiCall({ abi: abis.token, calls: accruals.map(({ vault }) => vault) });

  accruals.forEach(({ logs }, i) => {
    const token = tokens[i];
    logs.forEach((log: any) => {
      const interest = BigInt(log.interest.toString());
      const fees = BigInt(log.fees.toString());
      dailyFees.add(token, interest, METRIC.BORROW_INTEREST);
      dailyRevenue.add(token, fees, METRIC.PERFORMANCE_FEES);
      dailyProtocolRevenue.add(token, fees, METRIC.PERFORMANCE_FEES);
      dailySupplySideRevenue.add(token, interest - fees, METRIC.BORROW_INTEREST);
    });
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: 'Interest paid by borrowers across all Pareto credit vaults, counted when each lending epoch closes.',
  Revenue: 'Performance fee charged by the protocol on borrower interest (per-vault rate).',
  ProtocolRevenue: 'Performance fee collected to the Pareto treasury multisig.',
  SupplySideRevenue: 'Borrower interest distributed to credit vault depositors (lenders) after the performance fee.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'Interest paid by borrowers on funds drawn from each credit vault.',
  },
  Revenue: {
    [METRIC.PERFORMANCE_FEES]: 'Protocol performance fee on borrower interest.',
  },
  ProtocolRevenue: {
    [METRIC.PERFORMANCE_FEES]: 'Performance fee sent to the Pareto treasury multisig.',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: 'Net borrower interest distributed to vault depositors after the performance fee.',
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
