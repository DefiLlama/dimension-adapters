import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// flagship vaults, the Algo vaults they invest in charge no fees
const chainConfig: Record<string, { start: string, vaults: Array<{ address: string, initializedAt: number }> }> = {
  [CHAIN.ETHEREUM]: {
    start: '2025-09-30',
    vaults: [
      { address: '0x3c63f3ce75dc83735745cf4e86b63414d95ee355', initializedAt: 1759271171 }, // DAMMeth
      { address: '0x7ededf832b5c9d8afa8f7365936100581a6db756', initializedAt: 1785446495 }, // DAMMbtc
    ],
  },
  [CHAIN.ARBITRUM]: {
    start: '2025-08-12',
    vaults: [
      { address: '0xe5d6eb448ac5a762c1ebe8cd1692b9cd08025176', initializedAt: 1755004942 }, // DAMMstable
    ],
  },
};

const ABI = {
  version: 'string:version',
  convertToAssets: 'function convertToAssets(uint256 shares) view returns (uint256 assets)',
  feeRates: 'function feeRates() view returns (uint16 managementRate, uint16 performanceRate)',
  getRolesStorage: 'function getRolesStorage() view returns (address whitelistManager, address feeReceiver, address safe, address feeRegistry, address valuationManager)',
  protocolFeeReceiver: 'address:protocolFeeReceiver',
  FeeTaken: 'event FeeTaken(uint8 indexed feeType, uint256 shares, uint16 rate, uint40 contextId, uint256 managerShares, uint256 protocolShares)',
  Transfer: 'event Transfer(address indexed from, address indexed to, uint256 value)',
  HighWaterMarkUpdated: 'event HighWaterMarkUpdated(uint256 oldHighWaterMark, uint256 newHighWaterMark)',
};

const LAGOON_PROTOCOL_FEES = 'Lagoon Protocol Fees';
// Lagoon FeeType enum order
const FEE_TYPE_LABELS = [METRIC.MANAGEMENT_FEES, METRIC.PERFORMANCE_FEES, METRIC.DEPOSIT_WITHDRAW_FEES, METRIC.DEPOSIT_WITHDRAW_FEES];
const MANAGEMENT = 0;
const PERFORMANCE = 1;

interface VaultFees {
  feeAssets: Array<bigint>;
  managerAssets: Array<bigint>;
}

// v0.6.0 emits FeeTaken
function feesFromFeeTaken(logs: Array<any>, toAssets: (shares: bigint) => bigint): VaultFees {
  const fees: VaultFees = { feeAssets: [0n, 0n, 0n, 0n], managerAssets: [0n, 0n, 0n, 0n] };
  for (const log of logs) {
    const feeType = Number(log.feeType);
    if (!(feeType >= 0 && feeType < FEE_TYPE_LABELS.length)) throw new Error(`damm-capital: unknown Lagoon fee type ${log.feeType}`);
    fees.feeAssets[feeType] += toAssets(BigInt(log.shares));
    fees.managerAssets[feeType] += toAssets(BigInt(log.managerShares));
  }
  return fees;
}

// v0.5.0 mints fee shares without an event, performance part = rate / (1 - rate) * supply * high-water-mark increase
function feesFromMints(args: { mints: Array<any>, vault: string, feeReceivers: Set<string>, lagoonReceivers: Set<string>, marks: Array<any>, rates: any, supplyBefore: bigint, one: bigint, toAssets: (shares: bigint) => bigint }): VaultFees {
  const { mints, vault, feeReceivers, lagoonReceivers, marks, rates, supplyBefore, one, toAssets } = args;
  let managerShares = 0n;
  let lagoonShares = 0n;
  for (const { from, to, value } of mints) {
    if (from !== ADDRESSES.null) continue;
    const recipient = to.toLowerCase();
    if (feeReceivers.has(recipient)) managerShares += BigInt(value);
    else if (lagoonReceivers.has(recipient)) lagoonShares += BigInt(value);
    else if (recipient !== vault) throw new Error(`damm-capital: ${vault} minted shares to unknown recipient ${recipient}`);
  }
  const fees: VaultFees = { feeAssets: [0n, 0n, 0n, 0n], managerAssets: [0n, 0n, 0n, 0n] };
  const feeShares = managerShares + lagoonShares;
  if (feeShares === 0n) return fees;
  const totalAssets = toAssets(feeShares);
  const performanceRate = BigInt(rates.performanceRate);
  let performance = totalAssets;
  if (BigInt(rates.managementRate) > 0n) {
    performance = 0n;
    for (const { oldHighWaterMark, newHighWaterMark } of marks)
      performance += (BigInt(newHighWaterMark) - BigInt(oldHighWaterMark)) * supplyBefore * performanceRate / ((10000n - performanceRate) * one);
    // the mark is rounded to asset decimals
    if (performance > totalAssets) performance = totalAssets;
  }
  fees.feeAssets[PERFORMANCE] = performance;
  fees.feeAssets[MANAGEMENT] = totalAssets - performance;
  fees.managerAssets[PERFORMANCE] = performance * managerShares / feeShares;
  fees.managerAssets[MANAGEMENT] = fees.feeAssets[MANAGEMENT] * managerShares / feeShares;
  return fees;
}

// receivers are read at both window edges to match a change inside the window
async function readLegacy(options: FetchOptions, legacy: Array<string>) {
  if (legacy.length === 0) return null;
  const rolesBefore = await options.fromApi.multiCall({ abi: ABI.getRolesStorage, calls: legacy });
  const rolesAfter = await options.toApi.multiCall({ abi: ABI.getRolesStorage, calls: legacy });
  const lagoonBefore = await options.fromApi.multiCall({ abi: ABI.protocolFeeReceiver, calls: rolesBefore.map((r: any) => r.feeRegistry) });
  const lagoonAfter = await options.toApi.multiCall({ abi: ABI.protocolFeeReceiver, calls: rolesAfter.map((r: any) => r.feeRegistry) });
  const rates = await options.toApi.multiCall({ abi: ABI.feeRates, calls: legacy });
  const mintLogs = await options.getLogs({ targets: legacy, eventAbi: ABI.Transfer, flatten: false });
  const markLogs = await options.getLogs({ targets: legacy, eventAbi: ABI.HighWaterMarkUpdated, flatten: false });
  return legacy.map((vault, j) => ({
    mints: mintLogs[j], vault: vault.toLowerCase(), marks: markLogs[j], rates: rates[j],
    feeReceivers: new Set([rolesBefore[j].feeReceiver.toLowerCase(), rolesAfter[j].feeReceiver.toLowerCase()]),
    lagoonReceivers: new Set([lagoonBefore[j].toLowerCase(), lagoonAfter[j].toLowerCase()]),
  }));
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // a vault initialized inside the window has no opening share price
  const live = chainConfig[options.chain].vaults.filter(v => v.initializedAt < options.fromTimestamp).map(v => v.address);
  if (live.length === 0) return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };

  const versions: Array<string> = await options.toApi.multiCall({ abi: ABI.version, calls: live });
  versions.forEach((version, i) => {
    if (version !== 'v0.5.0' && version !== 'v0.6.0') throw new Error(`damm-capital: ${live[i]} runs unsupported Lagoon ${version}`);
  });
  const legacy = live.filter((_, i) => versions[i] === 'v0.5.0');
  const assets = await options.toApi.multiCall({ abi: 'address:asset', calls: live });
  const decimals = await options.toApi.multiCall({ abi: 'uint8:decimals', calls: live });
  const supplies = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: live });
  const supplyCalls = live.map((vault, i) => ({ target: vault, params: [supplies[i]] }));
  const assetsBefore = await options.fromApi.multiCall({ abi: ABI.convertToAssets, calls: supplyCalls });
  const assetsAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: supplyCalls });
  const pricesAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: live.map((vault, i) => ({ target: vault, params: [(10n ** BigInt(decimals[i])).toString()] })) });
  const feeTakenLogs = await options.getLogs({ targets: live, eventAbi: ABI.FeeTaken, flatten: false });
  const legacyInputs = await readLegacy(options, legacy);

  for (let i = 0; i < live.length; i++) {
    const one = 10n ** BigInt(decimals[i]);
    const priceAfter = BigInt(pricesAfter[i]);
    const toAssets = (shares: bigint) => shares * priceAfter / one;
    const j = legacy.indexOf(live[i]);
    const fees = j === -1 ? feesFromFeeTaken(feeTakenLogs[i], toAssets) : feesFromMints({ ...legacyInputs![j], supplyBefore: BigInt(supplies[i]), one, toAssets });

    // depositor yield after all fees
    const depositorYield = BigInt(assetsAfter[i]) - BigInt(assetsBefore[i]);
    dailyFees.add(assets[i], depositorYield, METRIC.ASSETS_YIELDS);
    dailySupplySideRevenue.add(assets[i], depositorYield, METRIC.ASSETS_YIELDS);
    let lagoonAssets = 0n;
    for (let feeType = 0; feeType < FEE_TYPE_LABELS.length; feeType++) {
      if (fees.feeAssets[feeType] === 0n) continue;
      // the performance fee is part of the vault yield
      dailyFees.add(assets[i], fees.feeAssets[feeType], feeType === PERFORMANCE ? METRIC.ASSETS_YIELDS : FEE_TYPE_LABELS[feeType]);
      dailyRevenue.add(assets[i], fees.managerAssets[feeType], FEE_TYPE_LABELS[feeType]);
      lagoonAssets += fees.feeAssets[feeType] - fees.managerAssets[feeType];
    }
    if (lagoonAssets > 0n) dailySupplySideRevenue.add(assets[i], lagoonAssets, LAGOON_PROTOCOL_FEES);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
}

const methodology = {
  Fees: "Total yield earned by DAMM Capital's Lagoon funds at each NAV settlement (the change in depositors' share value plus the performance fee), plus the management fee. NAV losses reduce it.",
  Revenue: "Performance and management fees minted as vault shares to DAMM Capital's fee receiver, after Lagoon's protocol share.",
  ProtocolRevenue: "Performance and management fees minted as vault shares to DAMM Capital's fee receiver, after Lagoon's protocol share.",
  SupplySideRevenue: "Yield credited to fund depositors through the share price after all fees, plus Lagoon's protocol share of the fees.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: 'Fund strategy returns at each NAV settlement, before the performance fee (currently 15% of gains above the high-water mark on DAMMeth and DAMMbtc, 17.5% on DAMMstable). Negative when the NAV falls.',
    [METRIC.MANAGEMENT_FEES]: 'Annual management fee charged on fund assets and minted as vault shares at settlement (currently 0.25% on DAMMstable, 0% on DAMMeth and DAMMbtc).',
    [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Entry and exit fees charged on deposits and redemptions, minted as vault shares (currently 0%).',
  },
  Revenue: {
    [METRIC.PERFORMANCE_FEES]: "DAMM Capital's share of the performance fee.",
    [METRIC.MANAGEMENT_FEES]: "DAMM Capital's share of the management fee.",
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "DAMM Capital's share of the entry and exit fees.",
  },
  ProtocolRevenue: {
    [METRIC.PERFORMANCE_FEES]: "DAMM Capital's share of the performance fee, minted to its fee receiver.",
    [METRIC.MANAGEMENT_FEES]: "DAMM Capital's share of the management fee, minted to its fee receiver.",
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "DAMM Capital's share of the entry and exit fees, minted to its fee receiver.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: 'Yield credited to depositors through the fund share price after all fees. Negative when the NAV falls.',
    [LAGOON_PROTOCOL_FEES]: "Lagoon's protocol share of the fees (currently 7.5%), minted to Lagoon's fee receiver.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // a NAV loss at settlement is negative yield
  allowNegativeValue: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
