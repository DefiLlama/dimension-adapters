import type { FetchOptions } from "../adapters/types";

const PERFORMANCE_FEE_EVENT = "event PerformanceFeeSkimmed(uint256 totalFee, uint256 superformFee)";
const HWMPPS_UPDATE_EVENT = "event HWMPPSUpdated(uint256 newHwmPps, uint256 previousPps, uint256 profit, uint256 feeCollected)";
export const GET_VAULT_INFO_ABI = "function getVaultInfo() view returns (address vault, address asset, uint8 vaultDecimals)";

export async function getSuperVaultSkims(options: FetchOptions, strategies: string[]) {
  if (!strategies.length) return [];
  const logs = await options.getLogs({ targets: strategies, eventAbi: PERFORMANCE_FEE_EVENT, onlyArgs: false });
  return logs.map(log => {
    const totalFee = BigInt(log.args.totalFee);
    const superformFee = BigInt(log.args.superformFee);
    return {
      strategy: log.address.toLowerCase() as string,
      blockNumber: Number(log.blockNumber),
      totalFee, superformFee, curatorFee: totalFee - superformFee,
    };
  });
}

export async function getSuperVaultYieldUpdates(options: FetchOptions, strategies: string[]) {
  if (!strategies.length) return [];
  const logs = await options.getLogs({
    targets: strategies,
    eventAbi: HWMPPS_UPDATE_EVENT,
    onlyArgs: false,
  });
  const updates = [];
  for (const log of logs) {
    const fee = BigInt(log.args.feeCollected);
    if (!fee) continue; // Fee configuration changes can reset the high-water mark without a skim.
    const profit = BigInt(log.args.profit);
    updates.push({
      strategy: log.address.toLowerCase() as string,
      blockNumber: Number(log.blockNumber),
      profit, depositorYield: profit - fee,
    });
  }
  return updates;
}

export interface SuperVaultCurator {
  vault: string;
  startBlock: number;
  endBlock?: number; // Exclusive.
}

export async function getSuperVaultCuratorFees(options: FetchOptions, vaultConfigs: SuperVaultCurator[]) {
  if (!vaultConfigs.length) return [];
  const [from, to] = await Promise.all([options.getFromBlock(), options.getToBlock()]);
  if (!from || !to) throw new Error(`superform: could not resolve blocks for ${options.chain}`);
  const byVault: Record<string, SuperVaultCurator[]> = {};
  for (const vaultConfig of vaultConfigs) {
    if (vaultConfig.startBlock > to || (vaultConfig.endBlock !== undefined && vaultConfig.endBlock <= from)) continue;
    (byVault[vaultConfig.vault.toLowerCase()] ??= []).push(vaultConfig);
  }

  const vaults = Object.keys(byVault);
  if (!vaults.length) return [];
  const strategies: string[] = await options.toApi.multiCall({ abi: "address:strategy", calls: vaults });
  const windows = new Map(strategies.map((strategy, i) => [strategy.toLowerCase(), byVault[vaults[i]]]));
  const isInBlockRange = (event: { strategy: string; blockNumber: number }) =>
    windows.get(event.strategy)?.some(({ startBlock, endBlock }) =>
      event.blockNumber >= startBlock && (endBlock === undefined || event.blockNumber < endBlock));

  const skims = (await getSuperVaultSkims(options, [...windows.keys()])).filter(isInBlockRange);
  const skimmedStrategies = [...new Set(skims.map(skim => skim.strategy))];
  if (!skimmedStrategies.length) return [];
  const [info, updates] = await Promise.all([
    options.toApi.multiCall({ abi: GET_VAULT_INFO_ABI, calls: skimmedStrategies }),
    getSuperVaultYieldUpdates(options, skimmedStrategies),
  ]);
  const totals = new Map(skimmedStrategies.map((strategy, i) => [strategy, {
    asset: info[i].asset as string, profit: 0n, depositorYield: 0n, curatorFee: 0n, superformFee: 0n,
  }]));
  for (const skim of skims) {
    const total = totals.get(skim.strategy)!;
    total.curatorFee += skim.curatorFee;
    total.superformFee += skim.superformFee;
  }
  for (const update of updates) {
    if (!isInBlockRange(update)) continue;
    const total = totals.get(update.strategy)!;
    total.profit += update.profit;
    total.depositorYield += update.depositorYield;
  }
  for (const [strategy, total] of totals) {
    if (total.profit - total.depositorYield !== total.curatorFee + total.superformFee) {
      throw new Error(`superform: skim fees do not match high-water mark updates for ${strategy}`);
    }
  }
  return [...totals.values()];
}
