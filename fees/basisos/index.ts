import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPositionedLogArgs } from "../../helpers/logs";
import { METRIC } from "../../helpers/metrics";

/**
 * Address of the BasisOS Data Provider contract that stores vault addresses
 */
const DATA_PROVIDER_ADDRESS = '0xDD5C8aB2E9F113b397ff2b8528C649bAEf24dF97';

/**
 * Block number limit for historical VaultState search.
 */
const VAULT_STATE_BLOCK_LIMIT = 330229681;

/**
 * Fetches daily fees and revenue for BasisOS vaults
 * @param options - SDK options containing API access and helper functions
 * @returns Object containing daily fees and revenue with breakdown by fee type
 */
const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  // Get list of all vaults from data provider
  const vaults: string[] = await options.api.call({
    target: DATA_PROVIDER_ADDRESS,
    abi: 'function getAllVaults() external view returns (address[])',
  });
  const vaultSet = new Set(vaults.map((v) => v.toLowerCase()));
  if (!vaultSet.size) return { dailyFees, dailyRevenue };

  const [fromBlock, toBlock] = await Promise.all([options.getFromBlock(), options.getToBlock()]);

  // Scan both unique fee events once across the chain, filtered to BasisOS vaults
  const [rawMgmtLogs, rawPerfLogs] = await Promise.all([
    options.getLogs({
      noTarget: true,
      eventAbi: "event ManagementFeeCollected(address indexed feeRecipient, uint256 indexed feeShares)",
      fromBlock,
      toBlock,
      onlyArgs: false,
      allowParseFailure: true, // other contracts' same-topic logs with a different layout must not fail the scan
    }),
    options.getLogs({
      noTarget: true,
      eventAbi: "event PerformanceFeeCollected(address indexed feeRecipient, uint256 indexed feeShares)",
      fromBlock,
      toBlock,
      onlyArgs: false,
      allowParseFailure: true,
    }),
  ]);

  const mgmtByVault = new Map<string, number>();
  const perfByVault = new Map<string, number>();
  const activeVaultSet = new Set<string>();

  for (const log of rawMgmtLogs) {
    const v = String(log.address).toLowerCase();
    if (!vaultSet.has(v)) continue;
    activeVaultSet.add(v);
    mgmtByVault.set(v, (mgmtByVault.get(v) ?? 0) + Number(log.args.feeShares));
  }
  for (const log of rawPerfLogs) {
    const v = String(log.address).toLowerCase();
    if (!vaultSet.has(v)) continue;
    activeVaultSet.add(v);
    perfByVault.set(v, (perfByVault.get(v) ?? 0) + Number(log.args.feeShares));
  }

  const activeVaults = Array.from(activeVaultSet);
  if (!activeVaults.length) return { dailyFees, dailyRevenue };

  const [assetAddresses, rawVaultStates] = await Promise.all([
    options.api.multiCall({ abi: 'function asset() view returns (address)', calls: activeVaults, permitFailure: true }),
    options.getLogs({
      targets: activeVaults,
      eventAbi: "event VaultState(uint256 indexed totalAssets, uint256 indexed totalSupply)",
      fromBlock,
      toBlock,
      flatten: false,
      onlyArgs: false,
    }),
  ]);

  for (let i = 0; i < activeVaults.length; i++) {
    const vault = activeVaults[i];
    const assetAddress = assetAddresses[i];
    if (!assetAddress) continue; // asset() failed: skip only this vault
    const managementFeeShares = mgmtByVault.get(vault) ?? 0;
    const performanceFeeShares = perfByVault.get(vault) ?? 0;
    const sortedStates = (rawVaultStates[i] ?? []).sort((a: any, b: any) => Number(a.blockNumber) - Number(b.blockNumber));

    let sharePrice: number | undefined;

    if (sortedStates.length > 1) {
      const totalSharePrice = sortedStates.reduce((sum: number, state: any) => {
        const sp = Number(state.args.totalAssets) / Number(state.args.totalSupply);
        return sum + sp;
      }, 0);
      sharePrice = totalSharePrice / sortedStates.length;
    } else if (sortedStates.length === 1) {
      const state: any = sortedStates[0].args;
      sharePrice = Number(state.totalAssets) / Number(state.totalSupply);
    } else {
      let currentBlock = fromBlock;
      let latestState = null;

      while (!latestState && currentBlock > VAULT_STATE_BLOCK_LIMIT) {
        const previousStates = await getPositionedLogArgs(options, {
          target: vault,
          eventAbi: "event VaultState(uint256 indexed totalAssets, uint256 indexed totalSupply)",
          fromBlock: Math.max(VAULT_STATE_BLOCK_LIMIT, currentBlock - 50000),
          toBlock: currentBlock
        }) || [];

        if (previousStates.length > 0) {
          latestState = previousStates
            .sort((a, b) => b.blockNumber - a.blockNumber)[0];
        }

        currentBlock -= 50000;
      }

      if (latestState) {
        const state: any = latestState;
        sharePrice = Number(state.totalAssets) / Number(state.totalSupply);
      }
    }

    if (sharePrice !== undefined) {
      const managementFeeInAssets = managementFeeShares * sharePrice;
      const performanceFeeInAssets = performanceFeeShares * sharePrice;

      dailyFees.add(assetAddress, managementFeeInAssets, METRIC.MANAGEMENT_FEES);
      dailyRevenue.add(assetAddress, managementFeeInAssets, METRIC.MANAGEMENT_FEES);

      dailyFees.add(assetAddress, performanceFeeInAssets, METRIC.PERFORMANCE_FEES);
      dailyRevenue.add(assetAddress, performanceFeeInAssets, METRIC.PERFORMANCE_FEES);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
  };
};

const methodology = {
  Fees: "Sum of management and performance fees collected from all vaults",
  Revenue: "Sum of management and performance fees collected from all vaults",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.MANAGEMENT_FEES]: "Management fees calculated as a percentage of total assets under management, collected periodically",
    [METRIC.PERFORMANCE_FEES]: "Performance fees calculated as a percentage of profits earned by the vault strategy",
  },
  Revenue: {
    [METRIC.MANAGEMENT_FEES]: "Management fees collected from all vaults",
    [METRIC.PERFORMANCE_FEES]: "Performance fees collected from all vaults",
  },
};

/**
 * BasisOS adapter configuration
 */
const adapter: Adapter = {
  version: 2,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: '2024-04-26',
  pullHourly: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
