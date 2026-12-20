import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getCuratorExport } from "../../helpers/curators";

const totalSupplyAbi = "function totalSupply() external view returns (uint256)";
const exchangeRateMidasAbi = "function lastAnswer() external view returns (int256)";
const exchangeRateUpshiftAbi = "function latestAnswer() external view returns (int256)";
const getRateAbi = "function getRate() external view returns (uint256)";

// Revenue-stream breakdown labels (Earn vaults grouped by how they're priced).
const MORPHO_LABEL = "Morpho Curated Vault Yields";
const LIQUID_LABEL = "Liquid Vault Yields";
const RATE_LABEL = "Rate-Priced Vault Yields";
const MORPHO_CURATOR_FEE_LABEL = "Morpho Curator Performance Fees";

interface IStandaloneVault {
  address: string;
  assetCoingeckoId: string;
  priceFeed: string;
  priceFeedAbi: string;
  performanceFeeRate: number, // 0.1 -> 10%
}

// Vaults priced from a separate exchange-rate price feed (no getRate() pricer).
// Vault docs: https://docs.hyperbeat.org/hyperbeat-earn ; performance fees per Hyperbeat team.
const StandaloneVaults: Array<IStandaloneVault> = [
  // https://docs.hyperbeat.org/hyperbeat-earn/hype-vault (liquidHYPE)
  {
    address: '0x441794D6a8F9A3739F5D4E98a728937b33489D29',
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
  // https://docs.hyperbeat.org/hyperbeat-earn/ubtc-vault
  {
    address: '0xc061d38903b99aC12713B550C2CB44B221674F94',
    priceFeed: '0x9ED559c2Ad1562aE8e919691A84A3320f547B248',
    assetCoingeckoId: 'unit-bitcoin',
    priceFeedAbi: exchangeRateUpshiftAbi,
    performanceFeeRate: 0.15,
  },
  // wVLP (Hyperbeat VLP vault). Source: Hyperbeat; https://docs.hyperbeat.org/hyperbeat-earn
  {
    address: '0xD66d69c288d9a6FD735d7bE8b2e389970fC4fD42',
    assetCoingeckoId: 'usd-coin',
    priceFeed: '0xa9ffe62e785324cb39cb5e2b3ef713674391d31f',
    priceFeedAbi: exchangeRateMidasAbi,
    performanceFeeRate: 0.20,
  },
]

interface IGetRateVault {
  address: string;            // vault share token
  pricer: string;             // contract exposing getRate() (8 decimals, base-asset per share)
  assetCoingeckoId: string;   // base asset, yield is denominated in it
  shareDecimals: number;
  performanceFeeRate: number; // 0.1 -> 10%
}

// Vaults whose share->asset rate is read from their getRate() pricer. getRate()
// is the rate depositors actually realize (no rebase), so daily yield =
// totalSupply * (getRate growth). Protocol fee is grossed up from that net yield.
// Each entry is { vault share token, its getRate pricer, base-asset coingecko id }.
// Addresses & performance fees per Hyperbeat team; docs https://docs.hyperbeat.org/hyperbeat-earn
const getRateVaults: Array<IGetRateVault> = [
  { address: '0x81e064d0eB539de7c3170EDF38C1A42CBd752A76', pricer: '0x5eD0eC0b0643dAB621Dc814C8D058e161b9b884b', assetCoingeckoId: 'hyperliquid', shareDecimals: 18, performanceFeeRate: 0.20 }, // lstHYPE
  { address: '0x5e105266db42f78FA814322Bce7f388B4C2e61eb', pricer: '0x3636a26ec1d512c5eCff42F7Adaa5cE7964C6579', assetCoingeckoId: 'usdt0', shareDecimals: 18, performanceFeeRate: 0.20 }, // hbUSDT
  { address: '0x057ced81348D57Aad579A672d521d7b4396E8a61', pricer: '0xe0995A641d454c149E6C808BAA37Cb2B38763316', assetCoingeckoId: 'usd-coin', shareDecimals: 18, performanceFeeRate: 0.20 }, // hbUSDC
  { address: '0x9065E3153B1393Bb5f76520cdc1e08E49eb04B03', pricer: '0x5362454e5648C6Ac7F03969E8a62CFc61F99b9D6', assetCoingeckoId: 'usd-coin', shareDecimals: 6, performanceFeeRate: 0.10 }, // masterUSD
  { address: '0x949a7250Bb55Eb79BC6bCC97fCd1C473DB3e6F29', pricer: '0x5100Aee934F0EE05FA78B03114a068Da18aFEd8D', assetCoingeckoId: 'usd-coin', shareDecimals: 18, performanceFeeRate: 0.20 }, // dnHYPE
  { address: '0x8858a307a85982c2b3cb2ace1720237f2f09c39b', pricer: '0x58F6138DB540D0f5bfB24Fd9b17db54694a92ea6', assetCoingeckoId: 'usd-coin', shareDecimals: 18, performanceFeeRate: 0.15 }, // dnPUMP
  { address: '0x6EB6724D8D3D4FF9E24d872E8c38403169dC05f8', pricer: '0x988E3E2C26840F2cAe2c5fB55fAeb5e59CE1A597', assetCoingeckoId: 'tether-gold-tokens', shareDecimals: 18, performanceFeeRate: 0.10 }, // hbXAUt
]

// Morpho vaults on HyperEVM listed in Hyperbeat Earn and counted under no curator listing. Their curators own them and
// receive the performance fee (Relend rUSDC, Re7 USDT0, Re7 HYPE), so the fee is supply side, not Hyperbeat revenue.
// Not listed, because another listing counts them: Gauntlet's vaults (gtUSDT0, gtUSDe, gtUSDCc, gtwHYPE, gtuETH) in
// fees/gauntlet, and the MEV Capital (USR, USDT0, HYPE, USDC) and Hyperithm (USDT0, HYPE) vaults in factory/curators.
const MORPHO_VAULTS = [
  '0x4346C98E690c17eFbB999aE8e1dA96B089bE320b',
  '0x182b318A8F1c7C92a7884e469442a610B0e69ed2',
  '0x51F64488d03D8B210294dA2BF70D5db0Bc621B0c',
];

// Batch reads of an exchange-rate getter across calls that may use different ABIs,
// grouping by ABI so each group is a single multiCall.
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

const curatorAdapter = getCuratorExport({
  vaults: {
    [CHAIN.HYPERLIQUID]: {
      morpho: MORPHO_VAULTS,
    },
  }
})

const fetch = async (options: FetchOptions) => {
  const { api, fromApi, toApi } = options;
  const { dailyFees: morphoDailyFees, dailyRevenue: morphoDailyRevenue, dailySupplySideRevenue: morphoDailySupplySideRevenue } = await (curatorAdapter.adapter as any)[options.chain].fetch(options);

  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  // Morpho curated vaults (fees computed by the curator helper)
  // the performance fee is paid to each vault's curator, so it is supply side
  dailyFees.addCGToken('usd-coin', await morphoDailyFees.getUSDValue(), MORPHO_LABEL)
  dailySupplySideRevenue.addCGToken('usd-coin', await morphoDailyRevenue.getUSDValue(), MORPHO_CURATOR_FEE_LABEL)
  dailySupplySideRevenue.addCGToken('usd-coin', await morphoDailySupplySideRevenue.getUSDValue(), MORPHO_LABEL)

  // Price-feed based vaults (no getRate pricer) — batched reads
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

  // getRate() based vaults — batched reads. yield = totalSupply * (getRate growth), in base asset.
  const [rateSupplies, rateBefore, rateAfter] = await Promise.all([
    api.multiCall({ abi: totalSupplyAbi, calls: getRateVaults.map((v) => v.address), permitFailure: true }),
    fromApi.multiCall({ abi: getRateAbi, calls: getRateVaults.map((v) => v.pricer), permitFailure: true }),
    toApi.multiCall({ abi: getRateAbi, calls: getRateVaults.map((v) => v.pricer), permitFailure: true }),
  ])
  getRateVaults.forEach((vault, i) => {
    const totalSupply = rateSupplies[i], rb = rateBefore[i], ra = rateAfter[i]
    if (totalSupply && rb && ra) {
      const growthRate = (ra - rb) / 1e8 // change in base-asset (human) per share
      const shares = totalSupply / 10 ** vault.shareDecimals
      const supplySideRevenue = shares * growthRate // base-asset, human units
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
    Fees: "Yield generated by Hyperbeat Earn vaults (Liquid/Morpho/getRate vaults, excluding beHYPE).",
    Revenue: "Performance-fee share of Liquid and getRate vault yield kept by Hyperbeat.",
    ProtocolRevenue: "Performance-fee share of Liquid and getRate vault yield kept by Hyperbeat.",
    SupplySideRevenue: "Vault yield distributed to depositors, plus the performance fee of the Morpho vaults paid to their curators.",
  },
  breakdownMethodology: {
    Fees: {
      [MORPHO_LABEL]: "Yield generated by the Relend and Re7 Morpho vaults listed in Hyperbeat Earn. The Gauntlet, MEV Capital and Hyperithm vaults it lists are counted under those curators.",
      [LIQUID_LABEL]: "Yield generated by Hyperbeat Liquid vaults (priced via their exchange-rate feed).",
      [RATE_LABEL]: "Yield generated by Hyperbeat vaults priced via their getRate() oracle.",
    },
    Revenue: {
      'Performance Fees on Liquid Yields': "Performance-fee share of Liquid vault yield kept by Hyperbeat.",
      'Performance Fees on Rate-Priced Yields': "Performance-fee share of getRate vault yield kept by Hyperbeat.",
    },
    SupplySideRevenue: {
      [MORPHO_LABEL]: "Relend and Re7 Morpho vault yield distributed to depositors.",
      [MORPHO_CURATOR_FEE_LABEL]: "Performance fee of the Morpho curated vaults, paid to each vault's curator (Relend, Re7), not to Hyperbeat.",
      [LIQUID_LABEL]: "Liquid vault yield distributed to depositors.",
      [RATE_LABEL]: "getRate vault yield distributed to depositors.",
    },
  },
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: '2025-06-01',
  allowNegativeValue: true,
};

export default adapter;
