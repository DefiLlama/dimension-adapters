import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "./coreAssets.json";
import { METRIC } from "./metrics";

export interface LagoonVault {
  address: string;
  initializedAt: number;
}

export interface LagoonCuratorConfig {
  curator: string;
  chainConfig: Record<string, { start: string, vaults: Array<LagoonVault> }>;
  // current rates, shown in the methodology
  rates: { performance: string, management: string, entryExit: string, lagoon: string };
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
const LAGOON_PROTOCOL_FEES = 'Lagoon Protocol Fees';
// Lagoon FeeType order: management, performance, entry, exit
const FEE_TYPE_LABELS = [METRIC.MANAGEMENT_FEES, METRIC.PERFORMANCE_FEES, METRIC.DEPOSIT_WITHDRAW_FEES, METRIC.DEPOSIT_WITHDRAW_FEES];
const MANAGEMENT = 0;
const PERFORMANCE = 1;

// fee assets per Lagoon FeeType: all minted shares, and the curator's part
interface VaultFees {
  total: Array<bigint>;
  curator: Array<bigint>;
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

// v0.5.0 mints fee shares to the curator and Lagoon without a fee event.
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

export function lagoonCuratorAdapter({ curator, chainConfig, rates }: LagoonCuratorConfig): SimpleAdapter {
  async function fetch(options: FetchOptions): Promise<FetchResultV2> {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    // a vault initialized inside the window has no opening share price
    const live = chainConfig[options.chain].vaults.filter(v => v.initializedAt < options.fromTimestamp).map(v => v.address);
    if (live.length > 0) {
      const versions: Array<string> = await options.toApi.multiCall({ abi: 'string:version', calls: live });
      versions.forEach((version, i) => {
        if (version !== V5 && version !== V6) throw new Error(`${curator}: ${live[i]} runs unsupported Lagoon ${version}`);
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
      const v5Inputs = await readV5Inputs(options, live.filter((_, i) => versions[i] === V5));

      live.forEach((vault, i) => {
        const one = 10n ** BigInt(decimals[i]);
        const toAssets = (shares: bigint) => shares * BigInt(pricesAfter[i]) / one;
        const fees = versions[i] === V6
          ? feesFromFeeTaken(feeTakenLogs[v6Vaults.indexOf(vault)], toAssets)
          : feesFromMints(v5Inputs[vault], BigInt(supplies[i]), one, toAssets);

        // value change of the opening shares = depositor yield after all fees
        const depositorYield = BigInt(assetsAfter[i]) - BigInt(assetsBefore[i]);
        dailyFees.add(assets[i], depositorYield, METRIC.ASSETS_YIELDS);
        dailySupplySideRevenue.add(assets[i], depositorYield, METRIC.ASSETS_YIELDS);
        fees.total.forEach((total, feeType) => {
          if (total === 0n) return;
          // the performance fee is taken out of the vault yield
          dailyFees.add(assets[i], total, feeType === PERFORMANCE ? METRIC.ASSETS_YIELDS : FEE_TYPE_LABELS[feeType]);
          dailyRevenue.add(assets[i], fees.curator[feeType], FEE_TYPE_LABELS[feeType]);
          dailySupplySideRevenue.add(assets[i], total - fees.curator[feeType], LAGOON_PROTOCOL_FEES);
        });
      });
    }

    return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
  }

  const methodology = {
    Fees: `Total yield earned by the Lagoon vaults curated by ${curator} at each NAV settlement (the change in depositors' share value plus the performance fee), plus management, entry and exit fees. NAV losses reduce it.`,
    Revenue: `Performance, management, entry and exit fees minted as vault shares to ${curator}'s fee receiver, after Lagoon's protocol share.`,
    ProtocolRevenue: `Performance, management, entry and exit fees minted as vault shares to ${curator}'s fee receiver, after Lagoon's protocol share.`,
    SupplySideRevenue: "Yield credited to vault depositors through the share price after all fees, plus Lagoon's protocol share of the fees.",
  };

  const breakdownMethodology = {
    Fees: {
      [METRIC.ASSETS_YIELDS]: `Vault strategy returns at each NAV settlement, before the performance fee (currently ${rates.performance} of gains above the high-water mark). Negative when the NAV falls.`,
      [METRIC.MANAGEMENT_FEES]: `Annual management fee charged on vault assets, minted as vault shares at settlement (currently ${rates.management}).`,
      [METRIC.DEPOSIT_WITHDRAW_FEES]: `Entry and exit fees charged on deposits and redemptions, minted as vault shares (currently ${rates.entryExit}).`,
    },
    Revenue: {
      [METRIC.PERFORMANCE_FEES]: `${curator}'s share of the performance fee.`,
      [METRIC.MANAGEMENT_FEES]: `${curator}'s share of the management fee.`,
      [METRIC.DEPOSIT_WITHDRAW_FEES]: `${curator}'s share of the entry and exit fees.`,
    },
    ProtocolRevenue: {
      [METRIC.PERFORMANCE_FEES]: `${curator}'s share of the performance fee, minted to its fee receiver.`,
      [METRIC.MANAGEMENT_FEES]: `${curator}'s share of the management fee, minted to its fee receiver.`,
      [METRIC.DEPOSIT_WITHDRAW_FEES]: `${curator}'s share of the entry and exit fees, minted to its fee receiver.`,
    },
    SupplySideRevenue: {
      [METRIC.ASSETS_YIELDS]: 'Yield credited to depositors through the vault share price after all fees. Negative when the NAV falls.',
      [LAGOON_PROTOCOL_FEES]: `Lagoon's protocol share of the fees (currently ${rates.lagoon}), minted to Lagoon's fee receiver.`,
    },
  };

  return {
    version: 2,
    pullHourly: true,
    // a NAV loss at settlement is negative yield
    allowNegativeValue: true,
    fetch,
    adapter: chainConfig,
    methodology,
    breakdownMethodology,
  };
}
