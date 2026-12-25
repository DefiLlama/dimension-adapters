import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

const BPS_DENOMINATOR = 10000;

// Platform 0.20% + Liquidity 0.20% to OpenTrade, Advisor 0.10% to Five Sigma: https://docs.opentrade.io/stablecoin-yield-vaults/product-overview/interest-rate-and-fees
const FEE_BPS = { protocol: 40, advisor: 10 };
// Platform 0.50% to OpenTrade, Advisor 0.60% to AWR Capital: https://docs.opentrade.io/stablecoin-staking-vaults/how-it-works/fees
const STAKING_FEE_BPS = { protocol: 50, advisor: 60 };
const STAKING_VAULT_NAME = "Stablecoin Staking Yield Vault";

// Underlying assets per chain
const USDC: Record<string, string> = {
  [CHAIN.AVAX]: ADDRESSES.avax.USDC,
  [CHAIN.ETHEREUM]: ADDRESSES.ethereum.USDC,
  [CHAIN.PLUME]: ADDRESSES.plume.USDC_e, // USDC on Plume
};

const EURC: Record<string, string> = {
  [CHAIN.AVAX]: ADDRESSES.avax.EURC, // EURC on Avalanche
  [CHAIN.ETHEREUM]: "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c", // EURC on Ethereum
};

const USDT: Record<string, string> = {
  [CHAIN.ETHEREUM]: ADDRESSES.ethereum.USDT,
};

interface VaultConfig {
  address: string;
  asset: string;
  name: string;
}

const config: Record<string, VaultConfig[]> = {
  [CHAIN.AVAX]: [
    {
      address: "0x09Ca60Ca323a6313aE144778c3EbDfCCFBB5e5D2", //04/14/2025
      asset: USDC[CHAIN.AVAX],
      name: "XMMF",
    },
    {
      address: "0x061329361E0f163125225bf71a1E5AF954b46869", //04/07/2025
      asset: USDC[CHAIN.AVAX],
      name: "XFTB",
    },
    {
      address: "0xad6605F4987031fd2d6d6816bE53Eb7C5b764bf7", //09/02/2024
      asset: USDC[CHAIN.AVAX],
      name: "XTBT",
    },
    {
      address: "0xBFdEf5e389bB403426337081eCD1D05bC5193203", //02/04/2025
      asset: EURC[CHAIN.AVAX],
      name: "XEVT",
    },
    {
      address: "0x1D7E71d0CB499C31349DF3E9205A4b16bcCF2536", //03/31/2025
      asset: USDC[CHAIN.AVAX],
      name: "XHYC",
    },
    {
      address: "0xbb9360d57f68075e98d022784c12f2fda082316b", //09/20/2024
      asset: USDC[CHAIN.AVAX],
      name: "XRV1",
    },
  ],
  [CHAIN.ETHEREUM]: [
    {
      address: "0x0f8CbdC544dC1D4Bd1bDafE0039Be07B825aF82A", //02/29/2024
      asset: USDC[CHAIN.ETHEREUM],
      name: "XTBT",
    },
    {
      address: "0x3Ee320c9F73a84D1717557af00695A34b26d1F1d", //04/25/2024
      asset: EURC[CHAIN.ETHEREUM],
      name: "XEVT",
    },
    {
      address: "0x1e571c87556F216662fa8D25143b1b0618512Ef6", //05/09/2025
      asset: USDC[CHAIN.ETHEREUM],
      name: "XMMF",
    },
    {
      address: "0xD06f235DF80D4981816F7fB0936973155CDe1f4C", //05/15/2025
      asset: USDT[CHAIN.ETHEREUM],
      name: "XMMF-USDT",
    },
    {
      address: "0x0bbc2be1333575f00ed9db96f013a31fdb12a5eb", //12/08/2023
      asset: USDC[CHAIN.ETHEREUM],
      name: "TBV1",
    },
    {
      address: "0x30c3115dca6370c185d5d06407f29d3ddbc4cfc4", //12/08/2023
      asset: USDC[CHAIN.ETHEREUM],
      name: "TBV2",
    },
    {
      address: "0x7bfb97fe849172608895fd4c62237cb42a8607d2", //12/08/2023
      asset: USDC[CHAIN.ETHEREUM],
      name: "TBV3",
    },
    {
      address: "0xa65446265517a29f7427abb1279165eb61624dd0", //12/08/2023
      asset: USDC[CHAIN.ETHEREUM],
      name: "TBV4",
    },
  ],
  [CHAIN.PLUME]: [
    {
      address: "0x6688aA2eB549e325C21a16c942827C9c99F40dd9", //05/15/2025
      asset: USDC[CHAIN.PLUME],
      name: "XMMF",
    },
    {
      address: "0xf19d819F23b05C231C0de1dde97289476A0Bcf30", //06/12/2025
      asset: USDC[CHAIN.PLUME],
      name: "XHYCB",
    },
  ],
};

// Vault factories, same as projects/opentrade in DefiLlama-Adapters. Every vault they create emits
// PoolCreated(addr), so new vaults are picked up without editing a list. The static config above
// stays for vaults that predate the factories (avax XTBT, XEVT and XRV1 are not in the avax
// factory's logs).
// At avax block 100456203 the avax factory had created 41 vaults holding 143.77M, of which the static
// list covered 98k: XDFIS 0x1f04e890 (35.75M), xSLP 0x91f9f243 (34.32M), XDFIS-DeFi-2 0xc0fd0afa
// (27.58M), xPPV 0xb031add7 (15.75M) and XUPL 0xad4388a3 (10.90M) were all missing.
// fromBlock is the earliest factory's deploy block on the chain.
const FACTORIES: Record<string, { fromBlock: number; addresses: string[] }> = {
  [CHAIN.AVAX]: {
    fromBlock: 59429843,
    addresses: ["0x4D3b32Bb456A6E387682F6CD37FacefE9A219d0c"],
  },
  [CHAIN.ETHEREUM]: {
    fromBlock: 18667715,
    addresses: [
      "0x0a3b7bb45ac8e267Cc4E4b2CbDB52B967d82dF18", // deployed at block 22125605
      "0x61424410C0BB1C580ed6363FE9405d9e84FA0578", // deployed at block 19329359
      "0xc472d3a47719DE5F9d808CA91d7B70BD2138bCAa", // deployed at block 18667715
    ],
  },
  [CHAIN.PLUME]: {
    fromBlock: 1684555,
    addresses: ["0xA9cC3Bcf7C22895dA2A7c32a99276D734840D8d3"],
  },
};

// Test and empty factory pools that revert on totalAssets(), same list as projects/opentrade
const BLACKLIST: Record<string, string[]> = {
  [CHAIN.AVAX]: [
    "0xf5fd160c5037568d38969c0cf4be05f36a3f7560", // XEURC-LIQ-1
    "0x9a57a503e8e72ea240b47491598d7d6a27fb4dbc", // XEMMF
    "0x3c1c7bc69ffcab2cc1ce687764b66ba35d632b7e", // XMMF
    "0xcc2716d82cb4916417f5e3922573245639088592", // xAPFL
    "0x5e11edd61e79b1471179ef6f67d9587455377273", // XEPV
    "0xcdc7859f0486be52af0e9959443e735a578b8131", // xAaveUSDC-ETH
  ],
  [CHAIN.PLUME]: [
    "0x73de0dde768cbb92683c48c670f3a11057e51dac", // TEST-1
    "0xf1f5b68833abebbfd5a559977b5b91a110286012", // TEST-002
  ],
};

const abis = {
  exchangeRate: "uint256:exchangeRate",
  totalSupply: "uint256:totalSupply",
  totalAssets: "uint256:totalAssets",
  name: "string:name",
  liquidityAssetAddr: "address:liquidityAssetAddr",
  poolCreated: "event PoolCreated(address indexed addr)",
};

async function getVaults(options: FetchOptions): Promise<VaultConfig[]> {
  const vaults: VaultConfig[] = [...config[options.chain]];
  const seen = new Set([
    ...vaults.map((v) => v.address.toLowerCase()),
    ...(BLACKLIST[options.chain] ?? []),
  ]);

  const { fromBlock, addresses } = FACTORIES[options.chain];
  const logs = await options.getLogs({
    targets: addresses,
    eventAbi: abis.poolCreated,
    fromBlock,
    cacheInCloud: true,
  });
  const created: string[] = [];
  for (const log of logs) {
    const addr = log.addr?.toLowerCase();
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    created.push(log.addr);
  }
  if (!created.length) return vaults;

  const assets = await options.api.multiCall({
    abi: abis.liquidityAssetAddr,
    calls: created,
  });
  created.forEach((address, i) => {
    vaults.push({ address, asset: assets[i], name: address });
  });
  return vaults;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const vaults = await getVaults(options);
  const vaultAddresses = vaults.map((v) => v.address);

  const periodInYears = (options.toTimestamp - options.fromTimestamp) / (365 * 24 * 60 * 60);

  const [names, totalAssets, totalSupplies, ratesBefore, ratesAfter] =
    await Promise.all([
      options.api.multiCall({
        abi: abis.name,
        calls: vaultAddresses,
        permitFailure: true,
      }),
      options.api.multiCall({
        abi: abis.totalAssets,
        calls: vaultAddresses,
        permitFailure: true,
      }),
      options.api.multiCall({
        abi: abis.totalSupply,
        calls: vaultAddresses,
        permitFailure: true,
      }),
      options.fromApi.multiCall({
        abi: abis.exchangeRate,
        calls: vaultAddresses,
        permitFailure: true,
      }),
      options.toApi.multiCall({
        abi: abis.exchangeRate,
        calls: vaultAddresses,
        permitFailure: true,
      }),
    ]);

  for (let i = 0; i < vaults.length; i++) {
    const vault = vaults[i];
    const assets = totalAssets[i];
    const supply = totalSupplies[i];
    const rateBefore = ratesBefore[i];
    const rateAfter = ratesAfter[i];

    if (!assets || !supply || !rateBefore || !rateAfter) {
      continue;
    }

    // Management fees are deducted off-chain through exchangeRate(), so they are computed from the published rates
    const feeBps = names[i]?.includes(STAKING_VAULT_NAME) ? STAKING_FEE_BPS : FEE_BPS;
    const protocolFee =
      Number(assets) * (feeBps.protocol / BPS_DENOMINATOR) * periodInYears;
    const advisorFee =
      Number(assets) * (feeBps.advisor / BPS_DENOMINATOR) * periodInYears;

    // Net yield distributed to depositors (after fees already deducted from exchange rate).
    // Keep negative deltas so an intraday drawdown and later recovery net out across hourly runs.
    const rateDelta = Number(rateAfter) - Number(rateBefore);
    const netYield = (rateDelta * Number(supply)) / 1e18;

    // Total fees = management fees (applied to total collateral)
    dailyFees.add(vault.asset, protocolFee + advisorFee, METRIC.MANAGEMENT_FEES);
    dailyRevenue.add(vault.asset, protocolFee, METRIC.MANAGEMENT_FEES);
    dailySupplySideRevenue.add(vault.asset, advisorFee, METRIC.CURATORS_FEES);

    // Yields distributed to depositors
    if (netYield !== 0) {
      dailyFees.add(vault.asset, netYield, METRIC.ASSETS_YIELDS);
      dailySupplySideRevenue.add(vault.asset, netYield, METRIC.ASSETS_YIELDS);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Yield earned for vault depositors plus management fees on vault assets: 0.50% a year, or 1.10% on Stablecoin Staking Yield Vaults.",
  Revenue:
    "Platform and liquidity fees kept by OpenTrade: 0.40% a year of vault assets, or 0.50% on Stablecoin Staking Yield Vaults.",
  ProtocolRevenue:
    "Platform and liquidity fees kept by OpenTrade: 0.40% a year of vault assets, or 0.50% on Stablecoin Staking Yield Vaults.",
  SupplySideRevenue:
    "Yield paid to vault depositors plus advisor fees paid to the independent investment advisors: 0.10% a year of vault assets, or 0.60% on Stablecoin Staking Yield Vaults.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Yields on vaults distributed to depositors.",
    [METRIC.MANAGEMENT_FEES]:
      "Management fees on vault assets: 0.50% a year (advisor 0.10%, platform 0.20%, liquidity 0.20%), or 1.10% on Stablecoin Staking Yield Vaults (advisor 0.60%, platform 0.50%).",
  },
  Revenue: {
    [METRIC.MANAGEMENT_FEES]:
      "Platform and liquidity fees kept by OpenTrade: 0.40% a year of vault assets, or 0.50% on Stablecoin Staking Yield Vaults.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "Yields on vaults distributed to depositors.",
    [METRIC.CURATORS_FEES]:
      "Advisor fees paid to the independent investment advisors: 0.10% a year of vault assets, or 0.60% on Stablecoin Staking Yield Vaults.",
  },
  ProtocolRevenue: {
    [METRIC.MANAGEMENT_FEES]:
      "Platform and liquidity fees kept by OpenTrade: 0.40% a year of vault assets, or 0.50% on Stablecoin Staking Yield Vaults.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // hourly exchange-rate drawdowns reduce depositor yield and must net against later recoveries
  fetch,
  adapter: {
    [CHAIN.AVAX]: {
      start: "2024-09-02",
    },
    [CHAIN.ETHEREUM]: {
      start: "2023-08-12",
    },
    [CHAIN.PLUME]: {
      start: "2025-05-15",
    },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
