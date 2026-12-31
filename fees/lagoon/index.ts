import { METRIC } from "../../helpers/metrics";
import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { InfraConfigs } from "./config";
import { CHAIN } from "../../helpers/chains";
import { getLagoonFeesByAddress } from "../../helpers/lagoon";

// docs: https://docs.lagoon.finance/vault/fees
// Lagoon allows curators to deploy vaults - where users can deposit and earn yields
// curators can config and share of yield from performance and management fees
// on top of that, Lagoon can earn up to 30% of those fees as protocol revenue 

const BLACKLISTED_VAULTS: Record<string, Array<string>> = {
  [CHAIN.BASE]: [
    "0xce6b93E4408033975E8824370ea6FDBA90C4739f", // TruMarket: share price spike, excluded in #6076
    "0xD2685507978190F4A49048732D0039c924c2451F", // Test Plupen: test vault, NAV cut by 99% on 2026-05-11
    "0xd730f24d993398d29dbaa537b6e1bd71a55df775", // Lemiral MetaVault: test vault with a fake NAV
  ],
  [CHAIN.ETHEREUM]: [
    // CCM Hedged ETH: USD-hedged NAV priced in WETH, so its share price moves against ETH, not with yield
    "0xCCaE58287955fB468f8a7c8b345A976Cf6e12E6E",
    // Odyssey Stablecoins Discretionary: abandoned on its first day, after the same deposit was settled several times
    "0xea5e87d05c883fb51c2437466e003811001a2e25",
    "0xb993c32f578e5156369330787cf8c8fe033bf40e", // Noon STS USDC: test vault, NAV set to 199,999 USDC with 2.2 shares out
    "0xfc5d859cdbb1e986cac4d77e8e43a6ebee3fc4b8", // Lockstep: emptied and restarted at a new share price within one hour
    "0xaf80869c76f7c9a31c757960d60b2ebde68234c9", // Test vault: wrong NAVs entered, e.g. 1,000,000 USDC instead of 67 on 2026-03-25
    "0xDe7CFf032D453Ce6B0a796043E75d380Df258812", // TAC 9S ETH: held almost only by 9Summits Flagship ETH, which already counts its yield
    // smartDCA vaults: USDC-priced NAV that follows the BTC price, so it moves with the market, not with yield
    "0xeee210457620c065a23ead4ade27d54234d2d43e", // fsmartDCA
    "0x6c8dc1bf9b5945543bcb046b1e6ab258e57b33d2", // esmartBTC
    "0x29bac08f328f03d7ab36b8ba7aed48153d3afe5c", // ismartDCA
    "0xa65bb6b69427fc3bc00d3479e358efd9c60cdc4b", // gsmartDCA
    "0xbe4e5fc9f717ab9d235dd10704350ff42b1c2f71", // ffsmartDCA
  ],
}

const Abis = {
  ProxyDeployedEvent: 'event ProxyDeployed(address proxy, address deployer)',
  BeaconProxyDeployedEvent: 'event BeaconProxyDeployed(address proxy, address deployer)',
}

const METRICS = {
  ASSETS_YIELDS: METRIC.ASSETS_YIELDS,
  ASSETS_YIELDS_LP: 'Assets Yields To Suppliers',
  PERFORMANCE_FEES: METRIC.PERFORMANCE_FEES,
  MANAGEMENT_FEES: METRIC.MANAGEMENT_FEES,
  DEPOSIT_WITHDRAW_FEES: METRIC.DEPOSIT_WITHDRAW_FEES,
  CURATORS_FEES: METRIC.CURATORS_FEES,
}

// a vault is closed by setting its NAV to 0 or almost 0 while shares are still out: one share (1e18) is then worth less than one unit of the asset
const hasSharePrice = (assets: string, supply: string) => Number(supply) > 0 && Number(assets) * 1e18 / Number(supply) >= 1;

// a vault whose supply and NAV both stayed the same earned nothing and minted no fee, so its logs are not read
async function getSettledVaults(options: FetchOptions): Promise<Array<string>> {
  let vaults: Array<string> = InfraConfigs[options.chain].vaults;
  for (const factory of InfraConfigs[options.chain].factories) {
    const events = await options.getLogs({
      eventAbi: factory.isBeacon ? Abis.BeaconProxyDeployedEvent : Abis.ProxyDeployedEvent,
      target: factory.address,
      cacheInCloud: true,
      fromBlock: factory.fromBlock,
    });
    vaults = vaults.concat(events.map((e: any) => e.proxy))
  }
  const blacklist = (BLACKLISTED_VAULTS[options.chain] ?? []).map(vault => vault.toLowerCase());
  const uniqueVaults = [...new Set(vaults.map(vault => vault.toLowerCase()))];
  const calls = uniqueVaults.filter(vault => !blacklist.includes(vault));

  // permitFailure: a factory proxy may not exist yet, or not be initialized
  const suppliesBefore = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls, permitFailure: true });
  const suppliesAfter = await options.toApi.multiCall({ abi: 'uint256:totalSupply', calls, permitFailure: true });
  const assetsBefore = await options.fromApi.multiCall({ abi: 'uint256:totalAssets', calls, permitFailure: true });
  const assetsAfter = await options.toApi.multiCall({ abi: 'uint256:totalAssets', calls, permitFailure: true });
  return calls.filter((_, i) => {
    if (suppliesBefore[i] === suppliesAfter[i] && assetsBefore[i] === assetsAfter[i]) return false;
    return hasSharePrice(assetsBefore[i], suppliesBefore[i]) && hasSharePrice(assetsAfter[i], suppliesAfter[i]);
  });
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  for (const { asset, depositorYield, total, curator } of await getLagoonFeesByAddress(options, await getSettledVaults(options))) {
    const [managementFee, performanceFee, entryFee, exitFee] = total;
    const [curatorManagementFee, curatorPerformanceFee, curatorEntryFee, curatorExitFee] = curator;

    dailyFees.add(asset, depositorYield + performanceFee, METRICS.ASSETS_YIELDS);
    dailyFees.add(asset, managementFee, METRICS.MANAGEMENT_FEES);
    dailyFees.add(asset, entryFee + exitFee, METRICS.DEPOSIT_WITHDRAW_FEES);

    dailySupplySideRevenue.add(asset, depositorYield, METRICS.ASSETS_YIELDS_LP);
    dailySupplySideRevenue.add(asset, curatorManagementFee + curatorPerformanceFee + curatorEntryFee + curatorExitFee, METRICS.CURATORS_FEES);

    dailyRevenue.add(asset, performanceFee - curatorPerformanceFee, METRICS.PERFORMANCE_FEES);
    dailyRevenue.add(asset, managementFee - curatorManagementFee, METRICS.MANAGEMENT_FEES);
    dailyRevenue.add(asset, entryFee + exitFee - curatorEntryFee - curatorExitFee, METRICS.DEPOSIT_WITHDRAW_FEES);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  }
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: InfraConfigs,
  allowNegativeValue: true, // vaults can lose money: a falling share price is a loss for depositors
  methodology: {
    Fees: 'Yield (or loss) of all Lagoon vaults plus the management, performance, entry and exit fees they take, without vaults that are being emptied or closed and a few that reported a wrong value or follow a crypto price.',
    Revenue: 'Lagoon\'s share of the management, performance, entry and exit fees.',
    ProtocolRevenue: 'Lagoon\'s share of the management, performance, entry and exit fees.',
    SupplySideRevenue: 'Yield (or loss) left to depositors after all fees, plus the curators\' share of the fees.',
  },
  breakdownMethodology: {
    Fees: {
      [METRICS.ASSETS_YIELDS]: 'Yield of the vaults after management fees and before performance fees; losses are negative.',
      [METRICS.MANAGEMENT_FEES]: 'Management fees taken by vaults, curators\' and Lagoon\'s shares together.',
      [METRICS.DEPOSIT_WITHDRAW_FEES]: 'Entry and exit fees taken by vaults, curators\' and Lagoon\'s shares together.',
    },
    Revenue: {
      [METRICS.PERFORMANCE_FEES]: 'Lagoon\'s share of performance fees.',
      [METRICS.MANAGEMENT_FEES]: 'Lagoon\'s share of management fees.',
      [METRICS.DEPOSIT_WITHDRAW_FEES]: 'Lagoon\'s share of entry and exit fees.',
    },
    ProtocolRevenue: {
      [METRICS.PERFORMANCE_FEES]: 'Lagoon\'s share of performance fees.',
      [METRICS.MANAGEMENT_FEES]: 'Lagoon\'s share of management fees.',
      [METRICS.DEPOSIT_WITHDRAW_FEES]: 'Lagoon\'s share of entry and exit fees.',
    },
    SupplySideRevenue: {
      [METRICS.ASSETS_YIELDS_LP]: 'Yield (or loss) left to depositors after all fees.',
      [METRICS.CURATORS_FEES]: 'Curators\' share of management, performance, entry and exit fees.',
    },
  }
};

export default adapter;
