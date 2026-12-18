import * as sdk from "@defillama/sdk";
import { BaseAdapter, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { ABI, EulerConfigs, MorphoConfigs } from "./configs";
import { CHAIN } from "../chains";
import fetchURL from "../../utils/fetchURL";
import { getConfig } from "../cache";
import { getExcludedAssets, getExcludedVaults } from "../morphoExclusions";
import { getEulerExcludedVaults } from "../eulerExclusions";
import { getSuperVaultCuratorFees, type SuperVaultCurator } from "../superform";
import { getLagoonVaultFees, type LagoonVault } from "../lagoon";
import { METRIC } from "../metrics";
import { getTransactionsWithRetry } from "../getTxReceipts";

const KAMINO_API = 'https://api.kamino.finance';
const UPSHIFT_API = 'https://api.upshift.finance/v1/tokenized_vaults';
const YEAR_SECS = 365 * 24 * 60 * 60;

export const METRICS = {
  // use this label for all yield sources if breakdownFees was not set
  AssetYields: 'Assets Yields',
  
  // set 
  OtherAssetYields: 'Other Asset Yields',
  OtherAssetYieldsToSuppliers: 'Other Asset Yields Distributed To Supliers',
  OtherAssetYieldsToCurator: 'Other Asset Yields To Curator',
  MorphoYields: 'Morpho Yields',
  MorphoYieldsToSuppliers: 'Morpho Yields Distributed To Supliers',
  MorphoPerformanceFee: 'Morpho Performance Fees',
  MorphoManagementFee: 'Morpho Management Fees',
  EulerYields: 'Euler Yields',
  EulerYieldsToSuppliers: 'Euler Yields Distributed To Supliers',
  EulerPerformanceFee: 'Euler Performance Fees',
  KaminoYields: 'Kamino Yields',
  KaminoYieldsToSuppliers: 'Kamino Yields Distributed To Supliers',
  KaminoPerformanceFee: 'Kamino Performance Fees',
  KaminoManagementFee: 'Kamino Management Fees',
  SuperVaultPerformanceFee: 'SuperVault Performance Fees',
  SuperVaultFeeToSuperform: 'SuperVault Performance Fees To Superform',
  AaveV4Yields: 'Aave V4 Yields',
  AaveV4YieldsToSuppliers: 'Aave V4 Yields Distributed To Suppliers',
  AaveV4HubFee: 'Aave V4 Hub Fees',
  AaveV4HubFeeToAave: 'Aave V4 Hub Fees To Aave DAO',
  UpshiftYields: 'Upshift Yields',
  UpshiftYieldsToSuppliers: 'Upshift Yields Distributed To Suppliers',
  UpshiftPerformanceFee: 'Upshift Performance Fees',
  UpshiftManagementFee: 'Upshift Management Fees',
  UpshiftRedemptionFee: 'Upshift Redemption Fees',
  UpshiftFeesToOtherRecipients: 'Upshift Fees To Other Fee Recipients',
  LagoonProtocolFees: 'Lagoon Protocol Fees',
  SiloYields: 'Silo Yields',
  SiloYieldsToSuppliers: 'Silo Yields Distributed To Suppliers',
  SiloPerformanceFee: 'Silo Performance Fees',
  SpectraProtocolFees: 'Spectra Protocol Fees',
  FeesToExternalCurators: 'Vault Fees To External Curators',
}

const MORPHO_LABELS = { yields: METRICS.MorphoYields, fee: METRICS.MorphoPerformanceFee, toSuppliers: METRICS.MorphoYieldsToSuppliers }
const SILO_LABELS = { yields: METRICS.SiloYields, fee: METRICS.SiloPerformanceFee, toSuppliers: METRICS.SiloYieldsToSuppliers }

export interface CuratorConfig {
  methodology?: any;
  breakdownFees?: boolean;
  doublecounted?: boolean;
  pullHourly?: boolean;
  // the vault fees go to curators outside the protocol, so they are a cost and not revenue
  externalCurators?: boolean;
  vaults: {
    // chain => 
    [key: string]: {
      start?: string;
      deadFrom?: string;
      morpho?: Array<string>;
      morphoV2?: Array<string>;
      euler?: Array<string>;
      // Morpho V1 vaults whose performance fee goes to an outside curator: booked as supply side, not revenue
      externalCuratorMorpho?: Array<string>;

      // initial owner of morpho vaults
      morphoVaultOwners?: Array<string>;
      morphoVaultV2Owners?: Array<string>;

      // creators of euler vaults
      eulerVaultOwners?: Array<string>;

      // Kamino kvault addresses (Solana). Curated vaults are attributed by
      // vaultAdminAuthority off-chain; only the confirmed addresses are listed.
      kaminoVaults?: Array<string>;
      superVaults?: Array<SuperVaultCurator>;

      // Aave V4 hubs curated externally. `share` is the curator's cut of the hub's liquidity fee,
      // the rest of the fee goes to the Aave DAO (e.g. 0.5 for Sentora's hub, per the ARFC)
      aaveV4Hubs?: Array<AaveV4Hub>;

      upshiftVaults?: Array<UpshiftVault>;
      // Upshift vaults valued from the Upshift API NAV snapshots (Stellar vaults have no on-chain fee state)
      upshiftApiVaults?: Array<string>;
      lagoonVaults?: Array<LagoonVault>;
      // Silo V2 vaults, MetaMorpho forks: same fee() and fee-share minting
      siloVaults?: Array<string>;
      spectraVaults?: Array<SpectraVault>;
    }
  }
}

export interface SpectraVault {
  // the MetaVault's AsyncVault (getInfraVault() of the MetaVault wrapper)
  infraVault: string;
  // curator's cut of the performance fee, from the fee recipients the vault treasury redistributes to
  curatorShareBps: number;
}

export interface AaveV4Hub {
  hub: string;
  share: number;
}

export interface UpshiftVault {
  vault: string;
  start: string;
  // curator-owned fee recipients, the other recipients' cut is supply side
  curatorRecipients: Array<string>;
  // holders whose shares another listed vault already counts in its NAV
  nestedHolders?: Array<string>;
}

interface Balances {
  dailyFees: sdk.Balances;
  dailyRevenue: sdk.Balances;
  dailySupplySideRevenue: sdk.Balances;
}

interface VaultERC4626Info {
  vault: string;
  asset: string;
  // totalAssets at the window start
  balance: bigint;
  // assets gained by the window-start share supply over the window
  yieldEarned: bigint;
}

const morphoInsolventMarketsCacheKey = `tvl-adapter-cache/cache/insolvent-markets/morpho-blue.json`;

const blacklistedTokens: Record<string, Array<{ token: string, from: string }>> = {
  [CHAIN.ETHEREUM]: [{
    token: '0x7751E2F4b8ae93EF6B79d86419d42FE3295A4559', //wUSDL - winded down
    from: "2025-12-08",
  }],
}

// vaults excluded entirely from a given date onwards. used when a vault's share price is corrupted
// (e.g. an allocated market frozen at 100% utilization accrues phantom interest, or a pending bad-debt
// write-off would otherwise show up as a fake large negative day). the adapter only reads vault-level
// share price, so a single bad market cannot be isolated - the whole vault has to be dropped.
const blacklistedVaults: Record<string, Array<{ vault: string, from: string }>> = {
  [CHAIN.ETHEREUM]: [{
    // Clearstar Yield USDC (CSYUSDC) - allocated RLP/USDC market frozen at 100% utilization, accruing phantom
    // interest that inflated reported yield from ~$281/day to ~$197k/day. vault now deprecated with unrealized
    // bad debt; excluding from the freeze onset also keeps the eventual write-off out of the series.
    vault: '0x9B5E92fd227876b4C07a8c02367E2CB23c639DfA',
    from: '2026-03-21',
  }, {
    // Clearstar Yield USDC v2 (0xFa17...F853) - the v2 vault of the same name, allocated to the same
    // frozen market. Share price ran 1.009084 -> 1.019572 over 2026-03-21..04-04 and 1.794800 ->
    // 1.908595 over the last week alone, ~165% APR against ~5.2% before the freeze, on a USDC vault
    // that has now marked itself up 91%. Same phantom accrual as the v1 above, same onset date.
    vault: '0xFa17f7AAdbfAc2C5d3C8125555404c1AE17Df853',
    from: '2026-03-21',
  }, {
    // MEV Capital Elixir USDC - share price 95.38 -> 97.33 in one day (~71,000% APR) on ~$460k
    // TVL, reporting ~$894k fees/day. Frozen/unrealized bad debt after the Nov 2025 Elixir deUSD
    // unwind; phantom accrual compounds from early April 2026.
    vault: '0x1265a81d42d513Df40d0031f8f2e1346954d665a',
    from: '2026-04-01',
  }, {
    // MEV Capital USD0 - share price 7.73 -> 7.82 in one day (~3,300% APR) on ~$217k TVL,
    // reporting ~$20k fees/day. Same vault-level share-price corruption.
    vault: '0x749794E985Af5a9A384B9cEe6D88DaB4CE1576A1',
    from: '2026-04-01',
  }, {
    // Apostro Resolv USDC (aprUSDC) - allocated to Resolv USR/RLP markets that froze at 100%
    // utilization after the 2026-03-22 Resolv incident. Share price is ~15.74 USDC/share
    // (started at 1.0) and Morpho still reports ~298,000% APY, so the vault-level share-price
    // read treats a ~2% real day as a ~34% fee print (~$108k/day on ~$341k TVL).
    vault: '0x214B47C50057eFaa7adc1B1C2608C3751Cd77D78',
    from: '2026-03-22',
  }],
  [CHAIN.BASE]: [{
    // Apostro Resolv USDC (aprUSDC) - same Resolv freeze as the ethereum twin. Share price
    // ~12.26 USDC/share, Morpho APY ~298,000%, reporting ~$46k/day on ~$185k TVL.
    vault: '0xcdDCDd18A16ED441F6CB10c3909e5e7ec2B9e8f3',
    from: '2026-03-22',
  }],
}

async function getBlacklistedVaultsForChain(options: FetchOptions): Promise<Set<string>> {
  const { chain, dateString } = options;
  const blacklistedVaultsForChain = new Set(
    blacklistedVaults[chain]?.filter(item => dateString >= item.from).map(item => item.vault.toLowerCase()) ?? []
  );
  const hardcodedVaultsWithFrom = new Set(
    (blacklistedVaults[chain] ?? []).map(item => item.vault.toLowerCase())
  );

  const insolventMarketsDetails = await sdk.cache.readCache(morphoInsolventMarketsCacheKey, { readFromR2Cache: true });
  const cacheVaults = {
    ...(insolventMarketsDetails.vaults?.[chain] ?? {}),
    ...(insolventMarketsDetails.apiFlagged?.vaults?.[chain] ?? {}),
  };
  const firstSeenForChain = insolventMarketsDetails.firstSeen?.vaults?.[chain] ?? {};

  for (const vault of await getExcludedVaults(chain, dateString)) {
    blacklistedVaultsForChain.add(vault);
  }

  for (const vault of await getEulerExcludedVaults(options)) {
    blacklistedVaultsForChain.add(vault);
  }

  for (const vault of Object.keys(cacheVaults)) {
    const vaultLower = vault.toLowerCase();
    if (hardcodedVaultsWithFrom.has(vaultLower)) continue;

    const firstSeenTs = firstSeenForChain[vaultLower];
    if (firstSeenTs) {
      const from = new Date(firstSeenTs * 1000).toISOString().split('T')[0];
      if (dateString >= from) blacklistedVaultsForChain.add(vaultLower);
    } else {
      // no start date in cache — exclude on every run
      blacklistedVaultsForChain.add(vaultLower);
    }
  }

  return blacklistedVaultsForChain;
}

function isOwner(owner: string, owners: Array<string>) {
  for (const item of owners) {
    if (String(item).toLowerCase() === String(owner).toLowerCase()) {
      return true
    }
  }
  return false
}

async function getMorphoVaults(options: FetchOptions, vaults: Array<string> | undefined, owners: Array<string> | undefined): Promise<Array<string>> {
  let morphoVaults = vaults ? vaults : []

  if (owners && owners.length > 0) {
    for (const factory of MorphoConfigs[options.chain].vaultFactories) {
      const logs = await options.getLogs({
        eventAbi: ABI.morpho.CreateMetaMorphoEvent,
        target: factory.address,
        fromBlock: factory.fromBlock,
        cacheInCloud: true,
      })
      const vaultOfOwners = logs.filter(log => isOwner(log.initialOwner, owners)).map((log) => log.metaMorpho)
      morphoVaults = morphoVaults.concat(vaultOfOwners)
    }
  }

  return morphoVaults
}

async function getMorphoVaultsV2(options: FetchOptions, vaults: Array<string> | undefined, owners: Array<string> | undefined): Promise<Array<string>> {
  let morphoVaults = vaults ? vaults : []

  if (owners && owners.length > 0) {
    for (const factory of MorphoConfigs[options.chain].vaultV2Factories) {
      const logs = await options.getLogs({
        eventAbi: ABI.morpho.CreateVaultV2,
        target: factory.address,
        fromBlock: factory.fromBlock,
        cacheInCloud: true,
      })
      const vaultOfOwners = logs.filter(log => isOwner(log.owner, owners)).map((log) => log.newVaultV2)
      morphoVaults = morphoVaults.concat(vaultOfOwners)
    }
  }
  
  return morphoVaults
}

async function getEulerVaults(options: FetchOptions, vaults: Array<string> | undefined, owners: Array<string> | undefined): Promise<Array<string>> {
  let eulerVaults = vaults ? vaults : []

  const blacklistedVaults = EulerConfigs[options.chain] && EulerConfigs[options.chain].blacklistedVaults ? EulerConfigs[options.chain].blacklistedVaults : []

  if (owners && owners.length > 0) {
    for (const factory of EulerConfigs[options.chain].vaultFactories) {
      const getProxyListLength = await options.api.call({
        abi: ABI.euler.getProxyListLength,
        target: factory,
        permitFailure: true,
      });
      if (getProxyListLength) {
        const lists = []
        for (let i = 0; i < Number(getProxyListLength); i++) {
          lists.push(i);
        }
        const proxyAddresses = await options.api.multiCall({
          abi: ABI.euler.proxyList,
          calls: lists.map(index => {
            return {
              target: factory,
              params: [index],
            }
          }),
        })
        const proxyCreators = await options.api.multiCall({
          abi: ABI.euler.creator,
          calls: proxyAddresses,
        });
        for (let i = 0; i < proxyAddresses.length; i++) {
          if (isOwner(proxyCreators[i], owners)) {
            if (blacklistedVaults.includes(proxyAddresses[i].toLowerCase())) {
              continue
            }
            eulerVaults.push(proxyAddresses[i])
          }
        }
      }
    }
  }

  return eulerVaults
}

async function getVaultERC4626Info(options: FetchOptions, vaults: Array<string>): Promise<Array<VaultERC4626Info>> {
  const vaultInfo: Array<VaultERC4626Info> = []

  const assets = await options.fromApi.multiCall({
    abi: ABI.ERC4626.asset,
    calls: vaults,
    permitFailure: true,
  });
  const balances = await options.fromApi.multiCall({
    abi: ABI.ERC4626.totalAssets,
    calls: vaults,
    permitFailure: true,
  });
  const supplies = await options.fromApi.multiCall({
    abi: ABI.ERC4626.totalSupply,
    calls: vaults,
    permitFailure: true,
  });
  const supplyCalls = vaults.map((vault, i) => ({ target: vault, params: [supplies[i] ? supplies[i] : 0] }))
  const assetsBefore = await options.fromApi.multiCall({
    abi: ABI.ERC4626.converttoAssets,
    calls: supplyCalls,
    permitFailure: true,
  });
  const assetsAfter = await options.toApi.multiCall({
    abi: ABI.ERC4626.converttoAssets,
    calls: supplyCalls,
    permitFailure: true,
  });
  for (let i = 0; i < vaults.length; i++) {
    const asset = assets[i]
    if (asset) {
      vaultInfo.push({
        vault: vaults[i],
        asset,
        balance: BigInt(balances[i] ? balances[i] : 0),
        yieldEarned: assetsBefore[i] && assetsAfter[i] ? BigInt(assetsAfter[i]) - BigInt(assetsBefore[i]) : BigInt(0),
      })
    }
  }

  return vaultInfo;
}

async function getMorphoVaultFee(options: FetchOptions, balances: Balances, vaults: Array<string>, breakdownFees?: boolean, labels = MORPHO_LABELS) {
  const vaultInfo = await getVaultERC4626Info(options, vaults)
  const vaultFeeRates = await options.api.multiCall({
    abi: ABI.morpho.fee,
    calls: vaultInfo.map(item => item.vault),
    permitFailure: true,
  })

  for (let i = 0; i < vaultInfo.length; i++) {
    const vaultFeeRate = BigInt(vaultFeeRates[i] ? vaultFeeRates[i] : 0)

    // morpho vault mints its fee as new shares on every accrual, and those shares dilute depositors,
    // so the share price growth in yieldEarned is what depositors keep AFTER the fee
    const depositorYield = vaultInfo[i].yieldEarned

    // interest earned by vault curator: fee = gross * rate and gross = net / (1 - rate), same as euler below
    // no performance fee is taken on a loss (the depositors carry all of it)
    const interestFee = depositorYield > BigInt(0) ? depositorYield * vaultFeeRate / (BigInt(1e18) - vaultFeeRate) : BigInt(0)

    // interest earned and distributed to vault deposited including fees
    const interestEarnedIncludingFees = depositorYield + interestFee

    if (breakdownFees) {
      balances.dailyFees.add(vaultInfo[i].asset, interestEarnedIncludingFees, labels.yields)
      balances.dailyRevenue.add(vaultInfo[i].asset, interestFee, labels.fee)
      balances.dailySupplySideRevenue.add(vaultInfo[i].asset, interestEarnedIncludingFees- interestFee, labels.toSuppliers)
    } else {
      balances.dailyFees.add(vaultInfo[i].asset, interestEarnedIncludingFees, METRICS.AssetYields)
      balances.dailyRevenue.add(vaultInfo[i].asset, interestFee, METRICS.AssetYields)
      balances.dailySupplySideRevenue.add(vaultInfo[i].asset, interestEarnedIncludingFees- interestFee, METRICS.AssetYields)
    }
  }
}

export async function getEulerVaultFee(options: FetchOptions, balances: Balances, vaults: Array<string>, breakdownFees?: boolean) {
  const vaultInfo = await getVaultERC4626Info(options, vaults)
  const vaultFeeRates = await options.api.multiCall({
    abi: ABI.euler.interestFee,
    calls: vaultInfo.map(item => item.vault),
    permitFailure: true,
  })

  for (let i = 0; i < vaultInfo.length; i++) {
    const vaultFeeRate = BigInt(vaultFeeRates[i] ? vaultFeeRates[i] : 0)

    // euler vault subtract fee directly from interest when collecting
    // it mean that vault fees were remove from vault token shares

    // interest earned and distributed to vault deposited after fees
    const interestEarned = vaultInfo[i].yieldEarned
    
    // interest earned and distributed to vault deposited and vault curator before fees
    // a loss (bad debt socialized onto depositors) has no fee taken from it, so it is not grossed up
    let interestEarnedBeforeFee = interestEarned
    if (vaultFeeRate < BigInt(1e4) && interestEarned > BigInt(0)) {
      interestEarnedBeforeFee = interestEarned * BigInt(1e4) / (BigInt(1e4) - vaultFeeRate)
    }

    // interest earned by vault curator
    const interestFee = interestEarnedBeforeFee - interestEarned

    if (breakdownFees) {
      balances.dailyFees.add(vaultInfo[i].asset, interestEarnedBeforeFee, METRICS.EulerYields)
      balances.dailyRevenue.add(vaultInfo[i].asset, interestFee, METRICS.EulerPerformanceFee)
      balances.dailySupplySideRevenue.add(vaultInfo[i].asset, interestEarnedBeforeFee - interestFee, METRICS.EulerYieldsToSuppliers)
    } else {
      balances.dailyFees.add(vaultInfo[i].asset, interestEarnedBeforeFee, METRICS.AssetYields)
      balances.dailyRevenue.add(vaultInfo[i].asset, interestFee, METRICS.AssetYields)
      balances.dailySupplySideRevenue.add(vaultInfo[i].asset, interestEarnedBeforeFee - interestFee, METRICS.AssetYields)
    }
  }
}

// Kamino kvaults (Solana). Mirrors the accounting in fees/sentora.ts: the vault's
// cumulative `interest` metric is read at the window bounds and the delta is the
// gross yield; the performance fee (performanceFeeBps) is curator revenue, the
// rest is supply side. Management fee (managementFeeBps) accrues per-second on AUM.
export async function getKaminoVaultFee(options: FetchOptions, balances: Balances, vaults: Array<string>, breakdownFees?: boolean) {
  if (!vaults.length) return

  const startDate = new Date((options.fromTimestamp - 86400) * 1000).toISOString().split('T')[0]
  const endDate = new Date((options.toTimestamp + 86400) * 1000).toISOString().split('T')[0]
  const elapsed = options.toTimestamp - options.fromTimestamp

  for (const vault of vaults) {
    const [config, history] = await Promise.all([
      fetchURL(`${KAMINO_API}/kvaults/vaults/${vault}`),
      fetchURL(`${KAMINO_API}/kvaults/vaults/${vault}/metrics/history?start=${startDate}&end=${endDate}`),
    ])

    const state = config?.state
    if (!state?.tokenMint) continue

    const tokenMint = state.tokenMint as string
    const decimals = Number(state.tokenMintDecimals ?? 0) || 6
    const perfFeeRate = Number(state.performanceFeeBps ?? 0) / 1e4
    const mgmtFeeRate = Number(state.managementFeeBps ?? 0) / 1e4

    // History is requested with a ±1 day pad; keep only snapshots inside this
    // fetch window. Snapshots are hourly and land on the hour, so the upper
    // bound has to be endTimestamp (the window's closing midnight) and not
    // toTimestamp (23:59:59). Bounding at toTimestamp drops the closing
    // snapshot, leaving a 00:00 -> 23:00 delta that misses the window's last
    // hour, and since the next window starts at its own 00:00 that hour is
    // never counted by any window.
    const points: any[] = (Array.isArray(history) ? history : history?.history ?? [])
      .map((p: any) => ({ ...p, _ts: Date.parse(p.timestamp ?? p.date ?? '') / 1000 }))
      .filter((p: any) => isFinite(p._ts) && p._ts >= options.fromTimestamp && p._ts <= options.endTimestamp)
      .sort((a: any, b: any) => a._ts - b._ts)

    let grossInterest = 0
    if (points.length >= 2) {
      // `interest` is cumulative since inception, so the window yield is last - first.
      const delta = Number(points[points.length - 1].interest ?? 0) - Number(points[0].interest ?? 0)
      if (delta > 0) grossInterest = delta * 10 ** decimals
    }

    const perfFee = grossInterest * perfFeeRate
    // `prevAum` is the vault's AUM in raw token units, which is what the balance
    // entry below is denominated in. The history snapshots carry `tvl` in USD, not
    // in token units, so they cannot be used here without a price. Same field and
    // same accrual as fees/sentora.ts.
    const mgmtFee = Number(state.prevAum ?? 0) * mgmtFeeRate * elapsed / YEAR_SECS

    if (grossInterest > 0) {
      if (breakdownFees) {
        balances.dailyFees.add(tokenMint, grossInterest, METRICS.KaminoYields)
        balances.dailyRevenue.add(tokenMint, perfFee, METRICS.KaminoPerformanceFee)
        balances.dailySupplySideRevenue.add(tokenMint, grossInterest - perfFee, METRICS.KaminoYieldsToSuppliers)
      } else {
        balances.dailyFees.add(tokenMint, grossInterest, METRICS.AssetYields)
        balances.dailyRevenue.add(tokenMint, perfFee, METRICS.AssetYields)
        balances.dailySupplySideRevenue.add(tokenMint, grossInterest - perfFee, METRICS.AssetYields)
      }
    }
    if (mgmtFee > 0) {
      const label = breakdownFees ? METRICS.KaminoManagementFee : METRICS.AssetYields
      balances.dailyFees.add(tokenMint, mgmtFee, label)
      balances.dailyRevenue.add(tokenMint, mgmtFee, label)
    }
  }
}

// Aave V4 hubs. Same accounting as fees/aave-v4.ts: the hub's liquidity fee over the window is the
// growth of getAssetAccruedFees plus the fees minted to the fee receiver (MintFeeShares), and the
// borrow interest is that fee grossed up by liquidityFee. The curator keeps `share` of the fee, the
// Aave DAO the rest; suppliers get the interest net of the fee. Assets with a 0% liquidity fee are
// skipped, their interest cannot be derived from the fee.
export async function getAaveV4HubFee(options: FetchOptions, balances: Balances, hubs: Array<AaveV4Hub>, breakdownFees?: boolean) {
  // permitFailure: hubs revert before they are deployed, those are skipped
  const assetCounts = await options.fromApi.multiCall({
    abi: ABI.aaveV4Hub.getAssetCount,
    calls: hubs.map(item => item.hub),
    permitFailure: true,
  })
  const calls = hubs.flatMap((item, i) => Array.from({ length: Number(assetCounts[i] ?? 0) }, (_, assetId) => ({ target: item.hub, params: [assetId] })))
  if (!calls.length) return

  const underlyings = await options.fromApi.multiCall({ abi: ABI.aaveV4Hub.getAssetUnderlyingAndDecimals, calls })
  const assetConfigs = await options.fromApi.multiCall({ abi: ABI.aaveV4Hub.getAssetConfig, calls })
  const feesBefore = await options.fromApi.multiCall({ abi: ABI.aaveV4Hub.getAssetAccruedFees, calls })
  const feesAfter = await options.toApi.multiCall({ abi: ABI.aaveV4Hub.getAssetAccruedFees, calls })
  const mintLogsByHub = await options.getLogs({
    targets: hubs.map(item => item.hub),
    eventAbi: ABI.aaveV4Hub.MintFeeShares,
    flatten: false,
  })

  const mintedByKey: Record<string, bigint> = {}
  mintLogsByHub.forEach((logs: Array<any>, i: number) => {
    for (const log of logs) {
      const key = `${hubs[i].hub.toLowerCase()}-${Number(log.assetId)}`
      mintedByKey[key] = (mintedByKey[key] || 0n) + BigInt(log.assets)
    }
  })
  const shareOf = new Map(hubs.map(item => [item.hub.toLowerCase(), item.share]))

  for (let i = 0; i < calls.length; i++) {
    const liquidityFee = BigInt(assetConfigs[i].liquidityFee)
    if (liquidityFee === 0n) continue

    const hub = calls[i].target.toLowerCase()
    const hubFee = BigInt(feesAfter[i]) - BigInt(feesBefore[i]) + (mintedByKey[`${hub}-${calls[i].params[0]}`] || 0n)
    if (hubFee <= 0n) continue

    const token = underlyings[i][0]
    const interest = hubFee * 10000n / liquidityFee
    const curatorFee = hubFee * BigInt(Math.round((shareOf.get(hub) ?? 0) * 1e4)) / 10000n

    if (breakdownFees) {
      balances.dailyFees.add(token, interest, METRICS.AaveV4Yields)
      balances.dailyRevenue.add(token, curatorFee, METRICS.AaveV4HubFee)
      balances.dailySupplySideRevenue.add(token, interest - hubFee, METRICS.AaveV4YieldsToSuppliers)
      balances.dailySupplySideRevenue.add(token, hubFee - curatorFee, METRICS.AaveV4HubFeeToAave)
    } else {
      balances.dailyFees.add(token, interest, METRICS.AssetYields)
      balances.dailyRevenue.add(token, curatorFee, METRICS.AssetYields)
      balances.dailySupplySideRevenue.add(token, interest - curatorFee, METRICS.AssetYields)
    }
  }
}

async function getMorphoVaultV2Fee(options: FetchOptions, balances: Balances, vaults: Array<string>, breakdownFees?: boolean) {
  const vaultInfo = await getVaultERC4626Info(options, vaults)
  const vaultPerformanceFeeRates = await options.api.multiCall({
    abi: ABI.morpho.performanceFee,
    calls: vaultInfo.map(item => item.vault),
    permitFailure: true,
  })
  const vaultManagementFeeRates = await options.api.multiCall({
    abi: ABI.morpho.managementFee,
    calls: vaultInfo.map(item => item.vault),
    permitFailure: true,
  })
  
  for (let i = 0; i < vaultInfo.length; i++) {
    const vaultPerformanceFeeRate = BigInt(vaultPerformanceFeeRates[i] ? vaultPerformanceFeeRates[i] : 0)
    const vaultManagementFeeRate = BigInt(vaultManagementFeeRates[i] ? vaultManagementFeeRates[i] : 0)
    
    // morpho vault mints both fees as new shares on every accrual, and those shares dilute depositors,
    // so the share price growth in yieldEarned is what depositors keep AFTER the fees
    const depositorYield = vaultInfo[i].yieldEarned

    // management fee earned by vault curator on principal
    const timeElapsed = options.toTimestamp - options.fromTimestamp
    const managementFeesEarned = vaultInfo[i].balance * vaultManagementFeeRate * BigInt(timeElapsed) / BigInt(1e18)

    // interest earned by vault curator - performance fee: the contract charges rate * interest, and
    // depositors keep interest - performance fee - management fee, so interest = (depositorYield + management fee) / (1 - rate)
    // none is taken on a loss (the depositors carry all of it)
    const yieldBeforePerformanceFee = depositorYield + managementFeesEarned
    const interestPerformanceFee = yieldBeforePerformanceFee > BigInt(0) ? yieldBeforePerformanceFee * vaultPerformanceFeeRate / (BigInt(1e18) - vaultPerformanceFeeRate) : BigInt(0)

    // interest earned and distributed to vault deposited including the performance fee
    const interestEarnedIncludingFees = depositorYield + interestPerformanceFee

    if (breakdownFees) {
      balances.dailyFees.add(vaultInfo[i].asset, interestEarnedIncludingFees, METRICS.MorphoYields)
      balances.dailyFees.add(vaultInfo[i].asset, managementFeesEarned, METRICS.MorphoManagementFee)
      balances.dailyRevenue.add(vaultInfo[i].asset, interestPerformanceFee, METRICS.MorphoPerformanceFee)
      balances.dailyRevenue.add(vaultInfo[i].asset, managementFeesEarned, METRICS.MorphoManagementFee)
      balances.dailySupplySideRevenue.add(vaultInfo[i].asset, interestEarnedIncludingFees - interestPerformanceFee, METRICS.MorphoYieldsToSuppliers)
    } else {
      balances.dailyFees.add(vaultInfo[i].asset, interestEarnedIncludingFees, METRICS.AssetYields)
      balances.dailyFees.add(vaultInfo[i].asset, managementFeesEarned, METRICS.AssetYields)
      balances.dailyRevenue.add(vaultInfo[i].asset, interestPerformanceFee, METRICS.AssetYields)
      balances.dailyRevenue.add(vaultInfo[i].asset, managementFeesEarned, METRICS.AssetYields)
      balances.dailySupplySideRevenue.add(vaultInfo[i].asset, interestEarnedIncludingFees - interestPerformanceFee, METRICS.AssetYields)
    }
  }
}

const UPSHIFT_SHARE_BASE = 1_000_000n // fee recipient percentage base
const UPSHIFT_BPS_BASE = 10_000n

interface UpshiftFeeRecipient { collectorAddress: string, percentage: string }

const pad32 = (address: string) => '0x' + address.slice(2).toLowerCase().padStart(64, '0')

const sumField = (logs: Array<any>, field: string): bigint => logs.reduce((total, log) => total + BigInt(log[field]), 0n)

const feeOnNetAmount = (netAmount: bigint, feeBps: bigint) => feeBps > 0n ? netAmount * feeBps / (UPSHIFT_BPS_BASE - feeBps) : 0n

function curatorShareOf(recipients: Array<UpshiftFeeRecipient>, curators: Set<string>): bigint {
  let share = 0n
  for (const item of recipients) if (curators.has(String(item.collectorAddress).toLowerCase())) share += BigInt(item.percentage)
  return share
}

// same formula the vault charges the management fee with
function accruedManagementFee(totalAssets: bigint, feeBps: bigint, timestamp: number, feesTimestamp: bigint): bigint {
  const elapsed = BigInt(timestamp) > feesTimestamp ? BigInt(timestamp) - feesTimestamp : 0n
  return totalAssets * feeBps * elapsed / BigInt(YEAR_SECS) / UPSHIFT_BPS_BASE
}

async function readUpshiftState(api: sdk.ChainApi, targets: Array<string>, lpTokens: Array<string>) {
  const [totalAssets, supplies, watermarks, mgmtFeeBps, feesTimestamps] = await Promise.all([
    api.multiCall({ abi: ABI.upshift.getTotalAssets, calls: targets }),
    api.multiCall({ abi: ABI.ERC4626.totalSupply, calls: lpTokens }),
    api.multiCall({ abi: ABI.upshift.watermarkUpdatedOn, calls: targets }),
    api.multiCall({ abi: ABI.upshift.managementFeePercent, calls: targets }),
    api.multiCall({ abi: ABI.upshift.feesTimestamp, calls: targets }),
  ])
  return { totalAssets, supplies, watermarks, mgmtFeeBps, feesTimestamps }
}

// chargePerformanceFees() emits no event, so the fee is its asset transfers to the recipients.
// Match its selector anywhere in the calldata: owners also call it through a Safe execTransaction or multiSend.
async function getUpshiftPerformanceFees(options: FetchOptions, vault: string, asset: string, recipients: Array<UpshiftFeeRecipient>): Promise<Array<{ to: string, amount: bigint }>> {
  const recipientSet = new Set(recipients.map(item => String(item.collectorAddress).toLowerCase()))
  const transfers = await options.getLogs({ target: asset, eventAbi: ABI.upshift.Transfer, onlyArgs: false, topics: [ABI.upshift.TransferTopic, pad32(vault)] })
  const candidates = transfers.filter((log: any) => recipientSet.has(String(log.args.to).toLowerCase()))
  const hashes = [...new Set(candidates.map((log: any) => String(log.transactionHash).toLowerCase()))]
  const txs = hashes.length ? await getTransactionsWithRetry(options.chain, hashes) : []
  const chargeTxs = new Set<string>()
  txs.forEach((tx, i) => {
    if (!tx) throw new Error(`upshift ${vault}: transaction ${hashes[i]} not found`)
    if (String(tx.data).includes(ABI.upshift.chargePerformanceFeesSelector.slice(2))) chargeTxs.add(hashes[i])
  })
  return candidates
    .filter((log: any) => chargeTxs.has(String(log.transactionHash).toLowerCase()))
    .map((log: any) => ({ to: String(log.args.to).toLowerCase(), amount: BigInt(log.args.value) }))
}

async function readUpshiftWindow(options: FetchOptions, vaults: Array<UpshiftVault>) {
  const targets = vaults.map(item => item.vault)
  const lpTokens = await options.toApi.multiCall({ abi: ABI.upshift.lpTokenAddress, calls: targets })
  const [before, after, assets, feeCollectors, perfRecipients, instantFees, withdrawalFees, keepFeeInVault] = await Promise.all([
    readUpshiftState(options.fromApi, targets, lpTokens),
    readUpshiftState(options.toApi, targets, lpTokens),
    options.toApi.multiCall({ abi: ABI.upshift.asset, calls: targets }),
    options.toApi.multiCall({ abi: ABI.upshift.getFeeCollectors, calls: targets }),
    options.toApi.multiCall({ abi: ABI.upshift.getPerformanceFeeRecipients, calls: targets }),
    options.toApi.multiCall({ abi: ABI.upshift.instantRedemptionFee, calls: targets }),
    options.toApi.multiCall({ abi: ABI.upshift.withdrawalFee, calls: targets }),
    options.toApi.multiCall({ abi: ABI.upshift.keepFeeInVault, calls: targets }),
  ])

  const nestedCalls = vaults.flatMap((item, i) => (item.nestedHolders ?? []).map(holder => ({ target: lpTokens[i], params: [holder] })))
  const nestedBalances = nestedCalls.length ? await options.fromApi.multiCall({ abi: 'erc20:balanceOf', calls: nestedCalls }) : []
  const nestedShares = lpTokens.map((lpToken: string) => nestedCalls.reduce((total, call, j) => call.target === lpToken ? total + BigInt(nestedBalances[j]) : total, 0n))

  // a redemption fee kept in the vault is already in NAV
  const instantTargets = targets.filter((_, i) => !keepFeeInVault[i] && BigInt(instantFees[i]) > 0n)
  const lagTargets = targets.filter((_, i) => BigInt(withdrawalFees[i]) > 0n)
  const [mgmtLogs, instantLogs, lagLogs] = await Promise.all([
    options.getLogs({ targets, eventAbi: ABI.upshift.ManagementFeeCharged, flatten: false }),
    instantTargets.length ? options.getLogs({ targets: instantTargets, eventAbi: ABI.upshift.Withdraw, flatten: false }) : [],
    lagTargets.length ? options.getLogs({ targets: lagTargets, eventAbi: ABI.upshift.WithdrawalProcessed, flatten: false }) : [],
  ])
  const redemptionFees = targets.map((target, i) => {
    const instantIndex = instantTargets.indexOf(target)
    const lagIndex = lagTargets.indexOf(target)
    const instantFee = instantIndex >= 0 ? feeOnNetAmount(sumField(instantLogs[instantIndex], 'assets'), BigInt(instantFees[i])) : 0n
    const lagFee = lagIndex >= 0 ? feeOnNetAmount(sumField(lagLogs[lagIndex], 'assetsAmount'), BigInt(withdrawalFees[i])) : 0n
    return instantFee + lagFee
  })

  const perfPayments: Array<Array<{ to: string, amount: bigint }>> = []
  for (let i = 0; i < vaults.length; i++) {
    if (String(after.watermarks[i]) === String(before.watermarks[i])) {
      perfPayments.push([])
      continue
    }
    const payments = await getUpshiftPerformanceFees(options, targets[i], assets[i], perfRecipients[i])
    if (!payments.length) throw new Error(`upshift ${targets[i]}: high watermark updated but no performance fee payment found`)
    perfPayments.push(payments)
  }

  return { before, after, assets, feeCollectors, nestedShares, mgmtLogs, redemptionFees, perfPayments }
}

// depositor yield = NAV growth net of accrued management fee on the window-start supply, already net of every fee
export async function getUpshiftVaultFee(options: FetchOptions, balances: Balances, configs: Array<UpshiftVault>, breakdownFees?: boolean) {
  const vaults = configs.filter(item => options.dateString >= item.start)
  if (!vaults.length) return
  const { before, after, assets, feeCollectors, nestedShares, mgmtLogs, redemptionFees, perfPayments } = await readUpshiftWindow(options, vaults)

  for (let i = 0; i < vaults.length; i++) {
    const asset = assets[i]
    const curators = new Set(vaults[i].curatorRecipients.map(item => item.toLowerCase()))
    const supplyBefore = BigInt(before.supplies[i])
    const supplyAfter = BigInt(after.supplies[i])

    const accruedBefore = accruedManagementFee(BigInt(before.totalAssets[i]), BigInt(before.mgmtFeeBps[i]), options.fromTimestamp - 1, BigInt(before.feesTimestamps[i]))
    const accruedAfter = accruedManagementFee(BigInt(after.totalAssets[i]), BigInt(after.mgmtFeeBps[i]), options.toTimestamp, BigInt(after.feesTimestamps[i]))
    const valueBefore = BigInt(before.totalAssets[i]) - accruedBefore
    const valueAfter = BigInt(after.totalAssets[i]) - accruedAfter

    const yieldAllShares = supplyBefore > 0n && supplyAfter > 0n ? valueAfter * supplyBefore / supplyAfter - valueBefore : 0n
    const depositorYield = supplyBefore > 0n ? yieldAllShares * (supplyBefore - nestedShares[i]) / supplyBefore : 0n

    const mgmtFee = accruedAfter - accruedBefore + sumField(mgmtLogs[i], 'managementFeeAmount')
    const redemptionFee = redemptionFees[i]
    const collectorShare = curatorShareOf(feeCollectors[i], curators)
    const curatorMgmtFee = mgmtFee * collectorShare / UPSHIFT_SHARE_BASE
    const curatorRedemptionFee = redemptionFee * collectorShare / UPSHIFT_SHARE_BASE
    let perfFee = 0n
    let curatorPerfFee = 0n
    for (const payment of perfPayments[i]) {
      perfFee += payment.amount
      if (curators.has(payment.to)) curatorPerfFee += payment.amount
    }
    const otherRecipientsFee = (perfFee - curatorPerfFee) + (mgmtFee - curatorMgmtFee) + (redemptionFee - curatorRedemptionFee)

    if (breakdownFees) {
      balances.dailyFees.add(asset, depositorYield + perfFee, METRICS.UpshiftYields)
      balances.dailyFees.add(asset, mgmtFee, METRICS.UpshiftManagementFee)
      balances.dailyFees.add(asset, redemptionFee, METRICS.UpshiftRedemptionFee)
      balances.dailyRevenue.add(asset, curatorPerfFee, METRICS.UpshiftPerformanceFee)
      balances.dailyRevenue.add(asset, curatorMgmtFee, METRICS.UpshiftManagementFee)
      balances.dailyRevenue.add(asset, curatorRedemptionFee, METRICS.UpshiftRedemptionFee)
      balances.dailySupplySideRevenue.add(asset, depositorYield, METRICS.UpshiftYieldsToSuppliers)
      balances.dailySupplySideRevenue.add(asset, otherRecipientsFee, METRICS.UpshiftFeesToOtherRecipients)
    } else {
      balances.dailyFees.add(asset, depositorYield + perfFee + mgmtFee + redemptionFee, METRICS.AssetYields)
      balances.dailyRevenue.add(asset, curatorPerfFee + curatorMgmtFee + curatorRedemptionFee, METRICS.AssetYields)
      balances.dailySupplySideRevenue.add(asset, depositorYield + otherRecipientsFee, METRICS.AssetYields)
    }
  }
}

// depositor yield = value change of the window-start shares, already net of the fee shares minted at settlement
export async function getLagoonVaultFee(options: FetchOptions, balances: Balances, vaults: Array<LagoonVault>, breakdownFees?: boolean) {
  for (const { asset, depositorYield, total, curator } of await getLagoonVaultFees(options, vaults)) {
    const [managementFee, performanceFee, entryFee, exitFee] = total
    const [curatorManagementFee, curatorPerformanceFee, curatorEntryFee, curatorExitFee] = curator
    const fees = managementFee + performanceFee + entryFee + exitFee
    const curatorFees = curatorManagementFee + curatorPerformanceFee + curatorEntryFee + curatorExitFee

    if (breakdownFees) {
      balances.dailyFees.add(asset, depositorYield + performanceFee, METRICS.AssetYields)
      balances.dailyFees.add(asset, managementFee, METRIC.MANAGEMENT_FEES)
      balances.dailyFees.add(asset, entryFee + exitFee, METRIC.DEPOSIT_WITHDRAW_FEES)
      balances.dailyRevenue.add(asset, curatorPerformanceFee, METRIC.PERFORMANCE_FEES)
      balances.dailyRevenue.add(asset, curatorManagementFee, METRIC.MANAGEMENT_FEES)
      balances.dailyRevenue.add(asset, curatorEntryFee + curatorExitFee, METRIC.DEPOSIT_WITHDRAW_FEES)
      balances.dailySupplySideRevenue.add(asset, depositorYield, METRICS.AssetYields)
      balances.dailySupplySideRevenue.add(asset, fees - curatorFees, METRICS.LagoonProtocolFees)
    } else {
      balances.dailyFees.add(asset, depositorYield + fees, METRICS.AssetYields)
      balances.dailyRevenue.add(asset, curatorFees, METRICS.AssetYields)
      balances.dailySupplySideRevenue.add(asset, depositorYield + fees - curatorFees, METRICS.AssetYields)
    }
  }
}

// at each epoch settlement the vault takes feesInBps of the profit (returnedAssets - lastSavedBalance) and sends it to its treasury
async function getSpectraVaultFee(options: FetchOptions, balances: Balances, vaults: Array<SpectraVault>, breakdownFees?: boolean) {
  const targets = vaults.map(item => item.infraVault)
  const assets = await options.api.multiCall({ abi: ABI.ERC4626.asset, calls: targets })
  const epochLogs = await options.getLogs({ targets, eventAbi: ABI.spectra.EpochEnd, flatten: false })

  for (let i = 0; i < vaults.length; i++) {
    for (const log of epochLogs[i]) {
      const profit = BigInt(log.returnedAssets) - BigInt(log.lastSavedBalance)
      const fee = BigInt(log.fees)
      const curatorFee = fee * BigInt(vaults[i].curatorShareBps) / 10000n

      if (breakdownFees) {
        balances.dailyFees.add(assets[i], profit, METRICS.AssetYields)
        balances.dailyRevenue.add(assets[i], curatorFee, METRIC.PERFORMANCE_FEES)
        balances.dailySupplySideRevenue.add(assets[i], profit - fee, METRICS.AssetYields)
        balances.dailySupplySideRevenue.add(assets[i], fee - curatorFee, METRICS.SpectraProtocolFees)
      } else {
        balances.dailyFees.add(assets[i], profit, METRICS.AssetYields)
        balances.dailyRevenue.add(assets[i], curatorFee, METRICS.AssetYields)
        balances.dailySupplySideRevenue.add(assets[i], profit - curatorFee, METRICS.AssetYields)
      }
    }
  }
}

interface UpshiftSnapshot { asset_share_ratio: number, total_shares: number, underlying_price: number, snapshot_datetime: string }

function upshiftSnapshotAt(snapshots: Array<UpshiftSnapshot>, timestamp: number): UpshiftSnapshot | undefined {
  let latest: UpshiftSnapshot | undefined
  for (const snapshot of snapshots) {
    if (Date.parse(snapshot.snapshot_datetime + 'Z') / 1000 > timestamp) continue
    if (!latest || snapshot.snapshot_datetime > latest.snapshot_datetime) latest = snapshot
  }
  return latest
}

// the snapshot NAV per share is net of the performance fee, which goes to Upshift's fee recipients off-chain
async function getUpshiftApiVaultFee(options: FetchOptions, balances: Balances, vaults: Array<string>, breakdownFees?: boolean) {
  const apiVaults = await getConfig('upshift-vaults', UPSHIFT_API)
  for (const address of vaults) {
    const vault = apiVaults.find((item: any) => item.address === address)
    if (!vault) throw new Error(`upshift vault ${address} not found in the Upshift API`)
    const before = upshiftSnapshotAt(vault.historical_snapshots, options.fromTimestamp)
    const after = upshiftSnapshotAt(vault.historical_snapshots, options.toTimestamp)
    if (!before || !after || before === after) continue

    const depositorYield = (after.asset_share_ratio - before.asset_share_ratio) * before.total_shares * after.underlying_price
    const perfFeeRate = vault.weekly_performance_fee_bps / 100
    const perfFee = depositorYield > 0 ? depositorYield * perfFeeRate / (1 - perfFeeRate) : 0

    if (breakdownFees) {
      balances.dailyFees.addUSDValue(depositorYield + perfFee, METRICS.UpshiftYields)
      balances.dailySupplySideRevenue.addUSDValue(depositorYield, METRICS.UpshiftYieldsToSuppliers)
      balances.dailySupplySideRevenue.addUSDValue(perfFee, METRICS.UpshiftFeesToOtherRecipients)
    } else {
      balances.dailyFees.addUSDValue(depositorYield + perfFee, METRICS.AssetYields)
      balances.dailySupplySideRevenue.addUSDValue(depositorYield + perfFee, METRICS.AssetYields)
    }
  }
}

export function getCuratorExport(curatorConfig: CuratorConfig): SimpleAdapter {
  const methodology = curatorConfig.methodology ? curatorConfig.methodology :  {
    Fees: 'Total yields from deposited assets in all curated vaults.',
    Revenue: 'Yields are collected by curators.',
    ProtocolRevenue: 'Yields are collected by curators.',
    SupplySideRevenue: 'Yields are distributed to vaults depositors/investors.',
  }
  const breakdownMethodology = {
    Fees: {
      [METRICS.AssetYields]: 'Interest yields generated from deposited assets in all curated vaults, including both curator fees and depositor yields',
      [METRICS.MorphoYields]: 'Interest yields generated from deposited assets in Morpho',
      [METRICS.MorphoManagementFee]: 'Management fees charged on assets deposited in Morpho vaults',
      [METRICS.EulerYields]: 'Interest yields generated from deposited assets in Euler',
      [METRICS.KaminoYields]: 'Interest yields generated from deposited assets in Kamino kvaults',
      [METRICS.KaminoManagementFee]: 'Management fees charged on assets deposited in Kamino kvaults',
      [METRICS.AaveV4Yields]: 'Borrow interest paid on curated Aave V4 hubs',
      [METRICS.UpshiftYields]: 'Yield generated by curated Upshift vaults, including the performance fee taken above the high watermark',
      [METRICS.UpshiftManagementFee]: 'Management fees charged on the assets of curated Upshift vaults',
      [METRICS.UpshiftRedemptionFee]: 'Redemption fees paid by depositors leaving curated Upshift vaults that go to the fee collectors',
      [METRIC.MANAGEMENT_FEES]: 'Management fees charged on the assets of curated Lagoon vaults, minted as vault shares at settlement',
      [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Entry and exit fees charged on deposits and redemptions in curated Lagoon vaults, minted as vault shares',
      [METRICS.SiloYields]: 'Interest yields generated from deposited assets in curated Silo vaults',
    },
    Revenue: {
      [METRICS.AssetYields]: 'Portion of interest yields retained by vault curators as management and performance fees',
      [METRICS.MorphoPerformanceFee]: 'Performance fees charged from vaults in Morpho',
      [METRICS.MorphoManagementFee]: 'Management fees charged from vaults in Morpho',
      [METRICS.EulerPerformanceFee]: 'Performance fees charged from vaults in Euler',
      [METRICS.KaminoPerformanceFee]: 'Performance fees charged from Kamino kvaults',
      [METRICS.KaminoManagementFee]: 'Management fees charged from Kamino kvaults',
      [METRICS.SuperVaultPerformanceFee]: 'Curator share of performance fees charged on SuperVaults',
      [METRICS.AaveV4HubFee]: 'Curator share of the liquidity fee charged on curated Aave V4 hubs',
      [METRICS.UpshiftPerformanceFee]: 'Curator share of the performance fees paid by curated Upshift vaults',
      [METRICS.UpshiftManagementFee]: 'Curator share of the management fees charged on curated Upshift vaults',
      [METRICS.UpshiftRedemptionFee]: 'Curator share of the redemption fees paid to the fee collectors of curated Upshift vaults',
      [METRIC.PERFORMANCE_FEES]: 'Curator share of the performance fees minted by curated Lagoon vaults or paid out by curated Spectra MetaVaults at epoch settlement',
      [METRICS.SiloPerformanceFee]: 'Performance fees charged from curated Silo vaults',
      [METRIC.MANAGEMENT_FEES]: 'Curator share of the management fees minted by curated Lagoon vaults',
      [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Curator share of the entry and exit fees minted by curated Lagoon vaults',
    },
    SupplySideRevenue: {
      [METRICS.AssetYields]: 'Portion of interest yields distributed to vault depositors/investors after curator fees are deducted',
      [METRICS.MorphoYieldsToSuppliers]: 'Interest yields generated from deposited assets in Morpho distributed to suppliers',
      [METRICS.EulerYieldsToSuppliers]: 'Interest yields generated from deposited assets in Euler distributed to suppliers',
      [METRICS.KaminoYieldsToSuppliers]: 'Interest yields from Kamino kvaults distributed to suppliers',
      [METRICS.AaveV4YieldsToSuppliers]: 'Borrow interest on curated Aave V4 hubs distributed to suppliers after the liquidity fee',
      [METRICS.SuperVaultFeeToSuperform]: 'Superform share of performance fees charged on SuperVaults',
      [METRICS.AaveV4HubFeeToAave]: 'Aave DAO share of the liquidity fee charged on curated Aave V4 hubs',
      [METRICS.UpshiftYieldsToSuppliers]: 'Yield kept by depositors of curated Upshift vaults after all fees',
      [METRICS.UpshiftFeesToOtherRecipients]: 'Share of the Upshift vault fees paid to fee recipients other than the curator, such as the Upshift platform',
      [METRICS.LagoonProtocolFees]: "Lagoon protocol's share of the curated Lagoon vault fees, minted to Lagoon's fee receiver",
      [METRICS.SiloYieldsToSuppliers]: 'Interest yields from curated Silo vaults distributed to suppliers after the performance fee',
      [METRICS.SpectraProtocolFees]: "Spectra's share of the performance fees paid by curated Spectra MetaVaults",
      [METRICS.FeesToExternalCurators]: 'Vault fees paid to the external curators that manage the vaults',
    },
  }
  const exportObject: BaseAdapter = {}

  Object.entries(curatorConfig.vaults).map(([chain, vaults]) => {
    exportObject[chain] = {
      fetch: (async (options: FetchOptions) => {
        let dailyFees = options.createBalances()
        let dailyRevenue = options.createBalances()
        let dailySupplySideRevenue = options.createBalances()

        const morpho = await getMorphoVaults(options, vaults.morpho, vaults.morphoVaultOwners)
        const morphoV2 = await getMorphoVaultsV2(options, vaults.morphoV2, vaults.morphoVaultV2Owners)
        const euler = await getEulerVaults(options, vaults.euler, vaults.eulerVaultOwners)
        const externalCuratorMorpho = vaults.externalCuratorMorpho ?? []
        const excluded = morpho.length || morphoV2.length || euler.length || externalCuratorMorpho.length
          ? await getBlacklistedVaultsForChain(options)
          : new Set<string>()
        const isIncluded = (vault: string) => !excluded.has(vault.toLowerCase())
        const morphoVaults = morpho.filter(isIncluded)
        const morphoVaultsV2 = morphoV2.filter(isIncluded)
        const externalCuratorMorphoVaults = externalCuratorMorpho.filter(isIncluded)
        const eulerVaults = euler.filter(isIncluded)

        const getMorphoBalances = async (v1Vaults: Array<string>, v2Vaults: Array<string> = []) => {
          const balances = {
            dailyFees: options.createBalances(),
            dailyRevenue: options.createBalances(),
            dailySupplySideRevenue: options.createBalances(),
          }
          if (v1Vaults.length > 0) {
            await getMorphoVaultFee(options, balances, v1Vaults, curatorConfig.breakdownFees)
          }
          if (v2Vaults.length > 0) {
            await getMorphoVaultV2Fee(options, balances, v2Vaults, curatorConfig.breakdownFees)
          }
          for (const token of await getExcludedAssets(options.chain, options.dateString)) {
            balances.dailyFees.removeTokenBalance(token)
            balances.dailyRevenue.removeTokenBalance(token)
            balances.dailySupplySideRevenue.removeTokenBalance(token)
          }
          return balances
        }

        if (morphoVaults.length || morphoVaultsV2.length) {
          const morphoBalances = await getMorphoBalances(morphoVaults, morphoVaultsV2)
          dailyFees.addBalances(morphoBalances.dailyFees)
          dailyRevenue.addBalances(morphoBalances.dailyRevenue)
          dailySupplySideRevenue.addBalances(morphoBalances.dailySupplySideRevenue)
        }
        if (externalCuratorMorphoVaults.length > 0) {
          const externalBalances = await getMorphoBalances(externalCuratorMorphoVaults)
          dailyFees.addBalances(externalBalances.dailyFees)
          dailySupplySideRevenue.addBalances(externalBalances.dailySupplySideRevenue)
          dailySupplySideRevenue.addBalances(externalBalances.dailyRevenue, METRICS.FeesToExternalCurators)
        }

        if (eulerVaults.length > 0) {
          await getEulerVaultFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, eulerVaults, curatorConfig.breakdownFees)
        }
        if (vaults.kaminoVaults && vaults.kaminoVaults.length > 0) {
          await getKaminoVaultFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, vaults.kaminoVaults, curatorConfig.breakdownFees)
        }
        if (vaults.superVaults) {
          for (const vault of await getSuperVaultCuratorFees(options, vaults.superVaults)) {
            dailyFees.add(vault.asset, vault.profit, METRICS.AssetYields)
            dailyRevenue.add(vault.asset, vault.curatorFee, METRICS.SuperVaultPerformanceFee)
            dailySupplySideRevenue.add(vault.asset, vault.depositorYield, METRICS.AssetYields)
            dailySupplySideRevenue.add(vault.asset, vault.superformFee, METRICS.SuperVaultFeeToSuperform)
          }
        }
        if (vaults.aaveV4Hubs && vaults.aaveV4Hubs.length > 0) {
          await getAaveV4HubFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, vaults.aaveV4Hubs, curatorConfig.breakdownFees)
        }
        if (vaults.upshiftVaults && vaults.upshiftVaults.length > 0) {
          await getUpshiftVaultFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, vaults.upshiftVaults, curatorConfig.breakdownFees)
        }
        if (vaults.lagoonVaults && vaults.lagoonVaults.length > 0) {
          await getLagoonVaultFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, vaults.lagoonVaults, curatorConfig.breakdownFees)
        }
        if (vaults.siloVaults && vaults.siloVaults.length > 0) {
          await getMorphoVaultFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, vaults.siloVaults, curatorConfig.breakdownFees, SILO_LABELS)
        }
        if (vaults.spectraVaults && vaults.spectraVaults.length > 0) {
          await getSpectraVaultFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, vaults.spectraVaults, curatorConfig.breakdownFees)
        }
        if (vaults.upshiftApiVaults && vaults.upshiftApiVaults.length > 0) {
          await getUpshiftApiVaultFee(options, { dailyFees, dailyRevenue, dailySupplySideRevenue }, vaults.upshiftApiVaults, curatorConfig.breakdownFees)
        }
        if (curatorConfig.externalCurators) {
          dailySupplySideRevenue.addBalances(dailyRevenue, METRICS.FeesToExternalCurators)
          dailyRevenue = options.createBalances()
        }

        const blacklistedTokensForChain = blacklistedTokens[options.chain]?.filter(token => options.dateString >= token.from)?.map(token => token.token) ?? []

        if (blacklistedTokensForChain.length > 0) {
          for (const token of blacklistedTokensForChain) {
            dailyFees.removeTokenBalance(token)
            dailyRevenue.removeTokenBalance(token)
            dailySupplySideRevenue.removeTokenBalance(token)
          }
        }

        return {
          dailyFees,
          dailyRevenue,
          dailyProtocolRevenue: dailyRevenue,
          dailySupplySideRevenue,
        }
      }),
      start: vaults.start,
      deadFrom: vaults.deadFrom,
    }
  })

  return {
    version: 2,
    methodology,
    breakdownMethodology: { ...breakdownMethodology, ProtocolRevenue: breakdownMethodology.Revenue },
    ...(curatorConfig.doublecounted ? { doublecounted: true } : {}),
    ...(curatorConfig.pullHourly ? { pullHourly: true } : {}),
    adapter: exportObject,
    allowNegativeValue: true, // we allow negative fees for vaults because vaults can make yields or make loss too
  }
}
