import { CuratorConfig, getCuratorExport } from "../helpers/curators";
import { CHAIN } from "../helpers/chains";
import { createFactoryExports } from "./registry";

const zerolendMultisigs = [
  '0x54061E18cd88D2de9af3D3D7FDF05472253B29E0',
  '0x4E88E72bd81C7EA394cB410296d99987c3A242fE',
  '0x1f906603A027E686b43Fab7f395C11228EbE8ff4',
];

// Lagoon share prices move at each settlement: hourly windows value each one on its own opening supply and price
const lagoonCurator = (curator: string) => ({
  breakdownFees: true,
  pullHourly: true,
  methodology: {
    Fees: `Total yield earned by the Lagoon vaults curated by ${curator} at each NAV settlement (the change in depositors' share value plus the performance fee), plus management, entry and exit fees. NAV losses reduce it.`,
    Revenue: `Performance, management, entry and exit fees minted as vault shares to ${curator}'s fee receiver, after Lagoon's protocol share.`,
    ProtocolRevenue: `Performance, management, entry and exit fees minted as vault shares to ${curator}'s fee receiver, after Lagoon's protocol share.`,
    SupplySideRevenue: "Yield credited to vault depositors through the share price after all fees, plus Lagoon's protocol share of the fees.",
  },
});

const configs: Record<string, CuratorConfig> = {
  "1212-capital": {
    ...lagoonCurator('1212 Capital'),
    vaults: {
      [CHAIN.ETHEREUM]: {
        lagoonVaults: [
          { address: '0xbb30c3b6046debcbe941281218d18dec8ecebeb5', initializedAt: 1764354311 }, // 1212.Stable
          { address: '0xc35ce0c1acfc448d18ddacbf641b09f2a18e1958', initializedAt: 1780585835 }, // 1212.Alpha
        ],
        start: '2025-11-28',
      },
    },
  },
  "9summits": {
    pullHourly: true,
    methodology: {
      Fees: "Total yield earned by the vaults curated by 9Summits, fees included: Morpho vaults (interest) and Lagoon vaults (change in depositors' share value at each NAV settlement plus performance, management, entry and exit fees). Losses reduce it.",
      Revenue: "Fees kept by the curator: Morpho vault performance fees, and Lagoon performance, management, entry and exit fees minted to the vault's fee receiver after Lagoon's share.",
      ProtocolRevenue: "Fees kept by the curator: Morpho vault performance fees, and Lagoon performance, management, entry and exit fees minted to the vault's fee receiver after Lagoon's share.",
      SupplySideRevenue: "Yield credited to vault depositors after all fees, plus Lagoon's share of the Lagoon vault fees.",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x23E6aecB76675462Ad8f2B31eC7C492060c2fAEF'],
        morpho: ['0xb5e4576C2FAA16b0cC59D1A2f3366164844Ef9E0', '0x1E2aAaDcF528b9cC08F43d4fd7db488cE89F5741', '0x0bB2751a90fFF62e844b1521637DeD28F3f5046A'],
        // Lagoon vaults the 9Summits TVL adapter lists; Flagship cbBTC is co-curated with Tulipa and counted here
        lagoonVaults: [
          { address: '0x07ed467acd4ffd13023046968b0859781cb90d9b', initializedAt: 1730998499 }, // 9Summits Flagship ETH
          { address: '0x03d1ec0d01b659b89a87eabb56e4af5cb6e14bfc', initializedAt: 1731000143 }, // 9Summits Flagship USDC
          { address: '0xb09f761cb13baca8ec087ac476647361b6314f98', initializedAt: 1739812859 }, // Flagship cbBTC
          { address: '0xd0c4c9386f7509c44987f43136be7d4349ccddc9', initializedAt: 1770290783 }, // 9Summits Flagship EURC
          // Flint USD: NAV set to 0 on 2026-10-15 10:36 UTC with all shares outstanding and its Safe's assets kept, not a yield loss
          { address: '0x7f35dea44a192764aa50d50e5f0ece1d5a8b0e45', initializedAt: 1780594883, writtenOffAt: 1792060571 },
          { address: '0x4ef75e307f7edbf0462c679192c1ff7e911c389a', initializedAt: 1791467735 }, // f(x) Protocol - Leveraged ecosystem vault
          { address: '0x5f9efcc03b95609346798596494cf9dbaf176312', initializedAt: 1791986399 }, // Flint EUR
          { address: '0xd2386d8413c2ec4a761901da14c74a98ebe5054b', initializedAt: 1792403207 }, // Flint USD (v2)
        ],
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x23E6aecB76675462Ad8f2B31eC7C492060c2fAEF'],
        lagoonVaults: [
          { address: '0x370f89ddd85ca2afcd2c891e67d10289d9d8d2d1', initializedAt: 1775807095 }, // Venice AI - Liquid wrapped sVVV
        ],
      },
    },
  },
  "almanak": {
    ...lagoonCurator('Almanak'),
    vaults: {
      [CHAIN.ETHEREUM]: {
        lagoonVaults: [
          { address: '0xDCD0f5ab30856F28385F641580Bbd85f88349124', initializedAt: 1749523487 }, // alUSD
          { address: '0x5a97B0B97197299456Af841F8605543b13b12eE3', initializedAt: 1755667979 }, // alpUSD
        ],
        start: '2025-07-10',
      },
    },
  },
  "alphaping": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0xEB4Af6fA3AFA08B10d593EC8fF87efB03BC04645'],
      },
      [CHAIN.HYPERLIQUID]: {
        morphoVaultOwners: ['0x36bb55C8f2fb92317767254bF8eDCef0E2Fe61e1'],
      },
    },
  },
  "alterscope": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        eulerVaultOwners: ['0x0d8249DD621fB1c386A7A7A949504035Dd3436A3'],
      },
    },
  },
  'anthias': {
    doublecounted: true, // also in moonwell-vaults
    vaults: {
      [CHAIN.BASE]: {
        // Anthias Labs, verified curator on api.morpho.org.
        // Curates flagship Moonwell Morpho vaults on Base.
        morpho: [
          '0xa0E430870c4604CcfC7B38Ca7845B1FF653D0ff1',
          '0xc1256Ae5FF1cf2719D4937adb3bbCCab2E00A2Ca',
          '0x543257eF2161176D7C8cD90BA65C2d4CaEF5a796',
          '0xf24608E0CCb972b0b0f4A6446a0BBf58c701a026',
          '0xdbA76Bc542bb07538e046B40F2e8a215B409F7A8',
          '0x89BeDBB1C4837444Da215A377275Ff96A84D6f53',
          '0xbB2F06CeAE42CBcF5559Ed0713538c8892D977c9',
          '0x5083b1387Ec3d4Ee6467B83890D98f1AF93F7c48',
          '0x48a90E85be5C56b0A669985A12ee7C449fC79965',
        ],
        start: '2026-02-04', // curator() of the Moonwell vaults switched to Anthias Labs
      },
    },
  },
  "api3": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x9f0566F2E8Ff51901DD0C0E7aad937A94931f75C', '0x5a9AA3219dD1cBEF6A18Fd221464E071DF2677c2'],
        morphoVaultV2Owners: ['0x9f0566F2E8Ff51901DD0C0E7aad937A94931f75C', '0x5a9AA3219dD1cBEF6A18Fd221464E071DF2677c2'],
      },
    },
  },
  "apostro": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x3B8DfE237895f737271371F339eEcbd66Face43e', '0xf726311F85D45a7fECfFbC94bD8508a0A39958c6'],
        eulerVaultOwners: ['0x3B8DfE237895f737271371F339eEcbd66Face43e', '0xf726311F85D45a7fECfFbC94bD8508a0A39958c6'],
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x3B8DfE237895f737271371F339eEcbd66Face43e', '0xf726311F85D45a7fECfFbC94bD8508a0A39958c6'],
        eulerVaultOwners: ['0x3B8DfE237895f737271371F339eEcbd66Face43e', '0xf726311F85D45a7fECfFbC94bD8508a0A39958c6'],
      },
      [CHAIN.BSC]: {
        eulerVaultOwners: ['0x3B8DfE237895f737271371F339eEcbd66Face43e', '0xf726311F85D45a7fECfFbC94bD8508a0A39958c6'],
      },
    },
  },
  'architect': {
    vaults: {
      [CHAIN.BASE]: {
        // Architect, verified curator on api.morpho.org.
        morphoVaultOwners: ['0xC2f4848Adc95Adb16Cc79a3365814cB08439ee28'],
        morphoVaultV2Owners: ['0xC2f4848Adc95Adb16Cc79a3365814cB08439ee28'],
      },
    },
  },
  "armitage": {
    vaults: {
      [CHAIN.BASE]: {
        start: '2026-11-23',
        // Inclusive Base blocks of Superform's PrimaryManagerChanged events for Armitage.
        superVaults: [
          { vault: '0x4855b2756910b7525d5b466292c394669ee74e7e', startBlock: 61347574 }, // AMZN
          { vault: '0xc63374bf46d7a9654a96b14a3dc363c92b26d5a3', startBlock: 61694010 }, // META
          { vault: '0x7778192c7e2c22a27c63d63485699888148d5919', startBlock: 61694010 }, // MSFT
          { vault: '0x301a1ceb684d62833101b373ab6c395349b24033', startBlock: 62127019 }, // AAPL
          { vault: '0x02b12a394f0a98b80e53d85f6831041932f1b621', startBlock: 62127019 }, // SPCX
          { vault: '0xaf0edf09ec7f9357292f6bc6445a09aa84a31fa7', startBlock: 62560754 }, // TSLA
          { vault: '0x363600ac7173e8d91bcfee68d711bb93e992c110', startBlock: 62560754 }, // GOOGL
          { vault: '0xc441a2cc3a528b6312740448a70cc4d40f4d7bfc', startBlock: 62987538 }, // NVDA
        ],
      },
      [CHAIN.ETHEREUM]: {
        // Armitage by Wintermute, verified curator on api.morpho.org.
        // Morpho VaultV2s, so fee() reverts and performanceFee() is the fee source.
        morphoV2: [
          '0x5dc53a23AdC9f2Bed98de6F59F7F309a7c71FF2B', // Wintermute USDC Prime
          '0xA2EAaD0D586cF9FD73bb2c09cF6A7E3e187D68cd', // Wintermute USDC Select
          '0x55C1B6e461a6334B567bAF0FEb5D728715446f05', // Pendle Ecosystem USDC
          '0xcf609F8327E68b42AF54F9D529b9f65d68038435', // Pendle Ecosystem High Yield USDC
          '0x500aE64100D7DbDb640531085C2F5d40cDC8930D', // Wintermute USDT Select
          '0xBf29043164660C60A2a72Cd15FFe2304e87B6838', // Wintermute USDT Prime
          '0x3d5EcCb62974178236A768A7ef14D3ce468Fbe91', // Wintermute Confidential WBTC
        ],
      },
    },
  },
  "august-digital": {
    vaults: {
      // August Digital, verified curator on api.morpho.org (owner 0x2a155ed4 and curator 0xA81AE7d5 on chains 1 and 143).
      // Morpho VaultV2s created by this owner, e.g. August USDC V2 0x80017bF0f793EBbE9679Cd61ff0e395B62CAbB59
      // (monad block 61808998) and August USPC 0xdE16452C1f8CC209D8E9b104b7F240D9A251768B (monad block 110391543).
      [CHAIN.ETHEREUM]: {
        morphoVaultV2Owners: ['0x2a155ed454Dc5861a755F9C6bc7334a23B80cdAF'],
      },
      [CHAIN.MONAD]: {
        morphoVaultV2Owners: ['0x2a155ed454Dc5861a755F9C6bc7334a23B80cdAF'],
      },
    },
  },
  "avantgarde": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0xb263237E30fe9be53d6F401FCC50dF125D60F01a', '0xc714F33c2527BF61749C06eA0389EC957D8153D4']
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ["0x80C6c6438a438Ad3B3736a02B47793D6f854f2bF"]
      },
    },
  },
  "b-protocol": {
    doublecounted: true, // also in moonwell-vaults, relend and block-analitica
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0xf7D44D5a28d5AF27a7F9c8fc6eFe0129e554d7c4', '0x2566f66f68ed438726AD904524FB306A03FdB80B', '0x17e7bB9fe7983947FdCf02c1E3d8e6C92C21da54'],
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x17e7bB9fe7983947FdCf02c1E3d8e6C92C21da54'],
        deadFrom: '2026-02-04', // curator() of these Moonwell vaults switched to Anthias Labs
      },
    },
  },
  'bitwise': {
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Bitwise, verified curator on api.morpho.org.
        morphoVaultOwners: ['0x3585f2427b5D2746472A49406321b71799402a7d'],
        morphoVaultV2Owners: ['0x3585f2427b5D2746472A49406321b71799402a7d'],
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x510F3b6621D9eA392d4F7632d02aBCf8ba92Bd6F'],
        morphoVaultV2Owners: ['0x510F3b6621D9eA392d4F7632d02aBCf8ba92Bd6F'],
      },
      [CHAIN.ARC]: {
        morphoV2: ['0x7610094B846657dCF166D59e42973db52c7015F9'], // Bitwise Premium RWA USDC
        start: '2026-09-15', // vault deployment
      },
    },
  },
  "birch-hill": {
    vaults: {
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0xbCC5C59E64B0Ff3a3Ee5eAb74BE7c787A0a438F1'],
        morphoVaultV2Owners: ['0xbCC5C59E64B0Ff3a3Ee5eAb74BE7c787A0a438F1'],
      },
    },
  },
  "block-analitica": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morpho: ['0x38989BBA00BDF8181F4082995b3DEAe96163aC5D', '0x2C25f6C25770fFEC5959D34B94Bf898865e5D6b1', '0x186514400e52270cef3D80e1c6F8d10A75d47344'],
      },
      // The four Base Moonwell vaults that used to be listed here are already
      // resolved by the moonwell-vaults owner below, so both entries booked the
      // same fees. Morpho's API also reports their curator as Anthias Labs, not
      // Block Analitica.
    },
  },
  "borro": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ROBINHOOD]: {
        // CreateVaultV2 owners of the "Borro" vaults; all are owned and curated by Borro's Safe 0x8A22d6e75e9427b9D57e42a7984200029e7E173C
        morphoVaultV2Owners: [
          '0x82c33e1c6Ef8d4704d0AD064585D1FB4f83681E6',
          '0x04b67bF99bf4C2803F38a1351A861Fc8A1f72010',
          '0xEaafD8341A6Ae130Fa7c159Caf4cCe5485bD7D66',
          '0x2cc762A8AA099d3EFD04A65d99CB7f324Ee7bD7C',
        ],
        start: '2026-10-05',
      },
    },
  },
  "cassa": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        euler: [
          '0xBc79C4DA0452152D2C329ADE328C79705a964CEE',
          '0x61332fE07Ee0faa8a087ba00f43d581871441139',
          '0x6876374E4AC054bfCA389109570Ae15b4d25e279',
        ],
      },
    },
  },
  "clearstar": {
    vaults: {
      // The V2 owner lists below are the indexed `owner` of CreateVaultV2, taken from each vault's
      // creation receipt, not the current owner() (every one of these vaults is owned today by
      // 0xb3CF59A5, a Clearstar address in Morpho's curators registry on chains 1, 143 and 8453).
      // 0x829A1385 is already registered as a Clearstar V2 owner on katana below.
      // 0x6539519E deployed Clearstar's Euler vaults on ethereum, base and monad. Each one is governed
      // by 0xb3CF59A5 / 0x30988479 (Clearstar in euler-labels entities.json) or by the deployer itself.
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x30988479C2E6a03E7fB65138b94762D41a733458'],
        // 0x829A1385 created "Clearstar cbAssets Vault" (0x91C0...3a3c), "Clearstar Core ETH"
        // (0xBCA4...71da) and "Clearstar CoreUSDC" (0x116e...0E46); 0x3098...3458 created
        // "Clearstar Reactor EURC" (0x4C7b...C55C) and "Clearstar Boring USDC" (0x0282...0681).
        // https://base.blockscout.com/tx/0xebe8310f28cb502a87403f501db7fce667c7fafd95d65c56d5e913bd7139e6f2
        morphoVaultV2Owners: ['0x829A13850b684A575C0580a83322890e19c5eFaa', '0x30988479C2E6a03E7fB65138b94762D41a733458'],
        eulerVaultOwners: ['0x6539519E69343535a2aF6583D9BAE3AD74c6A293'],
      },
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x30988479C2E6a03E7fB65138b94762D41a733458'],
        // 0x3098...3458 created "3Jane Ecosystem Vault" (0xe05f...9826), "Re Ecosystem Vault"
        // (0xD1E9...4A7e) and "Clearstar USDC Core" (0x69A2...c284); 0x829A1385 created
        // "Clearstar Boring USDC" (0xF3Cc...Db49).
        // https://etherscan.io/tx/0x54939debbe1cf29d026262333b63b209613f4a84ef32739d07658d47a9287335
        morphoVaultV2Owners: ['0x30988479C2E6a03E7fB65138b94762D41a733458', '0x829A13850b684A575C0580a83322890e19c5eFaa'],
        eulerVaultOwners: ['0x6539519E69343535a2aF6583D9BAE3AD74c6A293'],
      },
      [CHAIN.MONAD]: {
        // 0x829A1385 created "Clearstar Accountable AUSD" (0xbe3E...E9a1, the start date below is
        // its creation) and "Clearstar Yield AUSD" (0x8192...ad06).
        morphoVaultV2Owners: ['0x829A13850b684A575C0580a83322890e19c5eFaa'],
        eulerVaultOwners: ['0x6539519E69343535a2aF6583D9BAE3AD74c6A293'],
        start: '2026-05-28',
      },
      [CHAIN.POLYGON]: { morphoVaultOwners: ['0x30988479C2E6a03E7fB65138b94762D41a733458'] },
      [CHAIN.UNICHAIN]: { morphoVaultOwners: ['0x30988479C2E6a03E7fB65138b94762D41a733458'], start: '2025-10-01' },
      [CHAIN.ARBITRUM]: { morphoVaultOwners: ['0x30988479C2E6a03E7fB65138b94762D41a733458'] },
      [CHAIN.HEMI]: { morphoVaultOwners: ['0x30988479C2E6a03E7fB65138b94762D41a733458'], start: '2025-10-01' },
      [CHAIN.KATANA]: {
        morphoVaultOwners: ['0x30988479C2E6a03E7fB65138b94762D41a733458'],
        morphoVaultV2Owners: ['0x30988479C2E6a03E7fB65138b94762D41a733458', '0x829A13850b684A575C0580a83322890e19c5eFaa'],
        start: '2025-08-11'
      },
      // Mystic is a Morpho fork, so its vaults are not reachable through the
      // Morpho V2 factory lookup - listed by address instead.
      [CHAIN.FLARE]: {
        morphoV2: [
          '0xE8dd6A1e13244A27bDaa19CcBf33013647C675d1', // Core USDT0 on Mystic
          '0x1aEadA3C251215f1294720B80FcB3D1D005F3585', // Core wFLR on Mystic
          '0x53184aDaBF312b490BF1EbcFdC896FEfF6019a14', // Core FXRP on Mystic
        ],
        start: '2026-02-02',
      },
    },
  },
  "cozy-v3": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        eulerVaultOwners: ['0xd7E606CB833fEdB224CA2360477C7519898d187B'],
      },
    },
  },
  "dacm": {
    ...lagoonCurator('DACM'),
    vaults: {
      [CHAIN.ARBITRUM]: {
        lagoonVaults: [
          { address: '0x018282d5b510f00dcacb8f4a81c3901d2fc9da51', initializedAt: 1771550855 }, // DACM LIT Strategy
        ],
        start: '2026-02-20',
      },
    },
  },
  "damm-capital": {
    ...lagoonCurator('DAMM Capital'),
    // flagship vaults only, the Algo vaults they invest in charge no fees
    vaults: {
      [CHAIN.ETHEREUM]: {
        lagoonVaults: [
          { address: '0x3c63f3ce75dc83735745cf4e86b63414d95ee355', initializedAt: 1759271171 }, // DAMMeth
          { address: '0x7ededf832b5c9d8afa8f7365936100581a6db756', initializedAt: 1785446495 }, // DAMMbtc
        ],
        start: '2025-09-30',
      },
      [CHAIN.ARBITRUM]: {
        lagoonVaults: [
          { address: '0xe5d6eb448ac5a762c1ebe8cd1692b9cd08025176', initializedAt: 1755004942 }, // DAMMstable
        ],
        start: '2025-08-12',
      },
    },
  },
  "edge-capital": {
    vaults: {
      [CHAIN.TAC]: {
        eulerVaultOwners: ['0x28D55817f358F7BE7505C918DaeCaA86366403f5', '0xb47a3b5ae494a20c69ff0486573ced665750dbc1', '0xB2b9a27a6160Bf9ffbD1a8d245f5de75541b1DDD'],
        deadFrom: '2026-12-21', // TAC chain halted at block 30689463 (2026-12-21 11:21 UTC), all RPCs down
      },
    },
  },
  "feather": {
    vaults: {
      [CHAIN.SEI]: {
        morpho: ['0x948FcC6b7f68f4830Cd69dB1481a9e1A142A4923', '0x015F10a56e97e02437D294815D8e079e1903E41C', '0x50715ae180ff0ea799dc8ab635c2d876e528bfe8'],
        start: '2025-10-02',
      },
    },
  },
  "felix-vaults": {
    vaults: {
      [CHAIN.HYPERLIQUID]: {
        morpho: ['0x835febf893c6dddee5cf762b0f8e31c5b06938ab', '0xfc5126377f0efc0041c0969ef9ba903ce67d151e', '0x9c59a9389d8f72de2cdaf1126f36ea4790e2275e', '0x2900ABd73631b2f60747e687095537B673c06A76', '0x9896a8605763106e57A51aa0a97Fe8099E806bb3', '0x66c71204B70aE27BE6dC3eb41F9aF5868E68fDb6', '0x8A862fD6c12f9ad34C9c2ff45AB2b6712e8CEa27', '0x207ccaE51Ad2E1C240C4Ab4c94b670D438d2201C', '0x808F72b6Ff632fba005C88b49C2a76AB01CAB545', '0x274f854b2042DB1aA4d6C6E45af73588BEd4Fc9D'],
        // Morpho V2 vaults: Felix USDC V2, Felix USDT0 V2 and Felix HYPE V2 all have 0xDd00...8f6c as the
        // owner in their CreateVaultV2 event. The TVL side already resolves them through the same owner.
        morphoVaultV2Owners: ['0xDd00059904ddF45e30b4131345957f76F26b8f6c'],
      },
    },
  },
  "fence": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0xF92971B4D9e6257CF562400ed81d2986F28a8c26'],
      },
    },
  },
  "flowdesk": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Flowdesk, verified curator on api.morpho.org. 0x415ca88b is the owner in the CreateVaultV2 event of
        // Flowdesk Confidential High Yield USDT 0xb48C056C5608bA2Ee4cD94AF2bF4b1F25295Bd7e (block 25946991)
        // and Flowdesk AUSD RWA Strategy 0x32401B9fb79065Bc15949DE0BD43927492f02F0C (block 24671403).
        // Ownership has since moved to other Flowdesk addresses, but the framework filters on the creation owner.
        morphoVaultOwners: ['0x415ca88b148CD7a3bbAd61788A9b90F2a788EEc7'],
        morphoVaultV2Owners: ['0x415ca88b148CD7a3bbAd61788A9b90F2a788EEc7'],
      },
    },
  },
  "galaxy": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Galaxy Curation, verified curator on api.morpho.org, which lists this
        // address on both chain 1 and chain 8453.
        morphoVaultOwners: ['0x42D510eDeb9257f8D920d5B9f5109D95cB22419d'],
        morphoVaultV2Owners: ['0x42D510eDeb9257f8D920d5B9f5109D95cB22419d'],
        // Galaxy USDC Enhanced: owner() and curator are Galaxy's, but CreateVaultV2 (block 25331914) names
        // 0x4cd8558eDD19a79B432ef88b351D9aEF0a2C0E04 as owner, so the owner filter above never picks it up.
        morphoV2: ['0xd95fE7adF5075fad9D6Bf853E0f9Fe53369E8D96'],
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x42D510eDeb9257f8D920d5B9f5109D95cB22419d'],
        morphoVaultV2Owners: ['0x42D510eDeb9257f8D920d5B9f5109D95cB22419d'],
      },
      [CHAIN.ARC]: {
        // Morpho V2 vault, listed directly: no Morpho vault factory is configured for arc.
        // api.morpho.org names its curator "Galaxy Curation".
        morphoV2: [
          '0x8E357432CC12ff425c36432F312968aEb16112AF', // Galaxy USDC
          '0x389abDf4355e0cF4f19298179991705a98f21c18', // Galaxy EURC
        ],
        start: '2026-06-12', // Galaxy USDC deployment
      },
      [CHAIN.STABLE]: {
        // StableEarn Prime PYUSD (Morpho V2): owner() is Galaxy's 0x42D510eD and api.morpho.org names its curator
        // "Galaxy Curation". Listed directly: no Morpho vault factory is configured for stable.
        morphoV2: ['0x8c3250F028a2C8D29319eb3Ee3214b90462394ba'],
        start: '2026-10-27', // vault deployment, block 44644572
      },
    },
  },
  "gami-labs": {
    ...lagoonCurator('Gami Labs'),
    methodology: {
      Fees: "Total yield earned by the vaults curated by Gami Labs, fees included: Lagoon vaults (change in depositors' share value at each NAV settlement plus performance, management, entry and exit fees), Silo vaults (interest), Spectra MetaVaults (profit reported at each epoch settlement) and Upshift vaults on Stellar (NAV growth). NAV losses reduce it.",
      Revenue: "Fees kept by Gami Labs: Lagoon performance, management, entry and exit fees minted to its fee receiver after Lagoon's share, Silo vault performance fees, and 70% of the Spectra MetaVault performance fees. The Upshift Stellar vaults' performance fee is paid out off-chain with no readable split, so none of it is counted.",
      ProtocolRevenue: "Fees kept by Gami Labs: Lagoon performance, management, entry and exit fees minted to its fee receiver after Lagoon's share, Silo vault performance fees, and 70% of the Spectra MetaVault performance fees. The Upshift Stellar vaults' performance fee is paid out off-chain with no readable split, so none of it is counted.",
      SupplySideRevenue: "Yield credited to vault depositors after all fees, plus Lagoon's share of the Lagoon vault fees, Spectra's 30% of the MetaVault performance fees and the Upshift Stellar vaults' performance fee.",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Lagoon vaults the TVL adapter lists for these chains, except Coinshift Leveraged USPC
        // (0x09252d2c4afca9b1479efdd39faa53de9ff23114): Gami USDC holds ~99% of its shares,
        // so its yield is already in Gami USDC's share price
        lagoonVaults: [
          { address: '0xdae854d0896ad2fee335689a3f7b4a95fd1a3e46', initializedAt: 1760724647 }, // Gami USDC
          { address: '0x33e1339567c183fbadcb43f72d11c47229d468ab', initializedAt: 1762176815 }, // Gami Stake DAO USDC
          { address: '0x2a676c2744421b4fae65ce86b47adacb620047d4', initializedAt: 1768498907 }, // Gami hemiBTC
          { address: '0x2031eceec018549a2c729cacd6c0bfc4be2524ed', initializedAt: 1769240855 }, // Gami ETH
          { address: '0xfab0f56c28e3f874b15922b213e696f37b670916', initializedAt: 1772442083 }, // Coinshift Conservative USPC
          { address: '0x57e6824a8b15b709cefb4ccef644ba1349057e77', initializedAt: 1779906995 }, // xBTCY
          { address: '0x9ff1883ec71d6f6990cb50575cce8ee83f9b8fed', initializedAt: 1794833099 }, // Gami USDC High Yield
        ],
        start: '2025-10-17',
      },
      [CHAIN.AVAX]: {
        lagoonVaults: [
          { address: '0xb3a2bcb30c1460d88db18b42a29fae2399952874', initializedAt: 1773404107 }, // USDC Avalanche Core
        ],
        siloVaults: [
          '0x1F0570a081FeE0e4dF6eAC470f9d2D53CDEDa1c5', // Gami Silo USDC
          '0x0F78Ea587D8E2950319e0b467c665bD2CB73051B', // Gami Silo AVAX
        ],
        start: '2025-11-10',
      },
      // Spectra MetaVaults: the treasury redistributes 70% of the fee to Gami's wallet and 30% to a Spectra Safe (fee-recipient registry)
      [CHAIN.BASE]: {
        spectraVaults: [{ infraVault: '0xc62734aecb095d2cb74b3ccebfdf973ec23fbaa1', curatorShareBps: 7000 }], // Gami Spectra USDC
        start: '2025-12-10',
      },
      [CHAIN.FLARE]: {
        spectraVaults: [{ infraVault: '0x0c95de2c03a4bd4efaeae697d7ff897a1bb3992f', curatorShareBps: 7000 }], // Gami Spectra XRP
        start: '2026-02-27',
      },
      [CHAIN.STELLAR]: {
        upshiftApiVaults: [
          'CCL3WITWFFXIHV2I52ECV5DPIEOFSTU3PBPR53ILPLF2IP5KHECXRUTY', // Gami earnUSDC
          'CC6TRAPQD3NK7THUKWPV5SL2JHKQGNXZVB6S6MVYFSLRWAKEFUWZKZ7J', // Gami earnXLM
        ],
        start: '2026-05-18',
      },
    },
  },
  "gamma-research": {
    breakdownFees: true,
    doublecounted: true, // also in fees/upshift
    methodology: {
      Fees: 'Yield earned by the earnAUSD Upshift vault curated by Gamma Research on Monad, including the performance fee charged above the high watermark and the instant redemption fees paid to the fee collector.',
      Revenue: 'None: Gamma Research keeps no share of the earnAUSD vault fees, which are all passed on to Upshift.',
      ProtocolRevenue: 'None: Gamma Research keeps no share of the earnAUSD vault fees, which are all passed on to Upshift.',
      SupplySideRevenue: 'Yield kept by earnAUSD depositors after fees, plus the performance and redemption fees passed on to Upshift.',
    },
    vaults: {
      [CHAIN.MONAD]: {
        upshiftVaults: [{
          vault: '0x36eDbF0C834591BFdfCaC0Ef9605528c75c406aA', // earnAUSD
          start: '2025-11-21',
          // fee wallets forward to Upshift's wallet, none reach Gamma Research
          curatorRecipients: [],
        }],
        start: '2025-11-21',
      },
    },
  },
  "hakutora": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x76c303fA012109eCBb34E4bAf1789c3e9FbEb3A4'],
      },
    },
  },
  "hedgehood-share-lending": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ROBINHOOD]: {
        morphoV2: ['0x54Bc097643BB9fd4ab004f11859893655529E954'], // hhUSDG
        start: '2026-10-27', // vault deployment, block 98846901
      },
    },
  },
  "hub-capital": {
    ...lagoonCurator('Hub Capital'),
    vaults: {
      [CHAIN.ETHEREUM]: {
        // the Lagoon vault the Hub Capital TVL adapter lists
        lagoonVaults: [
          { address: '0xca790385506b790554571cbc9da73f0130cdcfd5', initializedAt: 1756996823 }, // Hub Capital USDC
        ],
        start: '2025-09-04',
      },
    },
  },
  "hyperithm": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x16fa314141C76D4a0675f5e8e3CCBE4E0fA22C7c'],
        morphoVaultV2Owners: ['0xC56EA16EA06B0a6A7b3B03B2f48751e549bE40fD'],
      },
      [CHAIN.ARBITRUM]: {
        morphoVaultOwners: ['0xC56EA16EA06B0a6A7b3B03B2f48751e549bE40fD'],
        start: '2025-09-04',
      },
      [CHAIN.KATANA]: {
        morphoVaultV2Owners: ['0xC56EA16EA06B0a6A7b3B03B2f48751e549bE40fD'],
        start: '2025-12-22'
      },
      [CHAIN.MONAD]: {
        morphoVaultV2Owners: [
          '0xC56EA16EA06B0a6A7b3B03B2f48751e549bE40fD',
          '0x9B97783B747c51b39c3d320050dc9C512868dAa8',
        ],
        // deployer of the Hyperithm aHyperBTC / mHyperBTC Euler markets. Its 9 vaults are governed by
        // 0xdE9014cE / 0x75178137 (Hyperithm in euler-labels 143/entities.json) or by the deployer itself
        eulerVaultOwners: ['0x594c5eE5a326295FF6212C31BB3311747D3bD562'],
        start: '2025-12-23', // hyperAUSDd creation, earliest of the four
      },
      [CHAIN.HYPERLIQUID]: {
        morphoVaultOwners: ['0x51afd54ff95c77A15E40E83DB020908f33557c97'],
        start: '2025-07-09', // hyperUSDT0, the earliest vault
      },
    },
  },
  "kamui-finance": {
    ...lagoonCurator('Kamui'),
    methodology: {
      Fees: 'Yield earned by the Kamui Lagoon vaults on Ethereum at each NAV settlement, plus any management, performance, entry and exit fees. NAV losses reduce it.',
      Revenue: "Kamui's share of the vault fees. The vaults currently charge no management, performance, entry or exit fee, so it is 0.",
      ProtocolRevenue: "Kamui's share of the vault fees. The vaults currently charge no management, performance, entry or exit fee, so it is 0.",
      SupplySideRevenue: "Yield credited to vault depositors through the share price after fees, plus Lagoon's protocol share of any fees.",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        // The Lagoon vaults the Kamui TVL adapter lists; all four run Lagoon v0.6.0 with every fee rate at 0
        lagoonVaults: [
          { address: '0xcda323c2df692d989b24ba51d0acca924cf9a344', initializedAt: 1787763527 }, // Kamui Stable Vault (USDst)
          { address: '0xa5ae405242f42c47996a0c6857ff10a77f9bdee6', initializedAt: 1787780975 }, // Kamui Balanced Vault (USDbl)
          { address: '0x9e0db8f43bb91e2148b0db920e21370525cf3aab', initializedAt: 1787781047 }, // Kamui Boosted Vault (USDbt)
          { address: '0xe9fc51df9168361c9cf00383c644ae9dcf2ad6b0', initializedAt: 1792577903 }, // Kamui kGear (leveraged, Gearbox)
        ],
        start: '2026-08-26',
      },
    },
  },
  "keyring": {
    vaults: {
      [CHAIN.AVAX]: {
        eulerVaultOwners: ['0x0B50beaE6aac0425e31d5a29080F2A7Dec22754a'],
      },
    },
  },
  "llamarisk": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x0FB44352bcfe4c5A53a64Dd0faD9a41184A1D609'],
      },
    },
  },
  "longbow": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ROBINHOOD]: {
        morphoVaultV2Owners: ['0x1bf704707e9F3f407EbC9364fDAeD08C39893770'],
        start: '2026-08-28',
      },
    },
  },
  "keyrock": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: [
          '0xbA75546ACD56b3a9142f94F179b03970eE4283Fd', // initial owner — Keyrock V1/V2 vaults
        ],
      },
      [CHAIN.ARC]: {
        // Morpho V2 vault, listed directly: no Morpho vault factory is configured for arc.
        // api.morpho.org names its curator "Keyrock".
        morphoV2: ['0x5bEfAb92a5A3D60F578Cb51EEb4e4FD50a1e3123'], // Keyrock Prime USDC
        start: '2026-08-10', // vault deployment
      },
    },
  },
  "m11c": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x71807287926c5195D92D2872e73FC212C150C112'],
      },
    },
  },
  "mev-capital": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x06590Fef209Ebc1f8eEF83dA05984cD4eFf0d0E3', '0x650741eB4f6AB0776B9bF98A3280E3Cd6A2F1BF1', '0x6fA5d361Ab8165347F636217001E22a7cEF09B48', '0x0f2dc4f7d060e5cee687b3acabd85d5c94efb756'],
        eulerVaultOwners: ['0xF1B4Ad34B4DbBAab120e4A04Eb3D3707Ea41b6eb', '0x6293e97900aA987Cf3Cbd419e0D5Ba43ebfA91c1'],
      },
      [CHAIN.HYPERLIQUID]: {
        morphoVaultOwners: [
          '0x444543b439b1169cefc50be42caa628b0ea35d85',
          '0x6293e97900aA987Cf3Cbd419e0D5Ba43ebfA91c1',
          '0x6fA5d361Ab8165347F636217001E22a7cEF09B48',
          '0x0f2dc4f7d060e5cee687b3acabd85d5c94efb756',
        ],
        start: '2025-04-24',
      },
      [CHAIN.SONIC]: {
        eulerVaultOwners: ['0xb1a084b03a75f4bBb895b91BF1f5E9615A28F17D', '0xB672Ea44A1EC692A9Baf851dC90a1Ee3DB25F1C4', '0x6293e97900aA987Cf3Cbd419e0D5Ba43ebfA91c1', '0x3fEcc0d59BF024De157996914e548047ec0ccCE5'],
      },
      [CHAIN.BERACHAIN]: {
        eulerVaultOwners: ['0xd93A628567a93031A8aC63fd426Ae9fb80Ce7bb2', '0xb1a084b03a75f4bBb895b91BF1f5E9615A28F17D', '0x18d23B961b11079EcD499c0EAD8E4F347e4d3A66'],
      },
      [CHAIN.AVAX]: {
        eulerVaultOwners: ['0xa16a6eCE1F7DdE85026bf66DdE03a2746E9EA3BE'],
      },
      [CHAIN.BOB]: {
        eulerVaultOwners: ['0xc1452E2C136B9e6b307862428c84AeB8829adf29'],
      },
      [CHAIN.BSC]: {
        eulerVaultOwners: ['0xC6ac2365C94f007fB3f682F48c7Db9c36d4FA6df'],
      },
    },
  },
  "monarq": {
    breakdownFees: true,
    doublecounted: true, // also in fees/upshift
    methodology: {
      Fees: 'Yield earned by the Monarq XRP Yield Vault on Upshift (Flare), including the management fee, the performance fee charged above the high watermark and redemption fees paid to the fee collectors.',
      Revenue: "Monarq's cut of the vault fees: its fee wallet's share of the management and redemption fees (currently 50%) and of the performance fee (currently 70%).",
      ProtocolRevenue: "Monarq's cut of the vault fees: its fee wallet's share of the management and redemption fees (currently 50%) and of the performance fee (currently 70%).",
      SupplySideRevenue: 'Yield kept by vault depositors after fees, plus the fee shares paid to the other fee recipients set on the vault.',
    },
    vaults: {
      [CHAIN.FLARE]: {
        upshiftVaults: [{
          vault: '0x2439D4bb753A0f3777d4C9011AFacc475ba6B951', // Monarq XRP Yield Vault
          start: '2026-05-08',
          curatorRecipients: ['0x3758F6F3f75120D87AaBBF02Acdd9648A6d407Ee'], // Monarq fee wallet
        }],
        start: '2026-05-08',
      },
    },
  },
  "moonwell-vaults": {
    vaults: {
      [CHAIN.OPTIMISM]: {
        morphoVaultOwners: ['0x17e7bB9fe7983947FdCf02c1E3d8e6C92C21da54'],
        start: '2025-02-01',
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x17e7bB9fe7983947FdCf02c1E3d8e6C92C21da54'],
        start: '2024-06-10',
      }
    },
  },
  "mt-pelerin": {
    ...lagoonCurator('Mt Pelerin'),
    vaults: {
      [CHAIN.ETHEREUM]: {
        lagoonVaults: [
          { address: '0x28663161f9fa2963eb6102b88a741e195e974df6', initializedAt: 1768388555 }, // Mt Pelerin USD strategy pool
          { address: '0xb118de4917f4bac5c3a453ea8de915a7cd84891c', initializedAt: 1769862251 }, // Mt Pelerin ETH strategy pool
          { address: '0xbc6a48b30405cc1660627d8dfb3872505f14bca0', initializedAt: 1763746391 }, // Mt Pelerin BTC strategy pool
        ],
        start: '2025-11-21',
      },
    },
  },
  "muscadine": {
    vaults: {
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0xf35B121bA32cBeaA27716abEfFb6B65a55f9B333'],
        morphoVaultV2Owners: ['0xf35B121bA32cBeaA27716abEfFb6B65a55f9B333'],
        start: '2025-06-04',
      },
    },
  },
  "mystic-finance": {
    vaults: {
      [CHAIN.PLUME]: {
        morpho: ['0xc0Df5784f28046D11813356919B869dDA5815B16', '0x0b14D0bdAf647c541d3887c5b1A4bd64068fCDA7', '0xBB748a1346820560875CB7a9cD6B46c203230E07'],
        start: '2025-05-14',
      },
    },
  },
  "nemo-trading": {
    breakdownFees: true,
    doublecounted: true, // also in fees/upshift
    methodology: {
      Fees: 'Yield earned by the NEMO USDC Prime and NEMO ETH Prime Upshift vaults, including the management fee, the performance fee charged above the high watermark and redemption fees paid to the fee collectors. The USDC Prime shares held by ETH Prime earn yield that is counted once, inside ETH Prime.',
      Revenue: "NEMO's cut of the vault fees: its fee wallet's share of the management and redemption fees (currently 82.5%) and all performance fees.",
      ProtocolRevenue: "NEMO's cut of the vault fees: its fee wallet's share of the management and redemption fees (currently 82.5%) and all performance fees.",
      SupplySideRevenue: "Yield kept by vault depositors after fees, plus the other fee collector's share of the management and redemption fees on each vault (currently 17.5%).",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        upshiftVaults: [
          {
            vault: '0xA422C3018C46ba90a14AcD14f96CB60616F5c91B', // NEMO ETH Prime
            start: '2026-03-11',
            curatorRecipients: ['0x3E11d59fCe5c004C714721D72841Ac13437c13d3'], // NEMO fee wallet
          },
          {
            vault: '0x955256B31097dDf47a9E47A95aDfDFB4460D8522', // NEMO USDC Prime
            start: '2026-06-26',
            curatorRecipients: ['0x3E11d59fCe5c004C714721D72841Ac13437c13d3'], // NEMO fee wallet
            // ETH Prime and its subaccount
            nestedHolders: ['0xA422C3018C46ba90a14AcD14f96CB60616F5c91B', '0x90882e7C28dDf0ac1177033A310aeeD8eFf25E90'],
          },
        ],
        start: '2026-03-11',
      },
    },
  },
  "nova-nlp": {
    ...lagoonCurator('Nova NLP'),
    vaults: {
      [CHAIN.HYPERLIQUID]: {
        lagoonVaults: [
          { address: '0xEeEd7BB939d65938Fe8f40dd898Cd5942E32f09E', initializedAt: 1779202615 }, // Nova NLP (sNLP)
        ],
        start: '2026-05-19',
      },
    },
  },
  "odyssey-digital-am": {
    ...lagoonCurator('Odyssey Digital AM'),
    vaults: {
      [CHAIN.ETHEREUM]: {
        // the vaults the Odyssey Digital AM TVL adapter lists; their on-chain names read "Moon Digital AM"
        lagoonVaults: [
          { address: '0xa00f63e85b3d242568a9edecb48f5e2cf879b07b', initializedAt: 1747927403 }, // USDC
          { address: '0x2f945864126c6ba1dcadcb97ad114c9ef94f1379', initializedAt: 1748454059 }, // BTC
          { address: '0x08d7eef35f3e317001fe12c19a32f93307b008b4', initializedAt: 1747927751 }, // ETH
        ],
        start: '2025-05-22',
      },
    },
  },
  "ouroboros": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x517aBc7f49DFF75b57A88b9970eF35D6e4C3BD49'],
        eulerVaultOwners: ['0x517aBc7f49DFF75b57A88b9970eF35D6e4C3BD49'],
      },
    },
  },
  "pangolins": {
    vaults: {
      [CHAIN.BASE]: {
        // Pangolins, verified curator on api.morpho.org (curator 0x98554757 on chain 8453). 0xB8108fA5 is the
        // initialOwner in the CreateMetaMorpho event of Pangolins USDC 0x1401d1271C47648AC70cBcdfA3776D4A87CE006B (base block 38108843).
        morphoVaultOwners: ['0xB8108fA53B7228D8bfC84712Ba3B870c78Ab7c2E'],
        morphoVaultV2Owners: ['0xB8108fA53B7228D8bfC84712Ba3B870c78Ab7c2E'],
      },
      [CHAIN.BSC]: {
        morpho: ['0xEB4F6FFB1038E1cCa701e7d53083B37ec5b6Ba33'], // Lista/Moolah Pangolins USDT Vault
        start: '2025-05-06',
      },
    },
  },
  "poppie": {
    vaults: {
      [CHAIN.BSC]: {
        eulerVaultOwners: ['0xf4d92bC8006836132364B355DB9CfF204466ABc3'],
      },
    },
  },
  'presto': {
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Presto, verified curator on api.morpho.org.
        morphoVaultOwners: [
          '0x21d7f2430E33054151AC3963aCBD4813e78cB3C9',
          '0xb41437827266a20aB30bf457A81561f7b5e1bE6D',
        ],
        morphoVaultV2Owners: [
          '0x21d7f2430E33054151AC3963aCBD4813e78cB3C9',
          '0xb41437827266a20aB30bf457A81561f7b5e1bE6D',
        ],
      },
    },
  },
  "re7": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x46BA7bCD764a692208781B0Fdc642E272ee597bC', '0xE86399fE6d7007FdEcb08A2ee1434Ee677a04433'],
        eulerVaultOwners: ['0xa563FEEA4028FADa193f1c1F454d446eEaa6cfD7', '0x46BA7bCD764a692208781B0Fdc642E272ee597bC'],
        // created by 0xE7Fb2921 (block 25754849), curator 0xa58f41dd is RE7 Labs on api.morpho.org
        morphoV2: ['0x5E2339BCb89B42782CEE454B46C7C6f88c0E4f83'], // Aerie x Plume USDC Core
        start: '2024-09-25',
      },
      [CHAIN.OPTIMISM]: {
        // no VaultV2 factory is configured for optimism, so the vault is listed directly
        morphoV2: ['0x3d63934715b6D4c4DFbBC1a00Fe2A2145079DD76'], // Re7 WETH, created 2026-04-21
        start: '2026-04-21',
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0xD8B0F4e54a8dac04E0A57392f5A630cEdb99C940'],
        morphoVaultV2Owners: ['0xE5EAE3770750dC9E9eA5FB1B1d81A0f9C6c3369c'],
        start: '2024-09-25',
      },
      [CHAIN.SONIC]: {
        eulerVaultOwners: ['0xF602d3816bC63fC5f5Dc87bB56c537D0d0078532', '0x46BA7bCD764a692208781B0Fdc642E272ee597bC'],
        start: '2025-02-18',
      },
      [CHAIN.BOB]: {
        eulerVaultOwners: ['0x46BA7bCD764a692208781B0Fdc642E272ee597bC'],
        start: '2025-02-28',
      },
      [CHAIN.BERACHAIN]: {
        eulerVaultOwners: ['0x46BA7bCD764a692208781B0Fdc642E272ee597bC'],
        start: '2025-03-18',
      },
      [CHAIN.AVAX]: {
        eulerVaultOwners: ['0x7B41b9891887820A75A51a1025dB1A54f4798521', '0x3BA1566ED39F865bAf4c1Eb9acE53F3D2062bE65'],
        start: '2025-04-10',
      },
      [CHAIN.BSC]: {
        eulerVaultOwners: ['0x187620a61f4f00Cb629b38e1b38BEe8Ea60d2B8D'],
        start: '2025-04-17',
      },
      [CHAIN.WC]: {
        morphoVaultOwners: ['0x46BA7bCD764a692208781B0Fdc642E272ee597bC', '0x598A41fA4826e673829D4c5AfD982C0a43977ca6'],
        start: '2025-05-01',
      },
      [CHAIN.POLYGON]: {
        morphoVaultOwners: ['0x7B41b9891887820A75A51a1025dB1A54f4798521'],
        start: '2025-05-23',
      },
      [CHAIN.TAC]: {
        eulerVaultOwners: ['0xE5EAE3770750dC9E9eA5FB1B1d81A0f9C6c3369c'],
        start: '2025-07-20',
      },
      [CHAIN.LINEA]: {
        eulerVaultOwners: ['0xE5EAE3770750dC9E9eA5FB1B1d81A0f9C6c3369c'],
        start: '2025-08-20',
      },
    },
  },
  "relend": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        morpho: ['0x0F359FD18BDa75e9c49bC027E7da59a4b01BF32a', '0xB9C9158aB81f90996cAD891fFbAdfBaad733c8C6'],
      },
      [CHAIN.BASE]: {
        morpho: ['0x70F796946eD919E4Bc6cD506F8dACC45E4539771'],
      },
      [CHAIN.SWELLCHAIN]: {
        euler: ['0xc5976e0356f0A3Ce8307fF08C88bB05933F88761'],
        start: '2025-04-28',
      },
    },
  },
  "rockawayx": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Morpho V2 vaults. 0x9ECB...8bf3 created "RockawayX USDC Yield" (0xE018...1965),
        // "RockawayX wETH" (0x64C1...9cB9) and "roxpUSDC" (0x5f82...8e21). RockawayX moved to a
        // second deployer safe, 0x22d4...676a, for "roxTORI" (0x3BD9...9478), "humaUSDC"
        // (0x8aC9...475c) and "mpUSDC" (0xe99A...0b3b) — every one of them is owned today by the
        // same RockawayX safe 0xbBacDCFB9691DFA1066aB29edfcc4A73f6DEf918 as the first three.
        morphoVaultV2Owners: [
          '0x9ECBf5aB609E33EC90D69888362639d652Eb8bf3',
          '0x22d4dbFFf37c7d7A0C7Afb9427A51de6F90a676a',
        ],
        // "figrUSDC" was created straight from a signer EOA of that safe rather than from either
        // deployer, so it is listed by address instead of widening the owner list to an individual.
        morphoV2: ['0xd65d6E8dbC3Cd3D12418199E6f4014dB3aaa0097'],
        start: '2026-03-06',
      },
      [CHAIN.BASE]: {
        // "RockawayX Midas USDC Prime" (0xAE41...9Edc), created by the same 0x22d4...676a safe.
        morphoVaultV2Owners: ['0x22d4dbFFf37c7d7A0C7Afb9427A51de6F90a676a'],
        start: '2026-06-01',
      },
      [CHAIN.BSC]: {
        // Lista/Moolah vault "RockawayX PT Yield" — fork MetaMorpho, fee() = 10%
        morpho: ['0xb5a30e1fa2cf3c8dea882124b3ab5a47a27c5dd2'],
        start: '2026-04-16',
      },
      [CHAIN.SEI]: {
        // Feather PYUSD0 — vault MetaMorpho v1 sur Sei, fee() = 15%
        morpho: ['0x6137dcfdd3c83fe2922b1cba4105d2e92b327a06'],
        start: '2026-03-22',
      },
      [CHAIN.PHAROS]: {
        // "RockawayX USDC" (roxUSDC), Morpho V2, performanceFee 15%. Its curator safe
        // 0x8747...d846 is 2-of-3 with 0xBDa6...f9e5, the sole owner of the Base deployer safe
        // 0x22d4...676a above. Morpho's API does not cover Pharos, so its vaults are listed by address.
        // "RockawayX Reservoir Ecosystem" (deployed 2026-10-29), Morpho V2, performanceFee 15%,
        // managementFee 0%, same owner and curator safe 0x8747...d846 as roxUSDC. Before its
        // deployment the vault calls fail and getVaultERC4626Info skips it.
        morphoV2: [
          '0x047cd0a91e9b92ed979189a6c8a120bf280f02e5', // RockawayX USDC (roxUSDC)
          '0x1275671ccbff43d9a0676f70c22d99a9328a5842', // RockawayX Reservoir Ecosystem
        ],
        start: '2026-07-14',
      },
      [CHAIN.MONAD]: {
        // Morpho V2 vaults curated by the RockawayX safe 0xbBac...f918, the same addresses the
        // TVL side lists: "Y10k AUSD Vault" (0xA2fa...19d6, performanceFee 10%) and
        // "RockawayX infiniFi AUSD" (0xBD6d...5167, performanceFee 5%).
        morphoV2: [
          '0xA2fa4CeD4E2d448D084f5a15011b3564922119d6',
          '0xBD6d56b5b1b535B92D4A0A8C0a9e6Cfd9b545167',
        ],
        start: '2026-09-15',
      },
      [CHAIN.HYPERLIQUID]: {
        // "RockawayX Liminal USDC" (Morpho V2, performanceFee 10%), owned and curated by the same
        // RockawayX safe 0xbBac...f918; the TVL side lists the same address.
        morphoV2: ['0x83107E84F9C5EAAf31F6D2e2B06e0aa14121370e'],
        start: '2026-10-14',
      },
      [CHAIN.SOLANA]: {
        // Kamino kvaults curated by RockawayX. Both share vaultAdminAuthority
        // 5WodE5oHa6Uy16zg4eTep9t6DqJKx7jFN6bomAm7bVQv, which owns exactly these
        // two: "RWA USDC" (DWSX...) and "RockawayX SOL" (Hoff...). The third vault
        // listed under RockawayX on the TVL side ("Marinade USD", 2TNC...) has a
        // different admin authority, so it is not attributed here.
        kaminoVaults: [
          'DWSXb18xZApz29vnQpgR2m6MynCT7PznaXt7Ut7M7KaP',
          'HoffqVZUNGGpEAhE42E1DqNYSwJjCkorfgiBN6NpT2or',
        ],
        start: '2026-01-13',
      },
    },
  },
  "seamless-vaults": {
    breakdownFees: true,
    vaults: {
      [CHAIN.BASE]: {
        morpho: ['0x616a4E1db48e22028f6bbf20444Cd3b8e3273738', '0x27D8c7273fd3fcC6956a0B370cE5Fd4A7fc65c18', '0x5a47C803488FE2BB0A0EAaf346b420e4dF22F3C7'],
        start: '2025-01-21',
      },
    },
  },
  "sharpbyte-capital": {
    vaults: {
      // SharpByte, verified curator on api.morpho.org (owner 0x07A1eC35 and curator 0x73fceD2C on chains 1 and 143).
      // Morpho VaultV2s created by this owner, e.g. SharpByte AUSD Tori Ecosystem 0x790e4f829fe865d432c4Ea83B8B15F8871415B6c
      // (monad block 103274908) and SharpByte USDC High Yield 0xf57E9898575fab80b0f2aCDe5443276BeC8C542D (monad block 105321746).
      [CHAIN.ETHEREUM]: {
        morphoVaultV2Owners: ['0x07A1eC352EF67BB5b8b75A7fF9540b27f9a53d71'],
      },
      [CHAIN.MONAD]: {
        morphoVaultV2Owners: ['0x07A1eC352EF67BB5b8b75A7fF9540b27f9a53d71'],
      },
    },
  },
  "sigma-labs": {
    ...lagoonCurator('σ-Labs'),
    vaults: {
      [CHAIN.ETHEREUM]: {
        lagoonVaults: [
          { address: '0x2746f31096f23670Caf4043f8b30D8D02405a257', initializedAt: 1780775831 }, // rcETH
          { address: '0xF02030AB0d7385CE4CC2f7F64b7B44430fB44c89', initializedAt: 1782503831 }, // sigmaUSDC
          { address: '0x8595f5eE036e1F7C4f3ca66327Ba5f38C21cb7Fb', initializedAt: 1793026523 }, // sigmaLPP
        ],
        start: '2026-06-06',
      },
    },
  },
  "singularv": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x46057881E0B9d190920FB823F840B837f65745d5'],
      },
    },
  },
  "sky-money": {
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Sky Money, verified curator on api.morpho.org.
        // Morpho VaultV2s, so fee() reverts and performanceFee() is the fee source.
        morphoV2: [
          '0x23f5E9c35820f4baB695Ac1F19c203cC3f8e1e11', // sky.money USDT Savings
          '0xE15fcC81118895b67b6647BBd393182dF44E11E0', // sky.money USDS Flagship
          '0x56bfa6f53669B836D1E0Dfa5e99706b12c373ecf', // sky.money USDC Risk Capital
          '0xf42bca228D9bd3e2F8EE65Fec3d21De1063882d4', // sky.money USDS Risk Capital
          '0x2bD3A43863c07B6A01581FADa0E1614ca5DF0E3d', // sky.money USDT Risk Capital
        ],
      },
    },
  },
  "solera": {
    breakdownFees: true,
    vaults: {
      [CHAIN.HEMI]: {
        morphoVaultOwners: ['0x05c2e246156d37b39a825a25dd08D5589e3fd883', '0xA7dB73F80a173c31A1241Bf97F4452A07e443c6c', '0x7e8195b96bbcFAd0e20243Dcc686D188a827F256'],
        start: '2025-09-13',
      },
    },
  },
  "stake-dao-curator": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Stake DAO governance Safe and deployer
        morphoVaultOwners: ['0xB0552b6860CE5C0202976Db056b5e3Cc4f9CC765', '0x52ea58f4FC3CEd48fa18E909226c1f8A0EF887DC'],
        morphoVaultV2Owners: ['0xB0552b6860CE5C0202976Db056b5e3Cc4f9CC765', '0x52ea58f4FC3CEd48fa18E909226c1f8A0EF887DC'],
        start: '2025-11-05',
      },
    },
  },
  "steakhouse": {
    breakdownFees: true,
    vaults: {
      // Steakhouse deploys most V2 vaults from a per-vault deployer rather than one shared safe, so
      // the V2 owner lists below carry several addresses. Each is the indexed `owner` of that vault's
      // CreateVaultV2 event, taken from its creation receipt, not the current owner() (nearly all of
      // these vaults are owned today by 0x4D7bd498 on ethereum and 0x639bfA26 on base). Morpho's
      // curators API names the curator of every vault called out below "Steakhouse Financial".
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0x0000aeB716a0DF7A9A1AAd119b772644Bc089dA8', '0x255c7705e8BB334DfCae438197f7C4297988085a', '0x0A0e559bc3b0950a7e448F0d4894db195b9cf8DD', '0xc01Ba42d4Bd241892B813FA8bD4589EAa4C60672'],
        morphoVaultV2Owners: [
          '0xec0Caa2CbAe100CEAaC91A665157377603a6B766', // Prime USDT, Prime ETH, High Yield Instant, Prime Instant
          '0x328dc4a2950b4A19fD440e9FfC6E9c3a496AFCFd', // Prime EURCV (0xbeef...DB2f), High Yield USDT, Safe x Steakhouse Prime Instant
          '0x7E17eC774bECD5f4f129fa5f150046dd0eCe5bB0', // Prime USDC (0xbeef...0f51), High Yield USDC. owner() is 0x0A0e559b, already a Steakhouse owner above
          '0x25FC16504b809FF3c730000544b8583011Ee7545', // Confidential Prime USDC (0xbEEF...542B)
          '0x966cdEEfFAa232e4137385731413E2be6FCBe0e7', // 3F x Steakhouse USDC (0xBEEf...183D), Prime EURC
          '0xcb0a0b2f84D0EaD648De7e10B85093b7F0FdA072', // tGBP (0xbeef...f04F)
          '0x274c71c8C071f2E29f0cC964767a7C8b31F5C544', // Grove x Steakhouse USDC (0xBeeF...4111)
        ],
        // Waterline vaults (serviced by Steakhouse, waterline.build) that no owner above resolves; fees go to 0x255c7705
        morphoV2: ['0xbeEFF75262b2eC16a3C62a807F02EE7627654931', '0x7d4741ba166B21cf3168A9A0ea71388531C52FF7'],
        start: '2024-07-29',
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0x0A0e559bc3b0950a7e448F0d4894db195b9cf8DD', '0x0000aeB716a0DF7A9A1AAd119b772644Bc089dA8'],
        morphoVaultV2Owners: [
          '0x351D76EC45f0aD6Deb498806F1320F75F861a114', // High Yield USDC
          '0xC7cf133140A6AF6c2379BE2b353Ed5B66511FE04', // High Yield USDC Edition (0xbeef...8845)
          '0xF1F12e6a1b58fCce6D2Ed181CB55302c831Eb2Ac', // Ethena x Steakhouse USDC (0xBeEf...739e)
          '0x8A7CdA8322fB96D3457a5B32c8869A7B1a5B1Db7', // Prime EURC, Prime ETH
          '0x769699C75c4E17EbD5d678a9C58776179ddC254b', // Prime XSGD
          '0x8396d2B322f5f533531f960B042a15AAa2784529', // Farcaster x Steakhouse Prime
        ],
        // Grove x Steakhouse USDC: curator is Steakhouse (api.morpho.org), owner() is Grove's 0x491EDFB0, and the
        // CreateVaultV2 at block 50714129 names deployer 0xab028afb as owner, so no owner filter above resolves it.
        // Listed directly, like its Ethereum twin 0xBeeF...4111 resolves through 0x274c71c8.
        morphoV2: ['0xbeef0786756810478b88982DE00F3CD7fdB8e7c7'],
        start: '2024-07-29',
      },
      [CHAIN.CORN]: {
        morphoVaultOwners: ['0x84ae7f8eb667b391a5ae2f69bd5a0e4b5b77c999'],
        start: '2025-04-30',
      },
      [CHAIN.ARBITRUM]: {
        morphoVaultOwners: ['0x0000aeB716a0DF7A9A1AAd119b772644Bc089dA8'],
        morphoVaultV2Owners: ['0x0b1aA22117E38f260e0F3aB3b0F12a22c2691ffC'],
        // Steakhouse USDG Pro: its CreateVaultV2 owner is the deployer contract 0x8581f3a7 (block 512247107),
        // so owner discovery misses it. Listed as Steakhouse Financial on api.morpho.org.
        morphoV2: ['0xbeeFf72B77e7584a450E887125F25E8D8819016a'],
        start: '2025-07-17',
      },
      [CHAIN.KATANA]: {
        morphoVaultOwners: ['0xe6FC2a011153DD5a230725a9F0c89a9c81aB4887'],
        // High Yield USDC (0xbeef...b6c6) and Prime USDC (0xbeef...62D7), both created by this deployer
        morphoVaultV2Owners: ['0x627E54a84134FfB3c8Ee85a5A675cd50c2Db239b'],
        start: '2025-06-23',
      },
      [CHAIN.MONAD]: {
        morphoVaultOwners: ['0x0000aeB716a0DF7A9A1AAd119b772644Bc089dA8'],
        morphoVaultV2Owners: ['0xD546Dc0dB55c28860176147b2D0FEFcc533eCf08'],
        // Steakhouse Prime ETH: its CreateVaultV2 owner is 0x2b1d7d0c (block 48733591), not the owner above.
        // Listed as Steakhouse Financial on api.morpho.org.
        morphoV2: ['0xbeef04b01e0275D4ac2e2986256BB14E3Ff6ef42'],
        start: '2025-12-15',
      },
      [CHAIN.ROBINHOOD]: {
        morphoVaultV2Owners: ['0xfeed46c11F57B7126a773EeC6ae9cA7aE1C03C9a', '0xE9c34c8Fe2d8452807eA13148b3F52b91354eA04'],
        start: '2026-05-29',
      },
      [CHAIN.ARC]: {
        // Morpho V2 vaults, listed directly: no Morpho vault factory is configured for arc.
        // api.morpho.org names "Steakhouse Financial" as curator of 0xbeef0016 and 0xbeef00be;
        // 0xbeef0007 carries no curator label there, but its curator() is one of the addresses the
        // API lists for Steakhouse Financial. Same three vaults as the TVL adapter on arc.
        morphoV2: [
          '0xbeef0007d5A04246F5382957035Df34f7e82102e', // Steakhouse Prime USDC
          '0xbeef0016cb2Fd5C352ea7CA08a9f54739DFa7298', // Steakhouse Prime USDC
          '0xbeef00be37BdE921BAE06fad223125BAB16c41D1', // Steakhouse Prime EURC
        ],
        start: '2026-06-03', // first vault deployment (0xbeef0007)
      },
      [CHAIN.XLAYER]: {
        // Morpho V2 vaults, listed directly: no Morpho vault factory is configured for xlayer.
        // Both have curator() 0x827e86072B06674a077f592A531dcE4590aDeCdB, one of the addresses
        // api.morpho.org lists for Steakhouse Financial; performanceFee and managementFee read 0.
        morphoV2: [
          '0xBeeFf2E26d8181CA5711741d7AFc780304825BD0', // Steakhouse USDC
          '0xbEEFf8a9057E146E38a1853bdf2c5528184F2Ad4', // Steakhouse USDC
        ],
        start: '2026-10-30', // first vault deployment (0xBeeFf2E2)
      },
      [CHAIN.AVAX]: {
        // also in fees/upshift; doublecounted is listing-wide, so it is not set for this one vault
        upshiftVaults: [{
          vault: '0x6AaB14C53980B9aA1Ce632a7e46a6E5E62e60f55', // Ethena USD+ Avalanche, strategist Steakhouse Financial on api.upshift.finance
          start: '2026-08-25',
          // its only fee collector, 0xbe39ab76, is not a Steakhouse wallet
          curatorRecipients: [],
        }],
        start: '2026-08-25', // vault deployed at block 93588064 (2026-08-24 16:45 UTC)
      },
      [CHAIN.SOLANA]: {
        // Kamino kvaults whose vaultAdminAuthority is 9ceRgz579BcfWogs3RE11FKNQaWW7Lmtnev3MXspxUjF, the admin the
        // TVL adapter attributes to Steakhouse (kaminoLendVaultAdmins). These are every kvault under that admin
        // on api.kamino.finance/kvaults/vaults, and all six are named "Steakhouse ...".
        kaminoVaults: [
          'BoZDRc1RDY9FzUZZ19WT4GbtTnnbXQ8AGSU5ByEw3ut5', // Steakhouse High Yield USDG, 2.5% performance fee
          'HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E', // Steakhouse USDC, 5%
          'BEEfo7xwgK2ZP13Pxo7qqTPzAteKJmXjVWtMWcXSvbn2', // Steakhouse High Yield USDC, 5%
          'BqBsS4myH82S4yfqeKjXSF7yErWwSi5WTshSzKmHQgzw', // Steakhouse USDG, 5%
          '2eCcHyUfFmiLX5RnNY21Qfndqww7TmwaKBgNXX5Unu7o', // Steakhouse High Yield USD1, 5%
          'CEGA5ps5JvDjYrp6a3RbzJypanxwFzZ3PW5T7MrpdzCC', // Steakhouse USDT, 5%, empty today
        ],
        start: '2025-04-02', // first metrics snapshot of HDsayq..., the oldest of the six
      },
    },
  },
  "syntropia": {
    ...lagoonCurator('Syntropia'),
    methodology: {
      Fees: "Returns of Syntropia's delta-neutral market-making and perpetual funding arbitrage strategies, earned by its Lagoon vaults on Ethereum at each NAV settlement, plus any management, performance, entry and exit fees. NAV losses reduce it.",
      Revenue: "Syntropia's share of the vault fees. The vaults currently charge no management, performance, entry or exit fee, so it is 0.",
      ProtocolRevenue: "Syntropia's share of the vault fees. The vaults currently charge no management, performance, entry or exit fee, so it is 0.",
      SupplySideRevenue: "Strategy returns credited to vault depositors through the share price after fees, plus Lagoon's protocol share of any fees.",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        lagoonVaults: [
          { address: '0x1b2cb79a4564206f53ba80b4d780f251b4ae6765', initializedAt: 1759931243 }, // synUSD (Syntropia USDC Core)
          { address: '0xd17049ed25d8f99fe3bfd10cef2263da9995cfd8', initializedAt: 1753707203 }, // synUSD+ (Syntropia USDC)
          { address: '0x8df3deba711ae4a9af16cbca5e4fbb1402f036d5', initializedAt: 1759932239 }, // synUSDx (Syntropia Boosted)
        ],
        start: '2025-10-15',
      },
    },
  },
  "telosc": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ETHEREUM]: {
        eulerVaultOwners: ['0x7054b25D47b9342dA3517AD41A4BD083De8D3f70', '0x7d07BFdd01422D7b655B333157eB551B9712dCd8'],
        start: '2025-10-04',
      },
      [CHAIN.PLASMA]: {
        eulerVaultOwners: ['0x7054b25D47b9342dA3517AD41A4BD083De8D3f70', '0x7d07BFdd01422D7b655B333157eB551B9712dCd8'],
        start: '2025-09-27',
      },
    },
  },
  "tulip-capital": {
    breakdownFees: true,
    pullHourly: true,
    methodology: {
      Fees: "Total yield earned by the vaults curated by Tulip Capital, fees included: Morpho and Euler vaults (interest) and the Tulipa USDC Lagoon vault (change in depositors' share value at each NAV settlement plus performance, management, entry and exit fees). Losses reduce it.",
      Revenue: "Fees kept by the curator: Morpho and Euler vault performance fees, and Lagoon performance, management, entry and exit fees minted to the vault's fee receiver after Lagoon's share.",
      ProtocolRevenue: "Fees kept by the curator: Morpho and Euler vault performance fees, and Lagoon performance, management, entry and exit fees minted to the vault's fee receiver after Lagoon's share.",
      SupplySideRevenue: "Yield credited to vault depositors after all fees, plus Lagoon's share of the Lagoon vault fees.",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        // the Morpho vaults created with owner 0x59e608E4842162480591032f3c8b0aE55C98d104 are 9Summits vaults, counted in 9summits
        eulerVaultOwners: ['0x7c615e12D1163fc0DdDAA01B51922587034F5C93'],
        // Lagoon vaults the Tulipa TVL adapter lists, minus RockSolid (in rocksolid-network) and Flagship cbBTC (in 9summits)
        lagoonVaults: [
          { address: '0xce0b790ae0d8cf91e01f3fb69025e14569b574f3', initializedAt: 1768838051 }, // Tulipa USDC
        ],
        start: '2025-01-22',
      },
      [CHAIN.BERACHAIN]: {
        eulerVaultOwners: ['0x18d23B961b11079EcD499c0EAD8E4F347e4d3A66'],
        start: '2025-03-17',
      },
      [CHAIN.BOB]: {
        eulerVaultOwners: ['0x7c615e12D1163fc0DdDAA01B51922587034F5C93'],
        start: '2025-03-05',
      },
      [CHAIN.BSC]: {
        eulerVaultOwners: ['0x7c615e12D1163fc0DdDAA01B51922587034F5C93'],
        start: '2025-04-15',
      },
    },
  },
  "vault-bridge": {
    breakdownFees: true,
    doublecounted: true, // also in steakhouse and fees/gauntlet
    externalCurators: true,
    methodology: {
      Fees: "Total yield earned by the Vault Bridge vaults on Morpho, including the curators' performance fees.",
      Revenue: "None: Vault Bridge keeps no share of the vault performance fees, which go to the curators Steakhouse and Gauntlet.",
      ProtocolRevenue: "None: Vault Bridge keeps no share of the vault performance fees, which go to the curators Steakhouse and Gauntlet.",
      SupplySideRevenue: "Yield passed on to vault depositors (mostly the Vault Bridge tokens, which stream it to the connected chain), plus the performance fees paid to the curators Steakhouse and Gauntlet.",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        morpho: ['0xBEefb9f61CC44895d8AEc381373555a64191A9c4', '0xc54b4E08C1Dcc199fdd35c6b5Ab589ffD3428a8d', '0x31A5684983EeE865d943A696AAC155363bA024f9', '0x812B2C6Ab3f4471c0E43D4BB61098a9211017427'],
        start: '2025-05-19',
      },
    },
  },
  "vii-finance": {
    breakdownFees: true,
    methodology: {
      Fees: "Fees paid from token swaps from assets deployed by Vii vaults.",
      SupplySideRevenue: "All fees and interest are distributed to LPs.",
    },
    vaults: {
      [CHAIN.UNICHAIN]: {
        start: '2025-09-01',
        eulerVaultOwners: ['0x12e74f3C61F6b4d17a9c3Fdb3F42e8f18a8bB394'],
      },
    },
  },
  "waterline": {
    doublecounted: true, // also in steakhouse
    externalCurators: true,
    methodology: {
      Fees: "Total yield earned by the Waterline vaults on Morpho, including the performance fees.",
      Revenue: "None: the vault performance fees go to Steakhouse Financial, which services the vaults, and count as Steakhouse revenue.",
      ProtocolRevenue: "None: the vault performance fees go to Steakhouse Financial, which services the vaults, and count as Steakhouse revenue.",
      SupplySideRevenue: "Yield passed on to vault depositors, plus the performance fees paid to Steakhouse Financial, which services the vaults.",
    },
    vaults: {
      [CHAIN.ETHEREUM]: {
        // Waterline, verified curator on api.morpho.org (curator 0xC5fA35a7, owner 0x5c48Cffd).
        // Same vault list as the Waterline TVL adapter.
        morpho: [
          '0xbeEF346d7099865208Ff331e4f648f4154DDAa05', // Waterline Reservoir USDC (V1)
          '0xBEeF1f5Bd88285E5B239B6AAcb991d38ccA23Ac9', // Waterline infiniFi USDC (V1)
        ],
        // Morpho VaultV2s, so fee() reverts and performanceFee() is the fee source.
        morphoV2: [
          '0xBEeFF047C03714965a54b671A37C18beF6b96210', // Waterline Reservoir USDC, created at block 24285335
          '0xAb5955EB671d150527f8E61A42B703832F86616C', // M1 USDC, created at block 25351103
          '0xbeEFF75262b2eC16a3C62a807F02EE7627654931', // Waterline InfiniFi USDC, created at block 24992127
          '0x7d4741ba166B21cf3168A9A0ea71388531C52FF7', // Tenbin USDC, created at block 25504113
        ],
      },
    },
  },
  "yearn-curating": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ETHEREUM]: {
        morphoVaultOwners: ['0xFc5F89d29CCaa86e5410a7ad9D9d280d4455C12B', '0x75a1253432356f90611546a487b5350CEF08780D'],
      },
      [CHAIN.BASE]: {
        morphoVaultOwners: ['0xFc5F89d29CCaa86e5410a7ad9D9d280d4455C12B', '0x50b75d586929ab2f75dc15f07e1b921b7c4ba8fa'],
      },
      [CHAIN.ARBITRUM]: {
        morphoVaultOwners: ['0xFc5F89d29CCaa86e5410a7ad9D9d280d4455C12B'],
        start: '2025-07-22',
      },
      [CHAIN.KATANA]: {
        start: '2025-06-30',
        morphoVaultOwners: ['0xFc5F89d29CCaa86e5410a7ad9D9d280d4455C12B'],
        morphoVaultV2Owners: ['0x75a1253432356f90611546a487b5350CEF08780D'],
      },
    },
  },
  "zerolend-vaults": {
    breakdownFees: true,
    vaults: {
      [CHAIN.ETHEREUM]: {
        eulerVaultOwners: zerolendMultisigs,
        euler: ['0xc42d337861878baa4dc820d9e6b6c667c2b57e8a', '0x1ab9e92cfde84f38868753d30ffc43f812b803c5', '0xc364fd9637fe562a2d5a1cbc7d1ab7f32be900ef'],
        start: '2025-07-01',
      },
      [CHAIN.LINEA]: {
        eulerVaultOwners: zerolendMultisigs,
        euler: ['0x14efcc1ae56e2ff75204ef2fb0de43378d0beada', '0x085f80df643307e04f23281f6fdbfaa13865e852', '0x9ac2f0a564b7396a8692e1558d23a12d5a2abb1f'],
        start: '2025-07-01',
      },
      [CHAIN.BERACHAIN]: {
        eulerVaultOwners: zerolendMultisigs,
        euler: ['0x28C96C7028451454729750171BD3Bb95D7261B5a', '0x112B77A77753b092306b1c04Bd70215FeD4e00a1', '0x1B33D24C4C78a61DA80Cfa2d0dB72ca0851d5fb1', '0x2247B618251b8d913F3fD10B749e7bfa3E3a28db', '0x401c4633dCa173bf75ac85F2D270d98c063F54CF', '0x2Bf927248f86Bd78ce300d00C7c8A175e3e0B38a'],
        start: '2025-07-01',
      },
      // [CHAIN.SONIC]: {
      //   eulerVaultOwners: zerolendMultisigs,
      //   euler: ['0x8c7a2c0729afb927da27d4c9aa172bc5a5fb12bb', '0x9ccf74e64922d8a48b87aa4200b7c27b2b1d860a'],
      // },
    },
  },
};

const protocols: Record<string, any> = {};
for (const [name, config] of Object.entries(configs)) {
  protocols[name] = getCuratorExport(config);
}

export const { protocolList, getAdapter } = createFactoryExports(protocols);
