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

// these mint the fee shares without a fee event; null: the oldest releases have no version(), and getRolesStorage() still throws for anything that is not a Lagoon vault
const MINT_ONLY_VERSIONS = [null, 'v0.2.1', 'v0.4.0', 'v0.5.0', 'v0.5.2'];
const FEE_TAKEN_VERSIONS = ['v0.6.0', 'v1.0.0'];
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

// Releases before v0.6.0 mint fee shares to the curator and Lagoon without a fee event.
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

async function readMintInputs(options: FetchOptions, vaults: Array<string>) {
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

// an emptied vault has no share price: convertToAssets falls back to its virtual share, so the vault is left out
async function readPricedVaults(options: FetchOptions, vaults: Array<string>) {
  const decimals = await options.toApi.multiCall({ abi: 'uint8:decimals', calls: vaults });
  const ones = decimals.map((d: any) => 10n ** BigInt(d));
  const suppliesBefore = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: vaults });
  const suppliesAfter = await options.toApi.multiCall({ abi: 'uint256:totalSupply', calls: vaults });
  const openingShares = vaults.map((vault, i) => ({ target: vault, params: [suppliesBefore[i]] }));
  const valuesBefore = await options.fromApi.multiCall({ abi: ABI.convertToAssets, calls: openingShares });
  const valuesAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: openingShares });
  const pricesAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: vaults.map((vault, i) => ({ target: vault, params: [ones[i].toString()] })) });

  return vaults.map((address, i) => ({
    address,
    one: ones[i],
    supplyBefore: BigInt(suppliesBefore[i]),
    supplyAfter: BigInt(suppliesAfter[i]),
    valueBefore: BigInt(valuesBefore[i]),
    valueAfter: BigInt(valuesAfter[i]),
    priceAfter: BigInt(pricesAfter[i]),
  })).filter(({ one, supplyBefore, supplyAfter }) => {
    const dust = one / 1000n; // 0.001 share
    return supplyBefore > dust && supplyAfter > dust;
  });
}

export async function getLagoonFeesByAddress(options: FetchOptions, addresses: Array<string>): Promise<Array<LagoonVaultFees>> {
  if (addresses.length === 0) return [];
  const priced = await readPricedVaults(options, addresses);
  const vaults = priced.map(({ address }) => address);
  const versions: Array<string | null> = await options.toApi.multiCall({ abi: 'string:version', calls: vaults, permitFailure: true });
  versions.forEach((version, i) => {
    if (![...MINT_ONLY_VERSIONS, ...FEE_TAKEN_VERSIONS].includes(version)) throw new Error(`Lagoon vault ${vaults[i]} runs unsupported version ${version}`);
  });
  const assets = await options.toApi.multiCall({ abi: 'address:asset', calls: vaults });
  const mintOnlyVaults = vaults.filter((_, i) => MINT_ONLY_VERSIONS.includes(versions[i]));
  const mintInputs = await readMintInputs(options, mintOnlyVaults);
  const feeTakenVaults = vaults.filter(vault => !mintOnlyVaults.includes(vault));
  const feeTakenLogs = feeTakenVaults.length ? await options.getLogs({ targets: feeTakenVaults, eventAbi: ABI.FeeTaken, flatten: false }) : [];

  return priced.map(({ address, one, supplyBefore, valueBefore, valueAfter, priceAfter }, i) => {
    const toAssets = (shares: bigint) => shares * priceAfter / one;
    const fees = mintInputs[address]
      ? feesFromMints(mintInputs[address], supplyBefore, one, toAssets)
      : feesFromFeeTaken(feeTakenLogs[feeTakenVaults.indexOf(address)], toAssets);
    return { asset: assets[i], depositorYield: valueAfter - valueBefore, ...fees };
  });
}

export async function getLagoonVaultFees(options: FetchOptions, vaults: Array<LagoonVault>): Promise<Array<LagoonVaultFees>> {
  // a vault initialized inside the window has no opening share price; a written-off vault stops counting before its NAV reset
  const live = vaults.filter(v => v.initializedAt < options.fromTimestamp && options.toTimestamp <= (v.writtenOffAt ?? Infinity));
  return getLagoonFeesByAddress(options, live.map(v => v.address));
}
