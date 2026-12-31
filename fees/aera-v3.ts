import { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import { METRIC } from '../helpers/metrics';

const config: any = {
  [CHAIN.ETHEREUM]: {
    multiDepositorVaultFactory: {
      address: '0x29722cC9a1cACff4a15914F9bC274B46F3b90B4F',
      fromBlock: 22583788,
    },
    singleDepositorVaultFactory: {
      address: '0x8f1FdB45160234d6E7e3653F5Af8e09A2Ce25AEb',
      fromBlock: 22584116,
    },
  },
  [CHAIN.BASE]: {
    multiDepositorVaultFactory: {
      address: '0x29722cC9a1cACff4a15914F9bC274B46F3b90B4F',
      fromBlock: 30834355,
    },
    singleDepositorVaultFactory: {
      address: '0x8f1FdB45160234d6E7e3653F5Af8e09A2Ce25AEb',
      fromBlock: 30834356,
    },
  },
  // same multi-depositor factories the TVL adapter (projects/aera-v3) reads
  [CHAIN.MORPH]: {
    multiDepositorVaultFactory: {
      address: '0xA735FaF51AE8BD0637b8468828dC83E2C24A8E60',
      fromBlock: 24054994,
    },
  },
  [CHAIN.ARBITRUM]: {
    multiDepositorVaultFactory: {
      address: '0xd1883062629157Ff6Eae51ca355aCA4f52d2BD4E',
      fromBlock: 378204768,
    },
  },
};

const abis = {
  multiDepositorVaultCreated:
    'event VaultCreated(address indexed vault, address indexed owner, address hooks, (string name, string symbol) erc20Params, (address feeCalculator, address feeToken, address feeRecipient) feeVaultParams, address beforeTransferHook, string description)',
  singleDepositorVaultCreated:
    'event VaultCreated(address indexed vault, address indexed owner, address submitHooks, address feeToken, address feeCalculator, address feeRecipient, string description)',
  totalSupply: 'function totalSupply() view returns (uint256)',
  decimals: 'function decimals() view returns (uint8)',
  feeCalculator: 'function feeCalculator() view returns (address)',
  numeraire: 'function NUMERAIRE() view returns (address)',
  getVaultState: 'function getVaultState(address vault) external view returns (uint256[15] state)',
  getVaultStateWide: 'function getVaultState(address vault) external view returns (uint256[18] state)',
  feesClaimed: 'event FeesClaimed(address indexed feeRecipient, uint256 fees)',
  protocolFeesClaimed: 'event ProtocolFeesClaimed(address indexed protocolFeeRecipient, uint256 protocolEarnedFees)',
};

// getVaultState word offsets: PriceAndFeeCalculator returns 15 words, PriceAndFeeCalculatorV2 returns 18 (a 15-word return fails the 18-word decode)
// https://docs.aera.finance/multi-depositor-vaults/reporting-prices-and-fees
const STATE_WORDS = {
  narrow: { price: 8, curatorFees: 13, protocolFees: 14 },
  wide: { price: 10, curatorFees: 16, protocolFees: 17 },
};

const sumClaims = (logs: any[], field: string) => logs.reduce((sum: bigint, log: any) => sum + BigInt(log[field]), 0n);

const fetch = async (options: FetchOptions) => {
  const { chain, createBalances, getLogs, fromApi, toApi } = options;
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const { multiDepositorVaultFactory, singleDepositorVaultFactory } = config[chain];
  const [multiDepositorVaultLogs, singleDepositorVaultLogs] = await Promise.all([
    getLogs({
      target: multiDepositorVaultFactory.address,
      eventAbi: abis.multiDepositorVaultCreated,
      fromBlock: multiDepositorVaultFactory.fromBlock,
      cacheInCloud: true,
    }),
    singleDepositorVaultFactory ? getLogs({
      target: singleDepositorVaultFactory.address,
      eventAbi: abis.singleDepositorVaultCreated,
      fromBlock: singleDepositorVaultFactory.fromBlock,
      cacheInCloud: true,
    }) : [],
  ]);
  const allVaults: string[] = [...multiDepositorVaultLogs, ...singleDepositorVaultLogs].map((log: any) => log.vault);

  // a vault created inside the window reverts at the window start; single-depositor vaults have no share supply
  const [feeCalculators, totalSupplies, decimalsList] = await Promise.all([
    fromApi.multiCall({ abi: abis.feeCalculator, calls: allVaults, permitFailure: true }),
    fromApi.multiCall({ abi: abis.totalSupply, calls: allVaults, permitFailure: true }),
    fromApi.multiCall({ abi: abis.decimals, calls: allVaults, permitFailure: true }),
  ]);
  const vaults = allVaults
    .map((address, i) => ({ address, calculator: feeCalculators[i], totalSupply: totalSupplies[i], decimals: decimalsList[i] }))
    .filter((vault) => vault.calculator);
  if (!vaults.length) return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };

  const stateCalls = vaults.map((vault) => ({ target: vault.calculator, params: [vault.address] }));
  const vaultIndex = new Map<string, number>(vaults.map((vault, i) => [vault.address.toLowerCase(), i]));
  const [numeraires, narrowStart, narrowEnd, wideStart, wideEnd, rawCuratorClaimLogs, rawProtocolClaimLogs] = await Promise.all([
    fromApi.multiCall({ abi: abis.numeraire, calls: vaults.map((vault) => vault.calculator), permitFailure: true }),
    fromApi.multiCall({ abi: abis.getVaultState, calls: stateCalls, permitFailure: true }),
    toApi.multiCall({ abi: abis.getVaultState, calls: stateCalls, permitFailure: true }),
    fromApi.multiCall({ abi: abis.getVaultStateWide, calls: stateCalls, permitFailure: true }),
    toApi.multiCall({ abi: abis.getVaultStateWide, calls: stateCalls, permitFailure: true }),
    getLogs({ noTarget: true, eventAbi: abis.feesClaimed, onlyArgs: false }),
    getLogs({ noTarget: true, eventAbi: abis.protocolFeesClaimed, onlyArgs: false }),
  ]);
  const curatorClaimLogs: any[][] = vaults.map(() => []);
  const protocolClaimLogs: any[][] = vaults.map(() => []);
  for (const log of rawCuratorClaimLogs) {
    const i = vaultIndex.get(String(log.address).toLowerCase());
    if (i !== undefined) curatorClaimLogs[i].push(log.args);
  }
  for (const log of rawProtocolClaimLogs) {
    const i = vaultIndex.get(String(log.address).toLowerCase());
    if (i !== undefined) protocolClaimLogs[i].push(log.args);
  }

  vaults.forEach((vault, i) => {
    const wide = wideStart[i] && wideEnd[i];
    const start = wide ? wideStart[i] : narrowStart[i];
    const end = wide ? wideEnd[i] : narrowEnd[i];
    const numeraire = numeraires[i];
    if (!start || !end || !numeraire) return;

    const words = wide ? STATE_WORDS.wide : STATE_WORDS.narrow;
    const change = (word: number) => BigInt(end[word]) - BigInt(start[word]);

    // the unit price is net of unclaimed fees, and a paused vault's price is frozen
    const paused = Number(start[0]) || Number(end[0]);
    if (vault.totalSupply && vault.decimals && !paused) {
      const depositorYield = (BigInt(vault.totalSupply) * change(words.price)) / 10n ** BigInt(vault.decimals);
      dailyFees.add(numeraire, depositorYield, METRIC.ASSETS_YIELDS);
      dailySupplySideRevenue.add(numeraire, depositorYield, METRIC.ASSETS_YIELDS);
    }

    // a claim lowers the unclaimed balance, so it is added back
    const curatorFees = change(words.curatorFees) + sumClaims(curatorClaimLogs[i], 'fees');
    const protocolFees = change(words.protocolFees) + sumClaims(protocolClaimLogs[i], 'protocolEarnedFees');
    dailyFees.add(numeraire, curatorFees, METRIC.CURATORS_FEES);
    dailySupplySideRevenue.add(numeraire, curatorFees, METRIC.CURATORS_FEES);
    dailyFees.add(numeraire, protocolFees, METRIC.PROTOCOL_FEES);
    dailyRevenue.add(numeraire, protocolFees, METRIC.PROTOCOL_FEES);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Change in the value of depositors' shares.",
    [METRIC.CURATORS_FEES]:
      'Fees accrued to the curator. Each vault sets its own rate, from 0 to 100 bps a year of vault value and from 0 to 20 percent of gains.',
    [METRIC.PROTOCOL_FEES]:
      'Protocol fee accrued on vault value and on gains. No protocol fee is charged, so this is zero until Aera sets one.',
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]:
      'Protocol fee accrued on vault value and on gains. No protocol fee is charged, so this is zero until Aera sets one.',
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "Change in the value of depositors' shares.",
    [METRIC.CURATORS_FEES]: "Fees accrued to the curator and paid to that vault's fee recipient.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]:
      'Protocol fee accrued on vault value and on gains. No protocol fee is charged, so this is zero until Aera sets one.',
  },
};

const methodology = {
  Fees: "Yield on assets in Aera vaults: the change in what depositors' shares are worth, plus fees accrued to the curator and to the protocol.",
  Revenue: "The protocol's fee on Aera vaults. No protocol fee is charged, so this is zero until Aera sets one.",
  ProtocolRevenue: "The protocol's fee on Aera vaults. No protocol fee is charged, so this is zero until Aera sets one.",
  SupplySideRevenue:
    "The change in what depositors' shares are worth, plus fees accrued to the curator. Curator fees are set on each vault at 0 to 100 bps a year of vault value and 0 to 20 percent of gains.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.ETHEREUM]: { start: '2025-05-28' },
    [CHAIN.BASE]: { start: '2025-05-28' },
    [CHAIN.MORPH]: { start: '2026-06-26' },
    [CHAIN.ARBITRUM]: { start: '2025-09-13' },
  },
  allowNegativeValue: true, // share price can fall, so depositor yield can be negative
  methodology,
  breakdownMethodology,
};

export default adapter;
