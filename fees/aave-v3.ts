import { CHAIN } from '../helpers/chains'
import { getPoolFees, AaveLendingPoolConfig } from '../helpers/aave'
import AaveAbis from '../helpers/aave/abi'
import { BaseAdapter, FetchOptions, SimpleAdapter } from '../adapters/types'
import ADDRESSES from '../helpers/coreAssets.json'
import { addTokensReceived } from '../helpers/token'
import { getAlliumChain, queryAllium } from '../helpers/allium'
import { METRIC } from '../helpers/metrics'

export const AaveMarkets: {[key: string]: Array<AaveLendingPoolConfig>} = {
  [CHAIN.ETHEREUM]: [
    // core market
    {
      version: 3,
      lendingPoolProxy: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2',
      dataProvider: '0x7b4eb56e7cd4b454ba8ff71e4518426369a138a3',
      dataProvider2: '0x41393e5e337606dc3821075Af65AeE84D7688CBD',
      selfLoanAssets: {
        '0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f': 'GHO',
      },
      // The GHO Stability Modules (GSM 4626) hold waEthUSDC/waEthUSDT, wrappers of Core aUSDC/aUSDT, from
      // 2025-03-17 when they became GHO facilitators. Their yield above the GHO issued is cumulated into the
      // GSM's accrued fees for the Collector (Gsm4626._cumulateYieldInGho), so it is DAO money.
      daoSupplierAssets: {
        '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': {
          symbol: 'GSM',
          aToken: '0x98c23e9d8f34fefb1b7bd6a91b7ff122f4e16f5c',
          wrapper: '0xd4fa2d31b7968e448877f69a96de69f5de8cd23e', // waEthUSDC
          suppliers: ['0xfeeb6fe430b7523fef2a38327241ee7153779535', '0x3a3868898305f04bec7fea77becff04c13444112'], // GSM 4626 waEthUSDC, old and current
          start: 1742169600, // 2025-03-17
        },
        '0xdac17f958d2ee523a2206206994597c13d831ec7': {
          symbol: 'GSM',
          aToken: '0x23878914efe38d27c4d67ab83ed1b93a74d4086a',
          wrapper: '0x7bc3485026ac48b6cf9baf0a377477fff5703af8', // waEthUSDT
          suppliers: ['0x535b2f7c20b9c83d70e519cf9991578ef9816b7b', '0x882285e62656b9623af136ce3078c6bdcc33f5e3'], // GSM 4626 waEthUSDT, old and current
          start: 1742169600, // 2025-03-17
        },
      },
    },

    // lido market
    {
      version: 3,
      lendingPoolProxy: '0x4e033931ad43597d96d6bcc25c280717730b58b1',
      dataProvider: '0xa3206d66cf94aa1e93b21a9d8d409d6375309f4a',
      dataProvider2: '0x08795CFE08C7a81dCDFf482BbAAF474B240f31cD',
      daoSupplierAssets: {
        '0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f': {
          symbol: 'GHO',
          aToken: '0x18efe565a5373f430e2f809b97de30335b3ad96a',
          suppliers: ['0x2ce01c87fec1b71a9041c52caed46fc5f4807285'], // LidoGhoDirectMinter, GHO facilitator
        },
      },
    },

    // ether.fi market
    {
      version: 3,
      lendingPoolProxy: '0x0AA97c284e98396202b6A04024F5E2c65026F3c0',
      dataProvider: '0x8Cb4b66f7B13F2Ae4D3c91338fC007dbF8C14208',
      dataProvider2: '0xE7d490885A68f00d9886508DF281D67263ed5758'
    },

    // horizon market
    {
      version: 3,
      lendingPoolProxy: '0xAe05Cd22df81871bc7cC2a04BeCfb516bFe332C8',
      dataProvider: '0x53519c32f73fE1797d10210c4950fFeBa3b21504',
      daoSupplierAssets: {
        '0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f': {
          symbol: 'GHO',
          aToken: '0x946281a2d0dd6e650d08f74833323d66ae4c8b12',
          suppliers: ['0xe10c78a3ac7f016ed2de1a89c5479b1039eab9ea'], // HorizonGhoDirectMinter, GHO facilitator
        },
      },
    },
  ],
  [CHAIN.OPTIMISM]: [
    {
      version: 3,
      lendingPoolProxy: '0x794a61358d6845594f94dc1db02a252b5b4814ad',
      dataProvider: '0x69fa688f1dc47d4b5d8029d5a35fb7a548310654',
      dataProvider2: '0x7F23D86Ee20D869112572136221e173428DD740B'
    },
  ],
  [CHAIN.ARBITRUM]: [
    {
      version: 3,
      lendingPoolProxy: '0x794a61358d6845594f94dc1db02a252b5b4814ad',
      dataProvider: '0x69fa688f1dc47d4b5d8029d5a35fb7a548310654',
      dataProvider2: '0x7F23D86Ee20D869112572136221e173428DD740B',
      // GSM 4626 holding waArbUSDCn, see Core market
      daoSupplierAssets: {
        '0xaf88d065e77c8cc2239327c5edb3a432268e5831': {
          symbol: 'GSM',
          aToken: '0x724dc807b04555b71ed48a6896b6f41593b8c637',
          wrapper: '0x7f6501d3b98ee91f9b9535e4b0ac710fb0f9e0bc', // waArbUSDCn
          suppliers: ['0x1aee7a618b0cc687cced9ab796e464062f1508ca'], // GSM_USDCn
          start: 1789516800, // 2026-09-16
        },
      },
    },
  ],
  [CHAIN.POLYGON]: [
    {
      version: 3,
      lendingPoolProxy: '0x794a61358d6845594f94dc1db02a252b5b4814ad',
      dataProvider: '0x69fa688f1dc47d4b5d8029d5a35fb7a548310654',
      dataProvider2: '0x7F23D86Ee20D869112572136221e173428DD740B'
    },
  ],
  [CHAIN.AVAX]: [
    {
      version: 3,
      lendingPoolProxy: '0x794a61358d6845594f94dc1db02a252b5b4814ad',
      dataProvider: '0x69fa688f1dc47d4b5d8029d5a35fb7a548310654',
      dataProvider2: '0x7F23D86Ee20D869112572136221e173428DD740B'
    },
  ],
  [CHAIN.FANTOM]: [
    {
      version: 3,
      lendingPoolProxy: '0x794a61358d6845594f94dc1db02a252b5b4814ad',
      dataProvider: '0x69fa688f1dc47d4b5d8029d5a35fb7a548310654',
      dataProvider2: '0x69FA688f1Dc47d4B5d8029D5a35FB7a548310654'
    },
  ],
  [CHAIN.BASE]: [
    {
      version: 3,
      lendingPoolProxy: '0xa238dd80c259a72e81d7e4664a9801593f98d1c5',
      dataProvider: '0x2d8a3c5677189723c4cb8873cfc9c8976fdf38ac',
      dataProvider2: '0xd82a47fdebB5bf5329b09441C3DaB4b5df2153Ad'
    },
  ],
  [CHAIN.METIS]: [
    {
      version: 3,
      lendingPoolProxy: '0x90df02551bb792286e8d4f13e0e357b4bf1d6a57',
      dataProvider: '0x99411fc17ad1b56f49719e3850b2cdcc0f9bbfd8',
      dataProvider2: '0xC01372469A17b6716A38F00c277533917B6859c0'
    },
  ],
  [CHAIN.XDAI]: [
    {
      version: 3,
      lendingPoolProxy: '0xb50201558b00496a145fe76f7424749556e326d8',
      dataProvider: '0x501b4c19dd9c2e06e94da7b6d5ed4dda013ec741',
      dataProvider2: '0x57038C3e3Fe0a170BB72DE2fD56E98e4d1a69717'
    },
  ],
  [CHAIN.BSC]: [
    {
      version: 3,
      lendingPoolProxy: '0x6807dc923806fe8fd134338eabca509979a7e0cb',
      dataProvider: '0x41585c50524fb8c3899b43d7d797d9486aac94db',
      dataProvider2: '0x23dF2a19384231aFD114b036C14b6b03324D79BC'
    },
  ],
  [CHAIN.SCROLL]: [
    {
      version: 3,
      lendingPoolProxy: '0x11fCfe756c05AD438e312a7fd934381537D3cFfe',
      dataProvider: '0xa99F4E69acF23C6838DE90dD1B5c02EA928A53ee',
      dataProvider2: '0xe2108b60623C6Dcf7bBd535bD15a451fd0811f7b'
    },
  ],
  [CHAIN.ERA]: [
    {
      version: 3,
      lendingPoolProxy: '0x78e30497a3c7527d953c6B1E3541b021A98Ac43c',
      dataProvider: '0x48B96565291d1B23a014bb9f68E07F4B2bb3Cd6D',
      dataProvider2: '0x5F2A704cE47B373c908fE8A29514249469b52b99'
    },
  ],
  [CHAIN.LINEA]: [
    {
      version: 3,
      lendingPoolProxy: '0xc47b8C00b0f69a36fa203Ffeac0334874574a8Ac',
      dataProvider: '0x2D97F8FA96886Fd923c065F5457F9DDd494e3877',
    },
  ],
  [CHAIN.SONIC]: [
    {
      version: 3,
      lendingPoolProxy: '0x5362dBb1e601abF3a4c14c22ffEdA64042E5eAA3',
      dataProvider: '0x306c124fFba5f2Bc0BcAf40D249cf19D492440b9',
    },
  ],
  [CHAIN.CELO]: [
    {
      version: 3,
      lendingPoolProxy: '0x3E59A31363E2ad014dcbc521c4a0d5757d9f3402',
      dataProvider: '0x33b7d355613110b4E842f5f7057Ccd36fb4cee28',
    },
  ],
  [CHAIN.SONEIUM]: [
    {
      version: 3,
      lendingPoolProxy: '0xDd3d7A7d03D9fD9ef45f3E587287922eF65CA38B',
      dataProvider: '0xa0208CE8356ad6C5EC6dFb8996c9A6B828212022',
    },
  ],
  [CHAIN.PLASMA]: [
    {
      version: 3,
      lendingPoolProxy: '0x925a2A7214Ed92428B5b1B090F80b25700095e12',
      dataProvider: '0xf2D6E38B407e31E7E7e4a16E6769728b76c7419F',
      // GSM 4626 holding waPlaUSDT0, see Core market
      daoSupplierAssets: {
        '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb': {
          symbol: 'GSM',
          aToken: '0x5d72a9d9a9510cd8cbdba12ac62593a58930a948',
          wrapper: '0xe0126f0c4451b2b917064a93040fd4770d6774b5', // waPlaUSDT0
          suppliers: ['0xd06114f714becd6f373e5ce94e07278ef46ebf37'], // GSM_USDT
          start: 1773014400, // 2026-03-09
        },
      },
    },
  ],
  [CHAIN.MEGAETH]: [
    {
      version: 3,
      lendingPoolProxy: '0x7e324AbC5De01d112AfC03a584966ff199741C28',
      dataProvider: '0x9588b453A4EE24a420830CB3302195cA7aA3b403',
    },
  ],
  [CHAIN.MANTLE]: [
    {
      version: 3,
      lendingPoolProxy: '0x458F293454fE0d67EC0655f3672301301DD51422',
      dataProvider: '0x487c5c669D9eee6057C44973207101276cf73b68',
    },
  ],
  [CHAIN.XLAYER]: [
    {
      version: 3,
      lendingPoolProxy: '0xE3F3Caefdd7180F884c01E57f65Df979Af84f116',
      dataProvider: '0x6C505C31714f14e8af2A03633EB2Cdfb4959138F',
    },
  ],
  [CHAIN.MONAD]: [
    {
      version: 3,
      lendingPoolProxy: '0x69a5F9AD4f96ebf0a0C792dD42a01cC5C0102fef',
      dataProvider: '0xB65A68B98274ef7D9a60E0C0747dD1BEc3D32fad',
      // GSM 4626 holding waMonUSDC, see Core market
      daoSupplierAssets: {
        '0x754704bc059f8c67012fed69bc8a327a5aafb603': {
          symbol: 'GSM',
          aToken: '0x35a73bacb179d3740395a3cecc87ff2e581d6042',
          wrapper: '0xc554affe2f581f5e0811e0d42d484ecac5c6b8e2', // waMonUSDC
          suppliers: ['0x3cf3779eef770931543acd2c7f6ecd1b37e35cab'], // GSM_USDC
          start: 1788307200, // 2026-09-02
        },
      },
    },
  ]
}

const methodology = {
  Fees: 'Include borrow interest, flashloan fee, liquidation fee, penalty paid by borrowers, swap fees from the Aave frontend (Paraswap, then CoW Swap), and GHO Stability Module swap fees on Ethereum, Arbitrum, Plasma and Monad.',
  Revenue: 'Amount of fees go to Aave treasury.',
  SupplySideRevenue: 'Amount of fees distributed to suppliers.',
  ProtocolRevenue: 'Amount of fees go to Aave treasury.',
  HoldersRevenue: 'Aave starts buy back AAVE tokens using Aave Treasury after 9th April 2025.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'All interest paid by borrowers from all markets (excluding GHO).',
    'Borrow Interest GHO': 'Interest paid by GHO borrowers in the Core market, and in the Prime and Horizon markets the part of GHO supplier interest earned by the Aave DAO GHO facilitators (GhoDirectMinter) that supply GHO there.',
    [METRIC.LIQUIDATION_FEES]: 'Fees from liquidation penalty and bonuses.',
    [METRIC.FLASHLOAN_FEES]: 'Flashloan fees paid by flashloan borrowers and executors.',
    'Paraswap Partner Fees': 'Swap fees share from Paraswap from users by using Aave frontend.',
    'CowSwap Partner Fees': 'Partner fee on swaps made through CoW Swap from the Aave frontend, paid weekly by CoW Protocol to the Aave Collector since 23 April 2026.',
    'GSM Swap Fees': 'GHO fee charged on each swap between GHO and USDC or USDT (or their Aave waToken wrappers) in the GHO Stability Modules on Ethereum, Arbitrum, Plasma and Monad, counted when the swap happens.',
    'Borrow Interest GSM': 'Supplier interest on the USDC and USDT that the GHO Stability Modules hold as Aave waTokens: in the Ethereum Core market since 17 March 2025, on Plasma since 9 March 2026, on Monad since 2 September 2026 and on Arbitrum since 16 September 2026.',
  },
  Revenue: {
    [METRIC.BORROW_INTEREST]: 'A portion of interest paid by borrowers from all markets (excluding GHO).',
    'Borrow Interest GHO': '100% of GHO interest in the Core market, and the GHO supplier interest earned by the Aave DAO GHO facilitators in the Prime and Horizon markets.',
    [METRIC.LIQUIDATION_FEES]: 'A portion of fees from liquidation penalty and bonuses.',
    [METRIC.FLASHLOAN_FEES]: 'A portion of fees paid by flashloan borrowers and executors.',
    'Paraswap Partner Fees': 'Swap fees share from Paraswap from users by using Aave frontend.',
    'CowSwap Partner Fees': 'All of the CoW Swap partner fee from the Aave frontend is paid to the Aave Collector.',
    'Chainlink SVR': 'Part of the liquidation bonus that liquidators bid in Chainlink SVR auctions and that goes to the Aave Collector: on Ethereum the ETH the Chainlink SVR Safe pays the Collector, counted when paid; on Base and Arbitrum, 65% of the winning bids in Aave liquidations, counted at the liquidation.',
    'GSM Swap Fees': 'All GHO Stability Module swap fees accrue to the Aave Collector, the GSM GHO treasury.',
    'Borrow Interest GSM': 'All interest on the USDC and USDT waTokens held by the GHO Stability Modules, which the modules turn into GHO fees for the Aave Collector.',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: 'Amount of interest distributed to lenders from all markets (excluding GHO).',
    'Borrow Interest GHO': 'No supply side revenue for lenders on GHO market, nor on the GHO supplied by the Aave DAO GHO facilitators in the Prime and Horizon markets.',
    [METRIC.LIQUIDATION_FEES]: 'Liquidation bonuses kept by liquidators, less the part of their Chainlink SVR bids that goes to the Aave Collector: on Ethereum the ETH the Chainlink SVR Safe pays the Collector, on the day paid (negative on days a payout is larger than the day\'s bonuses), and on Base and Arbitrum 65% of the bids, at the liquidation.',
    [METRIC.FLASHLOAN_FEES]: 'Flashloan fees paid by flashloan borrowers and executors are distributed to lenders.',
    'Borrow Interest GSM': 'No supply side revenue on the USDC and USDT waTokens held by the GHO Stability Modules.',
  },
  ProtocolRevenue: {
    [METRIC.BORROW_INTEREST]: 'Amount of interest distributed to lenders from all markets (excluding GHO) are collected by Aave treasury.',
    'Borrow Interest GHO': 'All interest paid on the Core GHO market, and the GHO supplier interest earned by the Aave DAO GHO facilitators in the Prime and Horizon markets, are collected by Aave treasury.',
    [METRIC.LIQUIDATION_FEES]: 'A portion of fees from liquidation penalty and bonuses are colected by Aave treasury.',
    [METRIC.FLASHLOAN_FEES]: 'A portion of fees paid by flashloan borrowers and executors are collected by Aave treasury.',
    'Paraswap Partner Fees': 'Swap fees share from Paraswap from users by using Aave frontend.',
    'CowSwap Partner Fees': 'All of the CoW Swap partner fee from the Aave frontend is paid to the Aave Collector.',
    'Chainlink SVR': 'Part of the liquidation bonus that liquidators bid in Chainlink SVR auctions and that goes to the Aave Collector: on Ethereum the ETH the Chainlink SVR Safe pays the Collector, counted when paid; on Base and Arbitrum, 65% of the winning bids in Aave liquidations, counted at the liquidation.',
    'GSM Swap Fees': 'All GHO Stability Module swap fees accrue to the Aave Collector, the GSM GHO treasury.',
    'Borrow Interest GSM': 'All interest on the USDC and USDT waTokens held by the GHO Stability Modules, which the modules turn into GHO fees for the Aave Collector.',
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: "Aave starts buy back AAVE tokens using Aave Treasury after 9th April 2025. They bought daily basic, but there are days they didn't."
  },
}

const AaveNonBuybackTransferAddresses = [
  ADDRESSES.null,
  '0x4da27a545c0c5b758a6ba100e3a049001de870f5', // stkAAVE
  '0xdef1fa4cefe67365ba046a7c630d6b885298e210', // deployer
  '0x25f2226b597e8f9514b3f68f00f494cf4f286491', // ecosystem reserve
  '0x1BDecEAE83c6Ca0f4D78Ee46D40881FAb26b10b1', // vesting
  '0xA700b4eB416Be35b2911fd5Dee80678ff64fF6C9', // aave_eth
]

const AaveBuyBackTreasury = '0x22740deBa78d5a0c24C58C740e3715ec29de1bFa';
// One-off AAVE transfers into the buyback treasury from unrelated EOAs. The buyback
// programme was paused in April 2026 (#10535) and these senders were never funded by
// the protocol, so they are not treasury buybacks.
const AaveNonBuybackTransactions = new Set([
  '0x4f007edfa6cdb8a4f3b96df10235867d97e87fdd29e54b2679c625aa637bc7c8', // 0.15 AAVE, 2026-06-16
  '0xc8ec048914b138379c83b97d1d560eeba5d6f80cfdb33d4442c82996991115ff', // 1,405 AAVE, 2026-06-24
  '0xdc38f874d16b7cbb75268b7d375f82ac17ff91ef606532ac72144d7d06827fd0', // 5,983 AAVE, 2026-06-24
].map((tx) => tx.toLowerCase()))
const CowSettlement = '0x9008D19f58AAbD9eD0D60971565AA8510560ab41';
const VeloraAugustusV6 = '0x6a000f20005980200259b80c5102003040001068';
// Chainlink SVR (Smart Value Recapture) distribution Safe. Builders refund the winning
// MEV-Share bids for Aave V3 Ethereum liquidations to it, and it pays Aave's part to the
// Aave Collector in batches, since 2025-04-08. Methodology: see Chainlink ARFC linked from #6464.
const ChainlinkSVRDistributor = '0x149b41b1e4c00b5f9aa34b14fd9f84cfd2f014e5';
// On Base and Arbitrum SVR runs as Atlas auctions (https://docs.chain.link/data-feeds/svr-feeds/searcher-onboarding-atlas);
// Aave gets 65% of the winning bids: https://governance.aave.com/t/arfc-svr-expansion-next-phase-of-multi-network-expansion/25332
const AtlasSolverTxResultEvent = 'event SolverTxResult(address indexed solverTo, address indexed solverFrom, address indexed dAppControl, address bidToken, uint256 bidAmount, bool executed, bool success, uint256 result)';
const AaveSvrBidShare = 0.65;
// CoW Protocol pays partner fees weekly, in the native token, from its "Solver payouts" Safe
// (https://docs.cow.fi/governance/multisigs); on Arbitrum and Polygon it pays from 0x66331f0b..., a Safe that
// shares its owners. Since 2026-04-23 the Aave frontend's CoW Swap partner fee (app codes aave-v3-interface-*)
// is paid to the Aave Collector on the chains below that set cowPartnerFeePayer, instead of to Aave Labs:
// https://governance.aave.com/t/routing-swap-and-horizon-fees-to-dao-collector-addresses/24462
// e.g. https://etherscan.io/tx/0xec185f9b0ac760522d8fdf3161d0dbc3939355f3280eee47061d1bc956de4f23
const CowPayoutSafe = '0xa03be496e67ec29bc62f01a428683d7f9c204930';
const CowPayoutSafeArbitrumPolygon = '0x66331f0b9cb30d38779c786bda5a3d57d12fba50';
const CowPartnerFeesToCollectorFrom = 1776902400; // 2026-04-23, the first payout to a Collector
// GHO Stability Modules (GSM) and the GHO token of each chain. Swap fees are charged in GHO and accrue to the Collector
// (getGhoTreasury). Source: https://github.com/aave/gho-core/tree/main/src/contracts/facilitators/gsm
// On Ethereum (GHO facilitators, since 2026-03-04 GhoReserve entities) each is only live in its own era: USDC and USDT
// (2024-01-29 to 2025-03-17), GSM 4626 waEthUSDC and waEthUSDT (2025-03-17 to 2026-03-04), and the current GSM 4626
// waEthUSDC and waEthUSDT. The other chains have one GSM 4626 each:
// https://github.com/aave-dao/aave-address-book/tree/main/src/ts (GhoPlasma.ts, GhoArbitrum.ts, GhoMonad.ts);
// addresses are in chainConfig[chain].gsm
const GsmBuyAssetEvent = 'event BuyAsset(address indexed originator, address indexed receiver, uint256 underlyingAmount, uint256 ghoAmount, uint256 fee)';
const GsmSellAssetEvent = 'event SellAsset(address indexed originator, address indexed receiver, uint256 underlyingAmount, uint256 ghoAmount, uint256 fee)';
export const chainConfig: Record<string, any> = {
  [CHAIN.ETHEREUM]: {
    pools: AaveMarkets[CHAIN.ETHEREUM],
    treasuryCollector: '0x464C71f6c2F760DdA6093dCB91C24c39e5d6e18c',
    veloraAugustus: VeloraAugustusV6,
    chainlinkSvrDistributor: ChainlinkSVRDistributor,
    cowPartnerFeePayer: CowPayoutSafe,
    gsm: {
      gho: '0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f',
      modules: [
        '0x0d8effc11df3f229aa1ea0509bc9dfa632a13578',
        '0x686f8d21520f4ecec7ba577be08354f4d1eb8262',
        '0xfeeb6fe430b7523fef2a38327241ee7153779535',
        '0x535b2f7c20b9c83d70e519cf9991578ef9816b7b',
        '0x3a3868898305f04bec7fea77becff04c13444112',
        '0x882285e62656b9623af136ce3078c6bdcc33f5e3',
      ],
    },
    start: '2023-01-01',
  },
  [CHAIN.OPTIMISM]: {
    pools: AaveMarkets[CHAIN.OPTIMISM],
    treasuryCollector: '0xB2289E329D2F85F1eD31Adbb30eA345278F21bcf',
    veloraAugustus: VeloraAugustusV6,
    start: '2022-08-05',
  },
  [CHAIN.ARBITRUM]: {
    pools: AaveMarkets[CHAIN.ARBITRUM],
    start: '2022-03-12',
    treasuryCollector: '0x053D55f9B5AF8694c503EB288a1B7E552f590710',
    veloraAugustus: VeloraAugustusV6,
    cowPartnerFeePayer: CowPayoutSafeArbitrumPolygon,
    chainlinkSvrAtlas: { atlas: '0x8ad1aE9D97C79aA68A0a151E83ff3942f68F86C1', dAppControl: '0xe15BBa987C002ecc3586e81244517877D294d291' },
    gsm: {
      gho: '0x7dff72693f6a4149b17e7c6314655f6a9f7c8b33',
      modules: ['0x1aee7a618b0cc687cced9ab796e464062f1508ca'],
    },
  },
  [CHAIN.POLYGON]: {
    pools: AaveMarkets[CHAIN.POLYGON],
    start: '2022-03-12',
    treasuryCollector: '0xe8599F3cc5D38a9aD6F3684cd5CEa72f10Dbc383',
    veloraAugustus: VeloraAugustusV6,
    cowPartnerFeePayer: CowPayoutSafeArbitrumPolygon,
  },
  [CHAIN.AVAX]: {
    pools: AaveMarkets[CHAIN.AVAX],
    start: '2022-03-12',
    treasuryCollector: '0x5ba7fd868c40c16f7aDfAe6CF87121E13FC2F7a0',
    veloraAugustus: VeloraAugustusV6,
    cowPartnerFeePayer: CowPayoutSafe,
  },
  [CHAIN.FANTOM]: {
    pools: AaveMarkets[CHAIN.FANTOM],
    start: '2022-03-12',
  },
  [CHAIN.BASE]: {
    pools: AaveMarkets[CHAIN.BASE],
    start: '2023-08-09',
    treasuryCollector: '0xBA9424d650A4F5c80a0dA641254d1AcCE2A37057',
    veloraAugustus: VeloraAugustusV6,
    cowPartnerFeePayer: CowPayoutSafe,
    chainlinkSvrAtlas: { atlas: '0x583dcFef0D240DC80753F0F0B26513feE27D9B77', dAppControl: '0xa5E1a36938769cbd5a26f5e19D8FCB379f597c83' },
  },
  [CHAIN.BSC]: {
    pools: AaveMarkets[CHAIN.BSC],
    start: '2023-11-18',
    treasuryCollector: '0x25Ec457d1778b0E5316e7f38f3c22baF413F1A8C',
    veloraAugustus: VeloraAugustusV6,
    cowPartnerFeePayer: CowPayoutSafe,
  },
  [CHAIN.METIS]: {
    pools: AaveMarkets[CHAIN.METIS],
    start: '2023-04-24',
  },
  [CHAIN.XDAI]: {
    pools: AaveMarkets[CHAIN.XDAI],
    start: '2023-10-05',
    treasuryCollector: '0x3e652E97ff339B73421f824F5b03d75b62F1Fb51',
    veloraAugustus: VeloraAugustusV6,
    cowPartnerFeePayer: CowPayoutSafe,
  },
  [CHAIN.SCROLL]: {
    pools: AaveMarkets[CHAIN.SCROLL],
    start: '2024-01-21',
  },
  [CHAIN.ERA]: {
    pools: AaveMarkets[CHAIN.ERA],
    start: '2024-09-09',
  },
  [CHAIN.LINEA]: {
    pools: AaveMarkets[CHAIN.LINEA],
    start: '2024-11-24',
  },
  [CHAIN.SONIC]: {
    pools: AaveMarkets[CHAIN.SONIC],
    start: '2025-02-16',
    treasuryCollector: '0x1aB55bBdD5DF0782BBCf73553Af93BC6B29A286B',
    veloraAugustus: VeloraAugustusV6,
  },
  [CHAIN.CELO]: {
    pools: AaveMarkets[CHAIN.CELO],
    start: '2025-02-16',
  },
  [CHAIN.SONEIUM]: {
    pools: AaveMarkets[CHAIN.SONEIUM],
    start: '2025-05-14',
  },
  [CHAIN.PLASMA]: {
    pools: AaveMarkets[CHAIN.PLASMA],
    start: '2025-09-25',
    gsm: {
      gho: '0xb77e872a68c62cfc0dfb02c067ecc3da23b4bbf3',
      modules: ['0xd06114f714becd6f373e5ce94e07278ef46ebf37'],
    },
  },
  [CHAIN.MEGAETH]: {
    pools: AaveMarkets[CHAIN.MEGAETH],
    start: '2026-02-09',
  },
  [CHAIN.MANTLE]: {
    pools: AaveMarkets[CHAIN.MANTLE],
    start: '2026-01-16',
  },
  [CHAIN.XLAYER]: {
    pools: AaveMarkets[CHAIN.XLAYER],
    start: '2026-03-30',
  },
  [CHAIN.MONAD]: {
    pools: AaveMarkets[CHAIN.MONAD],
    start: '2026-06-17',
    gsm: {
      gho: '0xfc421ad3c883bf9e7c4f42de845c4e4405799e73',
      modules: ['0x3cf3779eef770931543acd2c7f6ecd1b37e35cab'],
    },
  },
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()

  // There was an upgrade between these dates (Oct 8-17, 2024) and the dataProvider contracts don't work, so we use the backup contracts
  const pools = AaveMarkets[options.chain].map(pool => {
    if (pool.dataProvider2 &&
        options.startTimestamp >= 1728345600 &&
        options.endTimestamp <= 1729209599) {
      return { ...pool, dataProvider: pool.dataProvider2 };
    }
    return pool;
  });

  for (const pool of pools) {
    await getPoolFees(pool, options, {
      dailyFees,
      dailySupplySideRevenue,
      dailyProtocolRevenue,
    })
  }

  // Chainlink SVR on Base and Arbitrum: liquidators pay the bid out of their bonus, so Aave's share moves from supply side to revenue
  const { chainlinkSvrAtlas } = chainConfig[options.chain]
  if (chainlinkSvrAtlas) {
    const liquidations = await options.getLogs({ targets: pools.map(pool => pool.lendingPoolProxy), eventAbi: AaveAbis.LiquidationEvent, onlyArgs: false })
    const liquidationTxs = new Set(liquidations.map(log => log.transactionHash.toLowerCase()))
    const bids = await options.getLogs({ target: chainlinkSvrAtlas.atlas, eventAbi: AtlasSolverTxResultEvent, onlyArgs: false })
    for (const { args, transactionHash } of bids) {
      if (!args.success || args.dAppControl.toLowerCase() !== chainlinkSvrAtlas.dAppControl.toLowerCase()) continue
      if (!liquidationTxs.has(transactionHash.toLowerCase())) continue
      const aaveShare = Number(args.bidAmount) * AaveSvrBidShare
      dailyProtocolRevenue.add(args.bidToken, aaveShare, 'Chainlink SVR')
      dailySupplySideRevenue.subtractToken(args.bidToken, aaveShare, METRIC.LIQUIDATION_FEES)
    }
  }

  const dailyHoldersRevenue = options.createBalances()
  if (options.chain === CHAIN.ETHEREUM) {
    // AAVE Buybacks https://app.aave.com/governance/v3/proposal/?proposalId=286
    const treasuryCollector = chainConfig[options.chain].treasuryCollector
    const nonBuybackTransferAddresses = new Set([...AaveNonBuybackTransferAddresses, AaveBuyBackTreasury, treasuryCollector].map((a) => a.toLowerCase()))
    const buybackReceived = await addTokensReceived({
      options,
      tokens: [ADDRESSES.ethereum.AAVE],
      target: AaveBuyBackTreasury,
      logFilter: (log) => !nonBuybackTransferAddresses.has((log.from_address ?? "").toLowerCase())
        && !AaveNonBuybackTransactions.has((log.transactionHash ?? "").toLowerCase()),
    })
    dailyHoldersRevenue.addBalances(buybackReceived, METRIC.TOKEN_BUY_BACK)
    const collectorBuybacks = await addTokensReceived({
      options,
      tokens: [ADDRESSES.ethereum.AAVE],
      target: treasuryCollector,
      fromAdddesses: [CowSettlement],
    })
    dailyHoldersRevenue.addBalances(collectorBuybacks, METRIC.TOKEN_BUY_BACK)

    // Chainlink SVR — MEV recapture from Aave V3 Ethereum liquidations.
    // The winning searcher is the liquidator and pays its bid out of the liquidation bonus that
    // getPoolFees already books in dailyFees, so Aave's part moves from supply side to revenue,
    // as on Base and Arbitrum. The Safe pays it to the Collector (native ETH) via
    // Safe.execTransaction, which the standard sdk indexer doesn't surface (internal trace,
    // not top-level tx). Allium's native_token_transfers covers those internal value transfers.
    // Payouts are batched, so supply side is negative on days a payout is larger than that day's bonuses.
    if (chainConfig[options.chain].chainlinkSvrDistributor) {
      const [{ amount }] = await queryAllium(`
        SELECT COALESCE(SUM(raw_amount), 0) AS amount
        FROM ${getAlliumChain(options.chain)}.assets.native_token_transfers
        WHERE to_address = '${chainConfig[options.chain].treasuryCollector.toLowerCase()}'
          AND from_address = '${chainConfig[options.chain].chainlinkSvrDistributor.toLowerCase()}'
          AND transfer_type = 'value_transfer'
          AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      `)
      dailyProtocolRevenue.addGasToken(amount, 'Chainlink SVR')
      dailySupplySideRevenue.subtractToken(ADDRESSES.null, amount, METRIC.LIQUIDATION_FEES)
    }
  }

  // GHO Stability Module swap fees, counted at swap time rather than when distributeFeesToTreasury sends them
  const { gsm } = chainConfig[options.chain]
  if (gsm) {
    for (const eventAbi of [GsmBuyAssetEvent, GsmSellAssetEvent]) {
      const swaps = await options.getLogs({ targets: gsm.modules, eventAbi })
      for (const swap of swaps) {
        dailyFees.add(gsm.gho, swap.fee, 'GSM Swap Fees')
        dailyProtocolRevenue.add(gsm.gho, swap.fee, 'GSM Swap Fees')
      }
    }
  }
  
  // swap fees share from CoW Swap, paid to the collector by CoW Protocol's payout Safe through
  // Safe.execTransaction (internal value transfers), so read from Allium like the SVR leg above
  if (chainConfig[options.chain].cowPartnerFeePayer && options.endTimestamp > CowPartnerFeesToCollectorFrom) {
    const [{ amount }] = await queryAllium(`
      SELECT COALESCE(SUM(raw_amount), 0) AS amount
      FROM ${getAlliumChain(options.chain)}.assets.native_token_transfers
      WHERE to_address = '${chainConfig[options.chain].treasuryCollector.toLowerCase()}'
        AND from_address = '${chainConfig[options.chain].cowPartnerFeePayer}'
        AND transfer_type = 'value_transfer'
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    `)
    dailyFees.addGasToken(amount, 'CowSwap Partner Fees')
    dailyProtocolRevenue.addGasToken(amount, 'CowSwap Partner Fees')
  }

  // swap fees share from Paraswap
  if (chainConfig[options.chain].treasuryCollector && chainConfig[options.chain].veloraAugustus) {
    const paraswapFees = await addTokensReceived({
      options,
      target: chainConfig[options.chain].treasuryCollector,
      fromAdddesses: [chainConfig[options.chain].veloraAugustus],
    });
    dailyFees.add(paraswapFees, 'Paraswap Partner Fees');
    dailyProtocolRevenue.add(paraswapFees, 'Paraswap Partner Fees');
  }

  return {
    dailyFees,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // Ethereum supply side is negative on days a batched Chainlink SVR payout is larger than that day's liquidation bonuses
  methodology,
  breakdownMethodology,
  adapter: {}
}
for (const [chain, config] of Object.entries(chainConfig)) {
  (adapter.adapter as BaseAdapter)[chain] = {
    fetch,
    start: config.start,
  }
}

export default adapter
