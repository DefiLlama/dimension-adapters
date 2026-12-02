import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const VAULTS = [
  { address: '0x2746f31096f23670Caf4043f8b30D8D02405a257', initializedAt: 1780775831 }, // rcETH
  { address: '0xF02030AB0d7385CE4CC2f7F64b7B44430fB44c89', initializedAt: 1782503831 }, // sigmaUSDC
  { address: '0x8595f5eE036e1F7C4f3ca66327Ba5f38C21cb7Fb', initializedAt: 1793026523 }, // sigmaLPP
];

// only Lagoon v0.6.0 emits FeeTaken
const SUPPORTED_VERSION = 'v0.6.0';

const ABI = {
  version: 'string:version',
  convertToAssets: 'function convertToAssets(uint256 shares) view returns (uint256 assets)',
  FeeTaken: 'event FeeTaken(uint8 indexed feeType, uint256 shares, uint16 rate, uint40 contextId, uint256 managerShares, uint256 protocolShares)',
};

const LAGOON_PROTOCOL_FEES = 'Lagoon Protocol Fees';

// Lagoon FeeType: Management, Performance, Entry, Exit
const FEE_TYPE_LABELS = [METRIC.MANAGEMENT_FEES, METRIC.PERFORMANCE_FEES, METRIC.DEPOSIT_WITHDRAW_FEES, METRIC.DEPOSIT_WITHDRAW_FEES];

interface VaultFees {
  managerShares: Array<bigint>;
  feeShares: Array<bigint>; // manager plus protocol
  protocolShares: bigint;
}

function sumFeeShares(logs: Array<any>): VaultFees {
  const fees: VaultFees = { managerShares: [0n, 0n, 0n, 0n], feeShares: [0n, 0n, 0n, 0n], protocolShares: 0n };
  for (const log of logs) {
    const feeType = Number(log.feeType);
    if (!(feeType >= 0 && feeType < FEE_TYPE_LABELS.length)) throw new Error(`sigma-labs: unknown Lagoon fee type ${log.feeType}`);
    fees.managerShares[feeType] += BigInt(log.managerShares);
    fees.feeShares[feeType] += BigInt(log.shares);
    fees.protocolShares += BigInt(log.protocolShares);
  }
  return fees;
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // vaults initialized inside the window have no opening price
  const live = VAULTS.filter(v => v.initializedAt < options.fromTimestamp).map(v => v.address);
  if (live.length > 0) {
    const versions = await options.toApi.multiCall({ abi: ABI.version, calls: live });
    versions.forEach((version: string, i: number) => {
      if (version !== SUPPORTED_VERSION) throw new Error(`sigma-labs: ${live[i]} runs Lagoon ${version}, only ${SUPPORTED_VERSION} emits FeeTaken`);
    });
    const assets = await options.toApi.multiCall({ abi: 'address:asset', calls: live });
    const decimals = await options.toApi.multiCall({ abi: 'uint8:decimals', calls: live });
    const supplies = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: live });
    const supplyCalls = live.map((vault, i) => ({ target: vault, params: [supplies[i]] }));
    const assetsBefore = await options.fromApi.multiCall({ abi: ABI.convertToAssets, calls: supplyCalls });
    const assetsAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: supplyCalls });
    const pricesAfter = await options.toApi.multiCall({ abi: ABI.convertToAssets, calls: live.map((vault, i) => ({ target: vault, params: [(10n ** BigInt(decimals[i])).toString()] })) });
    const feeLogs = await options.getLogs({ targets: live, eventAbi: ABI.FeeTaken, flatten: false });

    for (let i = 0; i < live.length; i++) {
      const one = 10n ** BigInt(decimals[i]);
      const priceAfter = BigInt(pricesAfter[i]);
      const toAssets = (shares: bigint) => shares * priceAfter / one;

      // value change of the opening shares = depositor yield after fees
      const depositorYield = BigInt(assetsAfter[i]) - BigInt(assetsBefore[i]);
      dailyFees.add(assets[i], depositorYield, METRIC.ASSETS_YIELDS);
      dailySupplySideRevenue.add(assets[i], depositorYield, METRIC.ASSETS_YIELDS);

      const fees = sumFeeShares(feeLogs[i]);
      for (let feeType = 0; feeType < FEE_TYPE_LABELS.length; feeType++) {
        if (fees.feeShares[feeType] === 0n) continue;
        // the performance fee comes out of yield, the others on top
        dailyFees.add(assets[i], toAssets(fees.feeShares[feeType]), feeType === 1 ? METRIC.ASSETS_YIELDS : FEE_TYPE_LABELS[feeType]);
        dailyRevenue.add(assets[i], toAssets(fees.managerShares[feeType]), FEE_TYPE_LABELS[feeType]);
      }
      if (fees.protocolShares > 0n) dailySupplySideRevenue.add(assets[i], toAssets(fees.protocolShares), LAGOON_PROTOCOL_FEES);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
}

const methodology = {
  Fees: "Total yield earned by the Lagoon vaults curated by σ-Labs at each NAV settlement (the change in depositors' share value plus the performance fee), plus any management, entry or exit fees. NAV losses reduce it.",
  Revenue: "Fees minted as vault shares to σ-Labs' fee receiver, after Lagoon's protocol share.",
  ProtocolRevenue: "Fees minted as vault shares to σ-Labs' fee receiver, after Lagoon's protocol share.",
  SupplySideRevenue: "Yield credited to vault depositors through the share price after all fees, plus Lagoon's protocol share of the fees.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: 'Vault strategy returns at each NAV settlement, before the performance fee (currently 10% of gains above the high-water mark). Negative when the NAV falls.',
    [METRIC.MANAGEMENT_FEES]: 'Annual management fee charged on vault assets, minted as vault shares at settlement (currently 0%).',
    [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Entry and exit fees charged on deposits and redemptions, minted as vault shares (currently 0%).',
  },
  Revenue: {
    [METRIC.PERFORMANCE_FEES]: "σ-Labs' share of the performance fee.",
    [METRIC.MANAGEMENT_FEES]: "σ-Labs' share of the management fee.",
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "σ-Labs' share of the entry and exit fees.",
  },
  ProtocolRevenue: {
    [METRIC.PERFORMANCE_FEES]: "σ-Labs' share of the performance fee, minted to its fee receiver.",
    [METRIC.MANAGEMENT_FEES]: "σ-Labs' share of the management fee, minted to its fee receiver.",
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "σ-Labs' share of the entry and exit fees, minted to its fee receiver.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: 'Yield credited to depositors through the vault share price after all fees. Negative when the NAV falls.',
    [LAGOON_PROTOCOL_FEES]: "Lagoon's protocol share of the fees (currently 10%), minted to Lagoon's fee receiver.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // a lower NAV books as negative yield
  allowNegativeValue: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2026-06-06',
  methodology,
  breakdownMethodology,
};

export default adapter;
