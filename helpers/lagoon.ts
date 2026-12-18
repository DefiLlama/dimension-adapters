import { FetchOptions } from "../adapters/types";
import ADDRESSES from "./coreAssets.json";

export interface LagoonVault {
  address: string;
  initializedAt: number;
  writtenOffAt?: number;
}

const ABI = {
  convertToAssets: 'function convertToAssets(uint256 shares) view returns (uint256 assets)',
  feeRates: 'function feeRates() view returns (uint16 managementRate, uint16 performanceRate)',
  getRolesStorage: 'function getRolesStorage() view returns (address whitelistManager, address feeReceiver, address safe, address feeRegistry, address valuationManager)',
  FeeTaken: 'event FeeTaken(uint8 indexed feeType, uint256 shares, uint16 rate, uint40 contextId, uint256 managerShares, uint256 protocolShares)',
  Transfer: 'event Transfer(address indexed from, address indexed to, uint256 value)',
  HighWaterMarkUpdated: 'event HighWaterMarkUpdated(uint256 oldHighWaterMark, uint256 newHighWaterMark)',
};

const V5 = 'v0.5.0';
const V6 = 'v0.6.0';
// Lagoon FeeType order: management, performance, entry, exit
const MANAGEMENT = 0;
const PERFORMANCE = 1;

// fee assets per Lagoon FeeType: all minted shares, and the curator's part
interface VaultFees {
  total: Array<bigint>;
  curator: Array<bigint>;
}

export interface LagoonVaultFees extends VaultFees {
  asset: string;
  // value change of the opening shares = depositor yield after all fees
  depositorYield: bigint;
}

const emptyFees = (): VaultFees => ({ total: [0n, 0n, 0n, 0n], curator: [0n, 0n, 0n, 0n] });

function feesFromFeeTaken(logs: Array<any>, toAssets: (shares: bigint) => bigint): VaultFees {
  const fees = emptyFees();
  for (const { feeType, shares, managerShares } of logs) {
    fees.total[Number(feeType)] += toAssets(BigInt(shares));
    fees.curator[Number(feeType)] += toAssets(BigInt(managerShares));
  }
  return fees;
}

// v0.5.0 and earlier releases mint fee shares to the curator and Lagoon without a fee event.
// Performance part = rate / (1 - rate) * supply * high-water-mark increase, the rest is the management fee.
function feesFromMints(vault: any, supplyBefore: bigint, one: bigint, toAssets: (shares: bigint) => bigint): VaultFees {
  let curatorShares = 0n;
  let lagoonShares = 0n;
  for (const { from, to, value } of vault.transfers) {
    if (from !== ADDRESSES.null) continue;
    if (to.toLowerCase() === vault.curatorReceiver) curatorShares += BigInt(value);
    else if (to.toLowerCase() === vault.lagoonReceiver) lagoonShares += BigInt(value);
  }
  const fees = emptyFees();
  const feeShares = curatorShares + lagoonShares;
  if (feeShares === 0n) return fees;

  const total = toAssets(feeShares);
  const performanceRate = BigInt(vault.rates.performanceRate);
  let performance = total;
  if (BigInt(vault.rates.managementRate) > 0n) {
    performance = 0n;
    for (const { oldHighWaterMark, newHighWaterMark } of vault.marks)
      performance += (BigInt(newHighWaterMark) - BigInt(oldHighWaterMark)) * supplyBefore * performanceRate / ((10000n - performanceRate) * one);
    // the mark is rounded to asset decimals
    if (performance > total) performance = total;
  }
  fees.total[PERFORMANCE] = performance;
  fees.total[MANAGEMENT] = total - performance;
  fees.curator[PERFORMANCE] = performance * curatorShares / feeShares;
  fees.curator[MANAGEMENT] = (total - performance) * curatorShares / feeShares;
  return fees;
}

async function readV5Inputs(options: FetchOptions, vaults: Array<string>) {
  if (vaults.length === 0) return {};
  const roles = await options.toApi.multiCall({ abi: ABI.getRolesStorage, calls: vaults });
  const lagoonReceivers = await options.toApi.multiCall({ abi: 'address:protocolFeeReceiver', calls: roles.map((r: any) => r.feeRegistry) });
  const rates = await options.toApi.multiCall({ abi: ABI.feeRates, calls: vaults });
  const transfers = await options.getLogs({ targets: vaults, eventAbi: ABI.Transfer, flatten: false });
  const marks = await options.getLogs({ targets: vaults, eventAbi: ABI.HighWaterMarkUpdated, flatten: false });
  const inputs: Record<string, any> = {};
  vaults.forEach((vault, i) => {
    inputs[vault] = {
      transfers: transfers[i], marks: marks[i], rates: rates[i],
      curatorReceiver: roles[i].feeReceiver.toLowerCase(),
      lagoonReceiver: lagoonReceivers[i].toLowerCase(),
    };
  });
  return inputs;
}

export async function getLagoonVaultFees(options: FetchOptions, vaults: Array<LagoonVault>): Promise<Array<LagoonVaultFees>> {
  // a vault initialized inside the window has no opening share price; a written-off vault stops counting before its NAV reset
  const live = vaults
    .filter(v => v.initializedAt < options.fromTimestamp && options.toTimestamp <= (v.writtenOffAt ?? Infinity))
    .map(v => v.address);
  if (live.length === 0) return [];

  // null: a release before v0.5.0, read like v0.5.0; getRolesStorage() still throws for anything that is not a Lagoon vault
  const versions: Array<string | null> = await options.toApi.multiCall({ abi: 'string:version', calls: live, permitFailure: true });
  versions.forEach((version, i) => {
    if (![null, V5, V6].includes(version)) throw new Error(`Lagoon vault ${live[i]} runs unsupported version ${version}`);
  });
  const assets = await options.toApi.multiCall({ abi: 'address:asset', calls: live });
  const decimals = await options.toApi.multiCall({ abi: 'uint8:decimals', calls: live });
  const supplies = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: live });
  const supplyCalls = live.map((vault, i) => ({ target: vault, params: [supplies[i]] }));
  const assetsBefore = await options.fromApi.multiCall({ abi: ABI.convertToAssets, calls: supplyCalls });
  const assetsAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: supplyCalls });
  const pricesAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: live.map((vault, i) => ({ target: vault, params: [(10n ** BigInt(decimals[i])).toString()] })) });
  const v6Vaults = live.filter((_, i) => versions[i] === V6);
  const feeTakenLogs = v6Vaults.length ? await options.getLogs({ targets: v6Vaults, eventAbi: ABI.FeeTaken, flatten: false }) : [];
  const v5Inputs = await readV5Inputs(options, live.filter((_, i) => versions[i] !== V6));

  return live.map((vault, i) => {
    const one = 10n ** BigInt(decimals[i]);
    const toAssets = (shares: bigint) => shares * BigInt(pricesAfter[i]) / one;
    const fees = versions[i] === V6
      ? feesFromFeeTaken(feeTakenLogs[v6Vaults.indexOf(vault)], toAssets)
      : feesFromMints(v5Inputs[vault], BigInt(supplies[i]), one, toAssets);
    return { asset: assets[i], depositorYield: BigInt(assetsAfter[i]) - BigInt(assetsBefore[i]), ...fees };
  });
}
