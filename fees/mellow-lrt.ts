import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getERC4626VaultsInfo } from "../helpers/erc4626";
import { getConfig } from "../helpers/cache";
import { METRIC } from "../helpers/metrics";

const chainConfig: Record<string, Record<string, string | number>> = {
  [CHAIN.ETHEREUM]: { chainId: 1, start: '2024-09-01' },
  [CHAIN.BSC]: { chainId: 56, start: '2025-07-27' },
  // [CHAIN.MONAD]: { chainId: 143, start: '2025-11-21' }, // only a Core vault on Monad, counted in fees/mellow-core.ts
  [CHAIN.FRAXTAL]: { chainId: 252, start: '2025-07-18' },
  [CHAIN.LISK]: { chainId: 1135, start: '2025-05-13' },
}

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  // Core vault fees (the only revenue this adapter used to record) are counted under Mellow Core now
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const currentChainId = chainConfig[options.chain].chainId;

  const vaults = await getConfig('mellow', 'https://api.mellow.finance/v1/vaults');
  if (!Array.isArray(vaults) || vaults.length === 0) throw new Error('mellow vault list is empty');

  // core-vault and dvv-vault are Mellow Core (fees/mellow-core.ts, like the TVL adapter mellow-protocol-core)
  const restakingVaults = vaults.filter((vault: any) => vault.chain_id === currentChainId && vault.type !== 'core-vault' && vault.type !== 'dvv-vault').map((vault: any) => vault.address);

  const vaultInfosOld = await getERC4626VaultsInfo(options.fromApi, restakingVaults);
  const vaultInfosNew = await getERC4626VaultsInfo(options.toApi, restakingVaults);

  for (const [vault, vaultInfoOld] of Object.entries(vaultInfosOld)) {
    const vaultInfoNew = vaultInfosNew[vault]
    if (vaultInfoOld && vaultInfoNew) {
      // convertToAssets reverts while a vault's oracle is stale ("Oracle: stale value", e.g. 0xc8e046fe... on BSC,
      // 2026-12-07 14:00-18:00 UTC) and the helper returns 0 for it. No price move can be measured in such a window,
      // so the vault is skipped: counting the 0 as a price would book its whole supply as yield.
      if (!vaultInfoOld.assetsPerShare || !vaultInfoNew.assetsPerShare) continue
      const vaultRateIncrease = vaultInfoNew.assetsPerShare - vaultInfoOld.assetsPerShare
      if (vaultRateIncrease > 0) {
        dailyFees.add(vaultInfoOld.asset, vaultInfoOld.totalSupply * vaultRateIncrease / BigInt(1e18),METRIC.ASSETS_YIELDS);
        dailySupplySideRevenue.add(vaultInfoOld.asset, vaultInfoOld.totalSupply * vaultRateIncrease / BigInt(1e18), METRIC.ASSETS_YIELDS);
      }
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue
  }
}

const methodology = {
  Fees: "Fees generated from staking assets in LRT vaults.",
  Revenue: "No protocol fee is tracked for restaking vaults; Mellow Core vault fees are counted under Mellow Core.",
  ProtocolRevenue: "No protocol fee is tracked for restaking vaults; Mellow Core vault fees are counted under Mellow Core.",
  SupplySideRevenue: "Yields distributed to supply side depositors",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology: {
    Fees: {
      [METRIC.ASSETS_YIELDS]: "Fees generated from staking assets in LRT vaults",
    },
    SupplySideRevenue: {
      [METRIC.ASSETS_YIELDS]: "Yields distributed to depositors",
    }
  }
};

export default adapter;
