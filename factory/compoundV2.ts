import { compoundV2Export, compoundV2LiquidationsExport } from "../helpers/compoundV2";
import { CHAIN } from "../helpers/chains";
import { createFactoryExports } from "./registry";

type ChainConfig = {
  comptroller: string;
  start?: string;
  deadFrom?: string;
};

type Config = {
  chains: Record<string, ChainConfig>;
  options?: Record<string, any>;
  deadFrom?: string;
  skipLiquidations?: boolean; // no derived liquidations entry (the fork does not emit the standard LiquidateBorrow)
};

const configs: Record<string, Config> = {
  "aurumlend": {
    // Comptrollers from the aurumlend TVL adapter (DefiLlama-Adapters registries/compound.js)
    // No revenue ratios: the split of reserves between treasury and token holders is not documented.
    chains: {
      [CHAIN.ARC]: { comptroller: "0x966168Ecd30bf368acB7d18f1c64afEE34941233", start: '2026-10-26' },
      [CHAIN.ROBINHOOD]: { comptroller: "0xdbDB6Ae4ACEe87D30772d1c62954443Fc70dfF80", start: '2026-12-03' },
    },
  },
  "benqi-lending": {
    chains: { [CHAIN.AVAX]: { comptroller: "0x486Af39519B4Dc9a7fCcd318217352830E8AD9b4", start: '2021-08-18' } },
    // liquidations checked on-chain: the borrower loses 10%, and 3% of the seized collateral goes to reserves
    options: { holdersRevenueRatio: 0, protocolRevenueRatio: 1, liquidationFees: true },
  },
  "canto-lending": {
    chains: { [CHAIN.CANTO]: { comptroller: "0x5E23dC409Fc2F832f83CEc191E245A191a4bCc5C", start: '2022-08-18' } },
    options: { protocolRevenueRatio: 1 },
  },
  "capyfi": {
    chains: {
      [CHAIN.ETHEREUM]: { comptroller: "0x0b9af1fd73885aD52680A1aeAa7A3f17AC702afA", start: '2025-05-20' },
      [CHAIN.WC]: { comptroller: "0x589d63300976759a0fc74ea6fA7D951f581252D7", start: '2025-07-23' },
    },
    options: { protocolRevenueRatio: 1, blacklists: ["0xbaa6bc4e24686d710b9318b49b0bb16ec7c46bfa"] },
  },
  "deepr-finance": {
    chains: {
      [CHAIN.SHIMMER_EVM]: { comptroller: "0xF7E452A8685D57083Edf4e4CC8064EcDcF71D7B7", start: '2024-01-09' },
      [CHAIN.IOTAEVM]: { comptroller: "0xee07121d97FDEA35675e02017837a7a43aeDa48F", start: '2024-08-22' },
    },
    options: { holdersRevenueRatio: 1 },
  },
  "basic": {
    // Comptroller from the basic TVL adapter (DefiLlama-Adapters registries/compound.js)
    // No revenue ratios: the split of reserves between treasury and token holders is not documented.
    chains: { [CHAIN.IOTEX]: { comptroller: "0x47D7B83947Aa12fEb95f5f55527Dc9B32E4ec009" } },
  },
  "tropykus": {
    // No revenue ratios: the split of reserves between treasury and token holders is not documented.
    // Public Rootstock RPCs do not serve eth_getLogs, so interest is read from exchange rate growth
    // and the log-based liquidations entry is skipped.
    chains: { [CHAIN.ROOTSTOCK]: { comptroller: "0x962308fEf8edFaDD705384840e7701F8f39eD0c0" } },
    options: { useExchangeRate: true },
    skipLiquidations: true,
  },
  "reactorfusion": {
    // Comptrollers from the reactorfusion TVL adapter (DefiLlama-Adapters registries/compound.js)
    // Era deployed 2023-04-21: https://explorer.zksync.io/tx/0x9064096e0af5a5d99cd267161a2c3f93a0bf27e0f6ab93d432874c2b85a43073
    // Era start is the first day every stable market can be priced: coins.llama.fi has no historical price
    // for Era USDT before 2024-02-03 or Era USDC (0x3355df6d...) before 2024-02-15, so earlier days undercount.
    // Telos deployed at block 313919328 (2023-12-07)
    // AccrueInterest and LiquidateBorrow are emitted by the comptroller with an extra indexed cToken field, not by the rf tokens
    // (verified source: https://explorer.zksync.io/address/0xC5db68F30D21cBe0C9Eac7BE5eA83468d69297e6#contract),
    // so interest is read from exchange rate growth and the log-based liquidations entry is skipped.
    // No revenue ratios: the split of reserves between treasury and token holders is not documented.
    chains: {
      [CHAIN.ERA]: { comptroller: "0x23848c28Af1C3AA7B999fA57e6b6E8599C17F3f2", start: '2024-02-15' },
      [CHAIN.TELOS]: { comptroller: "0x19646a04BfDcf3553Adc8fAAf8B16D76EC41E494", start: '2023-12-07' },
    },
    options: { useExchangeRate: true },
    skipLiquidations: true,
  },
  "elara": {
    chains: { [CHAIN.ZIRCUIT]: { comptroller: "0x695aCEf58D1a10Cf13CBb4bbB2dfB7eDDd89B296", start: '2024-11-20' } },
    options: { protocolRevenueRatio: 1 },
    deadFrom: '2026-07-31',
  },
  "fluxfinance": {
    chains: { [CHAIN.ETHEREUM]: { comptroller: "0x95Af143a021DF745bc78e845b54591C53a8B3A51", start: '2023-02-02' } },
    // markets are often idle, so AccrueInterest logs book interest late; read exchange rates instead
    options: { useExchangeRate: true, protocolRevenueRatio: 1 },
  },
  "hover": {
    chains: { [CHAIN.KAVA]: { comptroller: "0x3A4Ec955a18eF6eB33025599505E7d404a4d59eC", start: '2023-11-24' } },
  },
  "kinetixdao": {
    chains: { [CHAIN.BITKUB]: { comptroller: "0xc5DD9f1cE32f19C0a76a924F681914A8D10E8008", start: '2026-10-09' } },
    options: { start: { [CHAIN.BITKUB]: '2026-10-09' }, protocolRevenueRatio: 1, holdersRevenueRatio: 0 },
  },
  "machfi": {
    chains: { [CHAIN.SONIC]: { comptroller: "0x646F91AbD5Ab94B76d1F9C5D9490A2f6DDf25730", start: '2025-01-01' } },
    options: { protocolRevenueRatio: 1 },
  },
  "mendi-finance": {
    chains: { [CHAIN.LINEA]: { comptroller: "0x1b4d3b0421dDc1eB216D230Bc01527422Fb93103", start: '2023-08-18' } },
    options: { holdersRevenueRatio: 1, protocolRevenueRatio: 0 },
  },
  "morpho-compound": {
    chains: { [CHAIN.ETHEREUM]: { comptroller: "0x930f1b46e1d081ec1524efd95752be3ece51ef67", start: '2023-07-01' } },
    // its markets are Compound V2 cTokens, so the LiquidateBorrow logs are Compound V2's own liquidations
    skipLiquidations: true,
  },
  "qie-lend": {
    chains: { [CHAIN.QIEV3]: { comptroller: "0x69a31E3D361C69B37463aa67Ef93067dC760fBD4" } },
  },
  "strike": {
    chains: { [CHAIN.ETHEREUM]: { comptroller: "0xe2e17b2CBbf48211FA7eB8A875360e5e39bA2602", start: '2021-03-30' } },
    options: { useExchangeRate: true, blacklists: ["0xc13fdf3af7ec87dca256d9c11ff96405d360f522", "0x1ebfd36223079dc79fefc62260db9e25f3f5e2c7"], protocolRevenueRatio: 1 },
  },
  "sumer": {
    chains: {
      // Meter chain halted after a hack in Sep 2026; RPCs down
      [CHAIN.METER]: { comptroller: "0xcB4cdDA50C1B6B0E33F544c98420722093B7Aa88", start: '2023-11-13', deadFrom: '2026-09-24' },
      [CHAIN.BASE]: { comptroller: "0x611375907733D9576907E125Fb29704712F0BAfA", start: '2024-01-09' },
      [CHAIN.ARBITRUM]: { comptroller: "0xBfb69860C91A22A2287df1Ff3Cdf0476c5aab24A", start: '2023-12-04' },
      [CHAIN.ETHEREUM]: { comptroller: "0x60A4570bE892fb41280eDFE9DB75e1a62C70456F", start: '2024-07-07' },
      [CHAIN.ZKLINK]: { comptroller: "0xe6099D924efEf37845867D45E3362731EaF8A98D", start: '2024-08-12' },
      [CHAIN.BSQUARED]: { comptroller: "0xdD9C863197df28f47721107f94eb031b548B5e48", start: '2024-10-18' },
      [CHAIN.CORE]: { comptroller: "0x7f5a7aE2688A7ba6a9B36141335044c058a08b3E", start: '2024-12-13' },
      [CHAIN.BSC]: { comptroller: "0x15B5220024c3242F7D61177D6ff715cfac4909eD", start: '2024-08-31' },
      [CHAIN.BERACHAIN]: { comptroller: "0x16C7d1F9EA48F7DE5E8bc3165A04E8340Da574fA", start: '2025-02-08' },
      [CHAIN.HEMI]: { comptroller: "0xB2fF02eEF85DC4eaE95Ab32AA887E0cC69DF8d8E", start: '2025-03-06' },
      [CHAIN.MONAD]: { comptroller: "0x2d9b96648C784906253c7FA94817437EF59Cf226", start: '2025-10-29' },
    },
    options: { protocolRevenueRatio: 1 },
  },
  "takara-lend": {
    chains: { [CHAIN.SEI]: { comptroller: "0x71034bf5eC0FAd7aEE81a213403c8892F3d8CAeE", start: '2025-02-13' } },
    options: { useExchangeRate: true, protocolRevenueRatio: 1 },
    // the liquidations entry reads LiquidateBorrow logs, and getLogs is disabled for sei in adapters/utils/runAdapter.ts
    skipLiquidations: true,
  },
  "traderjoe-lend": {
    chains: { [CHAIN.AVAX]: { comptroller: "0xdc13687554205E5b89Ac783db14bb5bba4A1eDaC", start: '2021-10-11' } },
    options: { protocolRevenueRatio: 1 },
  },
//   "venus-finance": {
//     chains: {
//       [CHAIN.BSC]: { comptroller: "0xfD36E2c2a6789Db23113685031d7F16329158384", start: '2020-11-23' },
//       [CHAIN.ETHEREUM]: { comptroller: "0x687a01ecF6d3907658f7A7c714749fAC32336D1B", start: '2024-01-10' },
//       [CHAIN.OP_BNB]: { comptroller: "0xd6e3e2a1d8d95cae355d15b3b9f8e5c2511874dd", start: '2024-02-16' },
//       [CHAIN.ARBITRUM]: { comptroller: "0x317c1A5739F39046E20b08ac9BeEa3f10fD43326", start: '2024-05-30' },
//       [CHAIN.ERA]: { comptroller: "0xddE4D098D9995B659724ae6d5E3FB9681Ac941B1", start: '2024-09-06' },
//       [CHAIN.BASE]: { comptroller: "0x0C7973F9598AA62f9e03B94E92C967fD5437426C", start: '2024-12-07' },
//       [CHAIN.OPTIMISM]: { comptroller: "0x5593FF68bE84C966821eEf5F0a988C285D5B7CeC", start: '2024-10-01' },
//       [CHAIN.UNICHAIN]: { comptroller: "0xe22af1e6b78318e1Fe1053Edbd7209b8Fc62c4Fe", start: '2025-02-08' },
//     },
//     options: { protocolRevenueRatio: 0.6, holdersRevenueRatio: 0.4 },
//   },
  "mare-finance-v2": {
    chains: { [CHAIN.KAVA]: { comptroller: "0xFcD7D41D5cfF03C7f6D573c9732B0506C72f5C72", start: '2023-07-13' } },
  },
  "quantus": {
    chains: {
      [CHAIN.MONAD]: { comptroller: '0xFc57bF0733e5e65d8549fc2922919Cfb97e62D5f', start: '2025-11-26' },
      [CHAIN.MEGAETH]: { comptroller: '0x1F1416EbbeAb7a13fC5B6111A1E77696Be600413', start: '2026-02-08' },
    },
  },
  'xpert': {
    chains: {
      [CHAIN.INK]: { comptroller: '0x4f3b08B7FE4E14f728d084850A7B9CFF2E759Eb7', start: '2026-03-17' },
    },
  },
  'wing-finance': {
    chains: {
      [CHAIN.ETHEREUM]: { comptroller: '0x2F9fa63066cfA2d727F57ddf1991557bA86F12c9', start: '2021-01-20' },
      [CHAIN.BSC]: { comptroller: '0x49620e9bfd117c7b05b4732980b05b7afee60a69', start: '2021-03-01' },
    },
    options: { useExchangeRate: true },
  },
  "segment-finance": {
    chains: {
      [CHAIN.OP_BNB]: { comptroller: '0x71ac0e9A7113130280040d0189d0556f45a8CBB5', start: '2024-03-21' },
      [CHAIN.BSC]: { comptroller: '0x57E09c96DAEE58B77dc771B017de015C38060173', start: '2024-01-07' },
      [CHAIN.BOB]: { comptroller: '0xcD7C4F508652f33295F0aEd075936Cd95A4D2911', start: '2024-04-20' },
      [CHAIN.ROOTSTOCK]: { comptroller: '0x2eea8fbA494d5008ba72f80E0091Cc74dB5f9926', start: '2024-08-22' },
      [CHAIN.CORE]: { comptroller: '0xaba65b87eBEdB2D753b37AeCECD1E168341eE0DD', start: '2024-08-22' },
      [CHAIN.BSQUARED]: { comptroller: '0x69a6B3B96b26a15A588081Df17F46d61f625741c', start: '2025-01-09' },
    },
    options: { protocolRevenueRatio: 1 },
  },
  "sonne-finance": {
    chains: {
      [CHAIN.OPTIMISM]: { comptroller: "0x60CF091cD3f50420d50fD7f707414d0DF4751C58", start: '2022-10-01' },
      [CHAIN.BASE]: { comptroller: "0x1DB2466d9F5e10D7090E7152B68d62703a2245F0", start: '2023-08-31' },
    },
    options: {
      methodology: {
        Fees: "Total interest paid by borrowers",
        Revenue: "Protocol's share of interest treasury",
        ProtocolRevenue: "Protocol's share of interest into treasury",
        HoldersRevenue: "Share of interest into protocol governance token holders.",
        SupplySideRevenue: "Interest paid to lenders in liquidity pools",
      },
    },
  },
};


const feesProtocols: Record<string, any> = {};
for (const [name, { chains, options, deadFrom }] of Object.entries(configs)) {
  const comptrollers: Record<string, string> = {};
  const starts: Record<string, string> = {};
  const deadFroms: Record<string, string> = {};
  for (const [chain, { comptroller, start, deadFrom: chainDeadFrom }] of Object.entries(chains)) {
    comptrollers[chain] = comptroller;
    if (start) starts[chain] = start;
    if (chainDeadFrom) deadFroms[chain] = chainDeadFrom;
  }
  // per-chain start dates from `chains` unless the options already carry a start
  feesProtocols[name] = compoundV2Export(comptrollers, { ...options, start: options?.start ?? starts, deadFrom: deadFroms });
  if (deadFrom) feesProtocols[name].deadFrom = deadFrom;
}

export const { protocolList, getAdapter } = createFactoryExports(feesProtocols);

// Liquidations
type LiquidationConfig = Record<string, { comptroller: string; start?: string; deadFrom?: string }>;

const liquidationConfigs: Record<string, LiquidationConfig> = {
  "compound-v2": {
    ethereum: { comptroller: '0x3d9819210A31b4961b30EF54bE2aeD79B9c9Cd3B', start: '2019-05-07' },
  },
};

for (const [name, { chains, skipLiquidations }] of Object.entries(configs)) {
  if (skipLiquidations) continue;
  const config: LiquidationConfig = {};
  for (const [chain, { comptroller, start, deadFrom }] of Object.entries(chains)) {
    config[chain] = { comptroller, start, deadFrom };
  }
  if (Object.keys(config).length > 0) {
    liquidationConfigs[name] = config;
  }
}

const liquidationProtocols: Record<string, any> = {};
for (const [name, config] of Object.entries(liquidationConfigs)) {
  liquidationProtocols[name] = compoundV2LiquidationsExport(config);
  const deadFrom = configs[name]?.deadFrom;
  if (deadFrom) liquidationProtocols[name].deadFrom = deadFrom;
}

export const liquidations = createFactoryExports(liquidationProtocols);
