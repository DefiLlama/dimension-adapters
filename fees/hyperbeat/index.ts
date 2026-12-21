import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

const totalSupplyAbi = "function totalSupply() external view returns (uint256)";
const exchangeRateMidasAbi = "function lastAnswer() external view returns (int256)";
const exchangeRateUpshiftAbi = "function latestAnswer() external view returns (int256)";
const getRateAbi = "function getRate() external view returns (uint256)";

const LIQUID_LABEL = "Liquid Vault Yields";
const RATE_LABEL = "Rate-Priced Vault Yields";

interface IStandaloneVault {
  address: string;
  assetCoingeckoId: string;
  priceFeed: string;
  priceFeedAbi: string;
  performanceFeeRate: number,
}

// vault addresses and performance fees: Hyperbeat team, https://docs.hyperbeat.org/hyperbeat-earn
const StandaloneVaults: Array<IStandaloneVault> = [
  {
    address: '0x441794D6a8F9A3739F5D4E98a728937b33489D29', // liquidHYPE
    priceFeed: '0x1CeaB703956e24b18a0AF6b272E0bF3F499aCa0F',
    assetCoingeckoId: 'hyperliquid',
    priceFeedAbi: exchangeRateMidasAbi,
    performanceFeeRate: 0.15,
  },
  {
    address: '0x96C6cBB6251Ee1c257b2162ca0f39AA5Fa44B1FB',
    priceFeed: '0xDb924A25BfF353f98B066F692c38C3cFacb3a601',
    assetCoingeckoId: 'hyperliquid',
    priceFeedAbi: exchangeRateUpshiftAbi,
    performanceFeeRate: 0.15,
  },
  {
    address: '0xc061d38903b99aC12713B550C2CB44B221674F94', // UBTC vault
    priceFeed: '0x9ED559c2Ad1562aE8e919691A84A3320f547B248',
    assetCoingeckoId: 'unit-bitcoin',
    priceFeedAbi: exchangeRateUpshiftAbi,
    performanceFeeRate: 0.15,
  },
  {
    address: '0xD66d69c288d9a6FD735d7bE8b2e389970fC4fD42', // wVLP
    assetCoingeckoId: 'usd-coin',
    priceFeed: '0xa9ffe62e785324cb39cb5e2b3ef713674391d31f',
    priceFeedAbi: exchangeRateMidasAbi,
    performanceFeeRate: 0.20,
  },
]

interface IGetRateVault {
  address: string;
  pricer: string;
  assetCoingeckoId: string;
  shareDecimals: number;
  performanceFeeRate: number;
}

// vault addresses and performance fees: Hyperbeat team, https://docs.hyperbeat.org/hyperbeat-earn
const getRateVaults: Array<IGetRateVault> = [
  { address: '0x81e064d0eB539de7c3170EDF38C1A42CBd752A76', pricer: '0x5eD0eC0b0643dAB621Dc814C8D058e161b9b884b', assetCoingeckoId: 'hyperliquid', shareDecimals: 18, performanceFeeRate: 0.20 }, // lstHYPE
  { address: '0x5e105266db42f78FA814322Bce7f388B4C2e61eb', pricer: '0x3636a26ec1d512c5eCff42F7Adaa5cE7964C6579', assetCoingeckoId: 'usdt0', shareDecimals: 18, performanceFeeRate: 0.20 }, // hbUSDT
  { address: '0x057ced81348D57Aad579A672d521d7b4396E8a61', pricer: '0xe0995A641d454c149E6C808BAA37Cb2B38763316', assetCoingeckoId: 'usd-coin', shareDecimals: 18, performanceFeeRate: 0.20 }, // hbUSDC
  { address: '0x9065E3153B1393Bb5f76520cdc1e08E49eb04B03', pricer: '0x5362454e5648C6Ac7F03969E8a62CFc61F99b9D6', assetCoingeckoId: 'usd-coin', shareDecimals: 6, performanceFeeRate: 0.10 }, // masterUSD
  { address: '0x949a7250Bb55Eb79BC6bCC97fCd1C473DB3e6F29', pricer: '0x5100Aee934F0EE05FA78B03114a068Da18aFEd8D', assetCoingeckoId: 'usd-coin', shareDecimals: 18, performanceFeeRate: 0.20 }, // dnHYPE
  { address: '0x8858a307a85982c2b3cb2ace1720237f2f09c39b', pricer: '0x58F6138DB540D0f5bfB24Fd9b17db54694a92ea6', assetCoingeckoId: 'usd-coin', shareDecimals: 18, performanceFeeRate: 0.15 }, // dnPUMP
  { address: '0x6EB6724D8D3D4FF9E24d872E8c38403169dC05f8', pricer: '0x988E3E2C26840F2cAe2c5fB55fAeb5e59CE1A597', assetCoingeckoId: 'tether-gold-tokens', shareDecimals: 18, performanceFeeRate: 0.10 }, // hbXAUt
]

const multiCallRatesByAbi = async (apiInstance: any, calls: Array<{ target: string; abi: string }>) => {
  const out: any[] = new Array(calls.length);
  const byAbi = new Map<string, number[]>();
  calls.forEach((c, i) => {
    if (!byAbi.has(c.abi)) byAbi.set(c.abi, []);
    byAbi.get(c.abi)!.push(i);
  });
  for (const [abi, idxs] of byAbi) {
    const res = await apiInstance.multiCall({ abi, calls: idxs.map((i) => calls[i].target), permitFailure: true });
    idxs.forEach((idx, j) => { out[idx] = res[j]; });
  }
  return out;
};

const fetch = async (options: FetchOptions) => {
  const { api, fromApi, toApi } = options;

  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  const [stdSupplies, stdBefore, stdAfter] = await Promise.all([
    api.multiCall({ abi: totalSupplyAbi, calls: StandaloneVaults.map((v) => v.address), permitFailure: true }),
    multiCallRatesByAbi(fromApi, StandaloneVaults.map((v) => ({ target: v.priceFeed, abi: v.priceFeedAbi }))),
    multiCallRatesByAbi(toApi, StandaloneVaults.map((v) => ({ target: v.priceFeed, abi: v.priceFeedAbi }))),
  ])
  StandaloneVaults.forEach((vault, i) => {
    const totalAssets = stdSupplies[i], rateBefore = stdBefore[i], rateAfter = stdAfter[i]
    if (totalAssets && rateBefore && rateAfter) {
      const growthRate = (rateAfter - rateBefore) / 1e8
      const supplySideRevenue = (totalAssets / 1e18) * growthRate
      const protocolRevenue = Math.max(0, (supplySideRevenue / (1 - vault.performanceFeeRate)) - supplySideRevenue)
      dailyFees.addCGToken(vault.assetCoingeckoId, supplySideRevenue + protocolRevenue, LIQUID_LABEL)
      dailySupplySideRevenue.addCGToken(vault.assetCoingeckoId, supplySideRevenue, LIQUID_LABEL)
      dailyRevenue.addCGToken(vault.assetCoingeckoId, protocolRevenue, 'Performance Fees on Liquid Yields')
    }
  })

  const [rateSupplies, rateBefore, rateAfter] = await Promise.all([
    api.multiCall({ abi: totalSupplyAbi, calls: getRateVaults.map((v) => v.address), permitFailure: true }),
    fromApi.multiCall({ abi: getRateAbi, calls: getRateVaults.map((v) => v.pricer), permitFailure: true }),
    toApi.multiCall({ abi: getRateAbi, calls: getRateVaults.map((v) => v.pricer), permitFailure: true }),
  ])
  getRateVaults.forEach((vault, i) => {
    const totalSupply = rateSupplies[i], rb = rateBefore[i], ra = rateAfter[i]
    if (totalSupply && rb && ra) {
      const growthRate = (ra - rb) / 1e8
      const shares = totalSupply / 10 ** vault.shareDecimals
      const supplySideRevenue = shares * growthRate
      const protocolRevenue = Math.max(0, (supplySideRevenue / (1 - vault.performanceFeeRate)) - supplySideRevenue)
      dailyFees.addCGToken(vault.assetCoingeckoId, supplySideRevenue + protocolRevenue, RATE_LABEL)
      dailySupplySideRevenue.addCGToken(vault.assetCoingeckoId, supplySideRevenue, RATE_LABEL)
      dailyRevenue.addCGToken(vault.assetCoingeckoId, protocolRevenue, 'Performance Fees on Rate-Priced Yields')
    }
  })

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  methodology: {
    Fees: "Yield generated by Hyperbeat Earn's Liquid and getRate vaults (excluding beHYPE). The Morpho vaults shown in the Hyperbeat app are run by their curators (Gauntlet, MEV Capital, Hyperithm, Re7, Relend) and are not counted here.",
    Revenue: "Performance-fee share of vault yield kept by Hyperbeat.",
    ProtocolRevenue: "Performance-fee share of vault yield kept by Hyperbeat.",
    SupplySideRevenue: "Vault yield distributed to depositors.",
  },
  breakdownMethodology: {
    Fees: {
      [LIQUID_LABEL]: "Yield generated by Hyperbeat Liquid vaults (priced via their exchange-rate feed).",
      [RATE_LABEL]: "Yield generated by Hyperbeat vaults priced via their getRate() oracle.",
    },
    Revenue: {
      'Performance Fees on Liquid Yields': "Performance-fee share of Liquid vault yield kept by Hyperbeat.",
      'Performance Fees on Rate-Priced Yields': "Performance-fee share of getRate vault yield kept by Hyperbeat.",
    },
    SupplySideRevenue: {
      [LIQUID_LABEL]: "Liquid vault yield distributed to depositors.",
      [RATE_LABEL]: "getRate vault yield distributed to depositors.",
    },
  },
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: '2025-06-01',
  allowNegativeValue: true, // a vault's exchange rate can fall over a window
};

export default adapter;
