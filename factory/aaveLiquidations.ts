import { aaveProtocolConfigs } from "../helpers/aave";
import { aaveLiquidationsExport } from "../helpers/aave/liquidations";
import { chainConfig as aaveV3ChainConfig } from "../fees/aave-v3";
import { chainConfig as moreMarketsChainConfig } from "../fees/more-markets";
import { chainConfig as sparkChainConfig } from "../fees/spark";
import { createFactoryExports } from "./registry";

type LiquidationConfig = Record<string, { pools: string[]; start?: string; deadFrom?: string; excludeTxHashes?: string[] }>;

// create liquidation configs from aave fee configs so new protocols added to fee tracking are picked up
function toLiquidationConfig(
  feeConfig: Record<string, { start?: any; deadFrom?: string; pools: Array<{ lendingPoolProxy: string; version: number; ignoreLiquidation?: boolean; excludeTxHashes?: string[] }> }>,
): LiquidationConfig | null {
  const result: LiquidationConfig = {};
  for (const [chain, { pools, start, deadFrom }] of Object.entries(feeConfig)) {
    // V1 uses a different LiquidationCall event (skips for now)
    const liquidationPools = pools.filter((p) => !p.ignoreLiquidation && p.version >= 2);
    if (liquidationPools.length > 0) {
      // carry the fee config's chain-level deadFrom so a dead chain stops being fetched here too
      result[chain] = {
        pools: liquidationPools.map((p) => p.lendingPoolProxy),
        start: start ? String(start) : undefined,
        deadFrom,
        excludeTxHashes: liquidationPools.flatMap((p) => p.excludeTxHashes ?? []),
      };
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

// get configs from helpers/aave fee configs
const configs: Record<string, LiquidationConfig> = {};
for (const [name, { config }] of Object.entries(aaveProtocolConfigs)) {
  const liquidationConfig = toLiquidationConfig(config as any);
  if (liquidationConfig) {
    configs[name] = liquidationConfig;
  }
}

// more-markets keeps its fee config in fees/more-markets.ts, pick it up from there
const moreMarketsLiquidationConfig = toLiquidationConfig(moreMarketsChainConfig as any);
if (moreMarketsLiquidationConfig) {
  configs["more-markets"] = moreMarketsLiquidationConfig;
}

// 2026-03-10 Ethereum CAPO wstETH oracle misconfiguration (blocks 24626860-24626867, 11:46-11:47 UTC):
// 47 wrongful wstETH/WETH E-Mode liquidations (10,938.6 wstETH) across Core and Prime; Aave DAO reimbursed affected users
const aaveV3ExcludeTxHashes: Record<string, string[]> = {
  ethereum: [
    "0x9064b507f16bd8b85fb5aea0185153b01fa23b3205f7153f986e5107ce988a9c",
    "0x058203b57c37d0700a2caccf9303a25ce1a3cbe7b751c26c8b9a02dd24f49f65",
    "0x33fc18a92afeccaa00e1cab0f406b9f03f516b1d38cd15a7d58d8f9094c6c31b",
    "0x5444c97b90d957420b8d1b1e53117525cf498e6f2c3aefb66ac34034c461db19",
    "0x545558c91855f69185390957af3dacc7422c5d72758cc3b0ebc2a81bd3f79f77",
    "0x60f3fd66c0f13927ff8b827228dcf209d6f2a5501ec5050e119f0c09300992db",
    "0x6b9c0d3292b51fc1612fba7cc26258357b2b705ab2699d2a4f0014c09a9b96cc",
    "0x7872defdef7b839d43e79797ce4c4461b9727861db6aa9e72347f8e995812f5f",
    "0x83c6cad0319f1b6a4777dd4cfffa2b07c3ffad5dbb6a340f475179a7676bdcb1",
    "0x8f47b5e821530e9b9fc2262cde6dbb7427311f13116de995650fd7709df2fa67",
    "0xac1cad7fdcab60d1174cd785ac993d36b8230caa5517541b7ee8b7a370fd66fb",
    "0xb27dd3350490a750ee92494b0c0d9b33f2ad1cf0cbeadff8dae52104a1ead99b",
    "0xd1ac5af3abbaaf1a0acc0fd257a71dbb28924368ddbc68f6dd8cb45c85eeeb78",
    "0xf7b0ff68402cee6f68bb746f91f00503e13d35ef87471df10fb1d66117d49e1e",
    "0xf7ef63d5b2da12a3ff3dedca42156174f5970f073777e24349a064af6fb5c566",
    "0xfdac8cca66fc49bc709ef0eb3471458db1f2833815192c166950910c9e9aeded",
    "0x047b6265d7ab3def4054bea0f805c65f5e78c58a966a92323f08ad09c3af7186",
    "0x31482796d23b1c04b47852f85aabf98b0351d3fdae07f23b1200e8cb41a5f159",
    "0x3bee9cc474c6bb9d0e03d6ce8b5efe89cf5098d791c35c62cbb0ab504f6f27db",
    "0x4054c372cb927fa5386a8786d59ec5f09d17be697e4a116c7631361e76174495",
    "0x61031c5559992e6a72996aa549fa7d209fb1877913dafcf84a6559ab60fc334c",
    "0x66f6d449111cb67ce2fc491f6a6be0c4096d2e468579bf1b348dcb230ce51647",
    "0xc5aa4bf15e6b762bf9e75e33897fa143afe619b47a9789f03e2e532cd620b1f3",
    "0xd7418255899739b2579c4f12ed244ea8e1c670062280e1afea01c8286d5515b5",
    "0xef7217a8a72b236b3c00640e88e78e66fa8b23a3507e411c617cfb7712289c5a",
    "0x02796db103e92e98f68cfe1e3d9cf712a0edfe67903ac246eba086c32f0f205b",
    "0x2b043f918b90e572130d35f41533c38e823a1b5f1a777a441b19912e93c1bb55",
    "0x499fe5661104e3bdd301aae517c32f1fd10b9adc3dcfdbca74db54e8eb711b11",
    "0x602afac70192ed1903ceade622731c2430d68974618a211308da3ca0c17c9584",
    "0xc59881ec4233833ddc7e0eb3b78a4e4654d86a6f79aa7e6ed948e13f2f52a7d6",
    "0xecb8f9bc4fbae98456aed6ce93e9578a0c742c7fe0b0b5a4193ffc24226ea73e",
    "0xedacc685c672873fb90b0e5250387261583c2e9b0acdda54873a5a6042ea1a54",
    "0xffb974f5e9618c5f774a7eeb0ee1f89e7a048cf9d55ec9aa914446981f141c7e",
    "0x896a41b851cd5162b2fd9841b7fb7344cf0e40aea6621a9b48e4c7939302c346",
    "0x90181b3cde4da6b467a7844d58230d2d5d6c21f4f9ff8fa22a6d249e6295e378",
    "0xbf9bcadd9dc090cda315bceb565641b1c3296b00b71199d6322b14894d44c0aa",
    "0xca6082d51fcf0e47f2581d4f9be0092e03f02cd783fd343e73c541df690c080d",
    "0x98e993438697cdf7c8faade4a15f9b9bce74fda0a91fe29fc1762740826458bd",
    "0x0269621586a95336197fd4194ec0fa964de27b283516c856713625f9540def47",
    "0x0fb57c3cba7aaedcd7b3033be6ab17e354cd78883b241d93dce11cb17229b5ce",
    "0xa6367dca45597724f06d499bec95a86bea0475243bca975331ecf2338fa20452",
  ],
};

// get aave-v3 fee config
configs["aave-v3"] = {};
for (const [chain, { pools, start }] of Object.entries(aaveV3ChainConfig)) {
  configs["aave-v3"][chain] = {
    pools: (pools as Array<{ lendingPoolProxy: string }>).map((p) => p.lendingPoolProxy),
    start,
    excludeTxHashes: [
      ...(pools as Array<{ excludeTxHashes?: string[] }>).flatMap((p) => p.excludeTxHashes ?? []),
      ...(aaveV3ExcludeTxHashes[chain] ?? []),
    ],
  };
}

// get spark fee config
configs["spark"] = {};
for (const [chain, { pools, start }] of Object.entries(sparkChainConfig)) {
  configs["spark"][chain] = {
    pools: pools.map((p) => p.lendingPoolProxy),
    start,
  };
}

const protocols: Record<string, any> = {};
for (const [name, config] of Object.entries(configs)) {
  protocols[name] = aaveLiquidationsExport(config);
}

export const { protocolList, getAdapter } = createFactoryExports(protocols);