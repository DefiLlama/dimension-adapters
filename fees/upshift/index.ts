import { METRIC } from "../../helpers/metrics";
import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getConfig } from "../../helpers/cache";
import { getERC4626VaultsYieldByVault } from "../../helpers/erc4626";

const UPSHIFT_API = 'https://api.upshift.finance/v1/tokenized_vaults';
const CHAIN_ID_MAP: any = {
  [CHAIN.ETHEREUM]: 1,
  [CHAIN.AVAX]: 43114,
  [CHAIN.BASE]: 8453,
  [CHAIN.HYPERLIQUID]: 999,
  [CHAIN.BSC]: 56,
  [CHAIN.MONAD]: 143,
  [CHAIN.FLARE]: 14,
  [CHAIN.FLUENT]: 25363,
  [CHAIN.STELLAR]: -3, // the API's id for Stellar (chain_type 'stellar')
}
const ONE_YEAR = 365 * 24 * 60 * 60;

// Sentora's Stellar vaults keep deposits idle; their share price rises only from Sentora's Merkl campaigns (api.merkl.xyz/v4/opportunities?chainId=4)
const MERKL_REWARD_ONLY_VAULTS = new Set([
  'CALFCZ4TY2CLHDHNJWCZX6JKYGUPV7P3GNQ3UVABXNE5JCV2E774APUM', // Sentora USDC
  'CDUUKPCCGY5NAGCYWEBXVAGVUEDGICB4QLBQMLJTOE4F62AKOEVQPQTH', // Sentora PYUSD
  'CAY66YC6UHJVYN2UZJSTT3N6EKAXEWGLUDRVFVCUDKXIIF62I4SZFFNJ', // Sentora XLM
]);

// Upshift BTC Lending pays large instant redemptions right after a NAV update, so its yield uses the supply at the window start
const BTC_LENDING_VAULT = '0x69fc3f84fd837217377d9dae0212068ceb65818e';

async function prefetch(_a: any): Promise<any> {
  return await getConfig('upshift-vaults', UPSHIFT_API);
}

// Reported NAV snapshot for off-chain valued vaults (multiAssetVault).
// asset_share_ratio is the NAV per share in asset units, underlying_price is asset->USD.
type Snapshot = {
  asset_share_ratio: number;
  total_shares: number;
  underlying_price: number;
  tvl: number; // USD
  snapshot_datetime: string;
};

type UpshiftVault = {
  address: string;
  chain: number;
  chain_type?: string;
  internal_type?: string;
  historical_snapshots?: Snapshot[];
  weekly_performance_fee_bps?: number;
  platform_fee_override?: {
    management_fee?: number;
    is_fee_waived?: boolean;
  };
  performance_fee_waived_until_date?: string | null;
  management_fee_waived_until_date?: string | null;
  underlying_vault_address?: string | null;
};

const snapshotSeconds = (s: Snapshot) => Date.parse(s.snapshot_datetime.split('.')[0] + 'Z') / 1000;

// latest snapshot at or before the given timestamp (seconds)
function snapshotAt(snapshots: Snapshot[], timestamp: number): Snapshot | undefined {
  let best: Snapshot | undefined;
  let bestTs = -Infinity;
  for (const s of snapshots) {
    const ts = snapshotSeconds(s);
    if (ts <= timestamp && ts > bestTs) {
      bestTs = ts;
      best = s;
    }
  }
  return best;
}

// a date-string waiver is active while now < the waived-until date
const waivedByDate = (until: string | null | undefined, nowSeconds: number) => {
  if (!until) return false;
  const ts = Date.parse(until) / 1000;
  return !isNaN(ts) && ts > nowSeconds;
}

function usesNavSnapshots(vault: UpshiftVault) {
  return vault.internal_type === 'multiAssetVault' || vault.chain_type === 'stellar';
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const vaultsData: UpshiftVault[] = options.preFetchedResults;
  if (!vaultsData)
    throw new Error("No upshift vaults data")

  // a wrapper vault deposits into another Upshift vault whose yield is counted there, as in the TVL adapter
  const currentChainVaults = vaultsData.filter(vault => vault.chain === CHAIN_ID_MAP[options.chain]
    && !vault.underlying_vault_address && !MERKL_REWARD_ONLY_VAULTS.has(vault.address));

  const erc4626Vaults = currentChainVaults.filter(vault => !usesNavSnapshots(vault));
  const addresses = erc4626Vaults.map(vault => vault.address);
  const yields = await getERC4626VaultsYieldByVault({ options, vaults: addresses });
  const btcLending = yields[addresses.findIndex(address => address.toLowerCase() === BTC_LENDING_VAULT)];
  if (btcLending?.yieldAmount) {
    const startSupply = await options.fromApi.call({ target: BTC_LENDING_VAULT, abi: 'uint256:totalSupply' });
    const endSupply = await options.toApi.call({ target: BTC_LENDING_VAULT, abi: 'uint256:totalSupply' });
    btcLending.yieldAmount *= startSupply / endSupply;
  }
  const totalAssets = addresses.length
    ? await options.api.multiCall({ abi: 'uint256:totalAssets', calls: addresses, permitFailure: true })
    : [];
  const onchain = new Map(erc4626Vaults.map((vault, i) =>
    [vault, { ...yields[i], totalAssets: totalAssets[i] }] as const
  ));

  for (const vault of currentChainVaults) {
    const { weekly_performance_fee_bps, platform_fee_override } = vault;
    const management_fee = platform_fee_override?.management_fee ?? 0;

    // weekly_performance_fee_bps holds the performance fee as a percentage of yield
    // (e.g. 10 = 10% of yield above the high watermark), waived while perf waiver is active.
    const perfFee = waivedByDate(vault.performance_fee_waived_until_date, options.toTimestamp)
      ? 0 : (weekly_performance_fee_bps ?? 0) / 100;
    const mgmtWaived = platform_fee_override?.is_fee_waived === true
      || waivedByDate(vault.management_fee_waived_until_date, options.toTimestamp);

    // Stellar vaults are Soroban contracts, so the ERC4626 reads below cannot run on them; they are valued
    // from the same NAV snapshots (asset_share_ratio, total_shares, underlying_price) as multiAssetVaults.
    if (usesNavSnapshots(vault)) {
      // multiAssetVault contracts expose no standard ERC4626 reads on-chain (asset() only);
      // NAV is reported off-chain, so value from the API's daily NAV snapshots.
      const snapshots: Snapshot[] = vault.historical_snapshots ?? [];
      const before = snapshotAt(snapshots, options.fromTimestamp);
      const after = snapshotAt(snapshots, options.toTimestamp);

      if (before && after && after !== before) {
        const netYieldUsd = (after.asset_share_ratio - before.asset_share_ratio) * after.total_shares * after.underlying_price;
        // floor at zero on NAV drawdowns: a loss day generates no fees and is not clawed back from suppliers
        if (netYieldUsd > 0) {
          dailySupplySideRevenue.addUSDValue(netYieldUsd, 'Assets Yields To Suppliers');
          const grossYieldUsd = netYieldUsd / (1 - perfFee);
          dailyFees.addUSDValue(grossYieldUsd, METRIC.ASSETS_YIELDS);
          dailyRevenue.addUSDValue(grossYieldUsd - netYieldUsd, METRIC.PERFORMANCE_FEES);
        }
      }

      if (after && !mgmtWaived && management_fee) {
        const dailyManagementFee = after.tvl * (management_fee / 100) * ((options.toTimestamp - options.fromTimestamp) / ONE_YEAR);
        dailyFees.addUSDValue(dailyManagementFee, METRIC.MANAGEMENT_FEES);
        dailyRevenue.addUSDValue(dailyManagementFee, METRIC.MANAGEMENT_FEES);
      }
      continue;
    }

    const state = onchain.get(vault);
    if (!state?.asset) continue;
    const { asset, yieldAmount, totalAssets } = state;

    if (yieldAmount !== undefined && yieldAmount > 0) {
      const dailyYield = options.createBalances();
      dailyYield.add(asset, yieldAmount);
      dailySupplySideRevenue.add(dailyYield, 'Assets Yields To Suppliers');
      dailyFees.add(dailyYield.clone(1 / (1 - perfFee)), METRIC.ASSETS_YIELDS);
      dailyRevenue.add(dailyYield.clone(1 / (1 - perfFee) - 1), METRIC.PERFORMANCE_FEES);
    }

    if (totalAssets && !mgmtWaived && management_fee) {
      const dailyManagementFee = totalAssets * (management_fee / 100) * ((options.toTimestamp - options.fromTimestamp) / ONE_YEAR);
      dailyFees.add(asset, dailyManagementFee, METRIC.MANAGEMENT_FEES);
      dailyRevenue.add(asset, dailyManagementFee, METRIC.MANAGEMENT_FEES);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  }
}

const methodology = {
  Fees: 'Yield earned by assets deposited in Upshift vaults, counted in the vault that holds the assets and excluding the Sentora vaults on Stellar, whose only yield is Merkl rewards from Sentora\'s campaigns.',
  Revenue: 'Performance fees and management fees paid from user yields.',
  ProtocolRevenue: 'Performance fees and management fees paid from user yields.',
  SupplySideRevenue: 'Yield passed to vault depositors after fees, counted in the vault that holds the assets and excluding the Sentora vaults on Stellar, whose only yield is Merkl rewards from Sentora\'s campaigns.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: 'Yield earned by assets deposited in Upshift vaults, excluding the Sentora vaults on Stellar.',
    [METRIC.PERFORMANCE_FEES]: 'Performance fees paid by vault users.',
    [METRIC.MANAGEMENT_FEES]: 'Management fees paid by vault users.',
  },
  Revenue: {
    [METRIC.PERFORMANCE_FEES]: 'Performance fees paid by vault users.',
    [METRIC.MANAGEMENT_FEES]: 'Management fees paid by vault users.',
  },
  SupplySideRevenue: {
    'Assets Yields To Suppliers': 'Yield passed to vault depositors after fees, excluding the Sentora vaults on Stellar.',
  },
}

const adapter: Adapter = {
  version: 2,
  pullHourly: false, // negative yield is floored per window, hourly sums would overcount
  prefetch,
  fetch,
  adapter: {
    [CHAIN.ETHEREUM]: { start: '2024-09-15' },
    [CHAIN.AVAX]: { start: '2024-11-04' },
    [CHAIN.BASE]: { start: '2024-11-22' },
    [CHAIN.BSC]: { start: '2025-04-10' },
    [CHAIN.HYPERLIQUID]: { start: '2025-04-04' },
    [CHAIN.MONAD]: { start: '2025-11-23' },
    [CHAIN.FLARE]: { start: '2025-12-09' },
    [CHAIN.FLUENT]: { start: '2026-04-21' },
    [CHAIN.STELLAR]: { start: '2026-05-18' }, // earliest snapshot of Gami earnUSDC, the oldest funded Stellar vault
  },
  methodology,
  breakdownMethodology,
  allowNegativeValue: true,
};

export default adapter;
