import { CHAIN } from "../chains"
import { DefaultVaultsBlacklisted } from "../lists"

export const ABI = {
  ERC4626: {
    asset: 'address:asset',
    decimals: 'uint8:decimals',
    converttoAssets: 'function convertToAssets(uint256 shares) view returns (uint256 assets)',
    totalAssets: 'uint256:totalAssets',
    totalSupply: 'uint256:totalSupply',
  },
  morpho: {
    fee: 'uint256:fee',
    performanceFee: 'uint256:performanceFee', // rate per assets
    managementFee: 'uint256:managementFee', // rate per second
    CreateMetaMorphoEvent: 'event CreateMetaMorpho(address indexed metaMorpho, address indexed caller, address initialOwner, uint256 initialTimelock, address indexed asset, string name, string symbol, bytes32 salt)',
    CreateVaultV2: 'event CreateVaultV2 (address indexed owner, address indexed asset, bytes32 salt, address indexed newVaultV2)',
  },
  euler: {
    interestFee: 'uint256:interestFee',
    getProxyListLength: 'uint256:getProxyListLength',
    proxyList: 'function proxyList(uint256) view returns (address)',
    creator: 'address:creator',
  },
  upshift: {
    asset: 'address:asset',
    lpTokenAddress: 'address:lpTokenAddress',
    getTotalAssets: 'uint256:getTotalAssets',
    watermarkUpdatedOn: 'uint256:watermarkUpdatedOn',
    managementFeePercent: 'uint256:managementFeePercent',
    feesTimestamp: 'uint256:feesTimestamp',
    instantRedemptionFee: 'uint256:instantRedemptionFee',
    withdrawalFee: 'uint256:withdrawalFee',
    keepFeeInVault: 'bool:keepFeeInVault',
    getFeeCollectors: 'function getFeeCollectors() view returns (tuple(address collectorAddress, uint256 percentage)[])',
    getPerformanceFeeRecipients: 'function getPerformanceFeeRecipients() view returns (tuple(address collectorAddress, uint256 percentage)[])',
    ManagementFeeCharged: 'event ManagementFeeCharged(uint256 managementFeeAmount)',
    Withdraw: 'event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)',
    WithdrawalProcessed: 'event WithdrawalProcessed(uint256 assetsAmount, address indexed receiverAddr)',
    Transfer: 'event Transfer(address indexed from, address indexed to, uint256 value)',
    TransferTopic: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
    chargePerformanceFeesSelector: '0x5486679d',
  },
  aaveV4Hub: {
    getAssetCount: 'uint256:getAssetCount',
    getAssetUnderlyingAndDecimals: 'function getAssetUnderlyingAndDecimals(uint256) view returns (address, uint8)',
    getAssetConfig: 'function getAssetConfig(uint256) view returns (tuple(address feeReceiver, uint16 liquidityFee, address irStrategy, address reinvestmentController))',
    getAssetAccruedFees: 'function getAssetAccruedFees(uint256) view returns (uint256)',
    MintFeeShares: 'event MintFeeShares(uint256 indexed assetId, address indexed feeReceiver, uint256 shares, uint256 assets)',
  },
  spectra: {
    EpochEnd: 'event EpochEnd(uint256 indexed timestamp, uint256 lastSavedBalance, uint256 returnedAssets, uint256 fees, uint256 totalShares)',
  },
}

export const MorphoConfigs: any = {
  [CHAIN.ETHEREUM]: {
    vaultFactories: [
      {
        address: '0xa9c3d3a366466fa809d1ae982fb2c46e5fc41101',
        fromBlock: 18925584,
      },
      {
        address: '0x1897a8997241c1cd4bd0698647e4eb7213535c24',
        fromBlock: 21439510,
      },
    ],
    vaultV2Factories: [
      {
        address: '0xA1D94F746dEfa1928926b84fB2596c06926C0405',
        fromBlock: 23375073,
      },
    ],
  },
  [CHAIN.BASE]: {
    vaultFactories: [
      {
        address: '0xA9c3D3a366466Fa809d1Ae982Fb2c46E5fC41101',
        fromBlock: 13978134,
      },
      {
        address: '0xFf62A7c278C62eD665133147129245053Bbf5918',
        fromBlock: 23928808,
      },
    ],
    vaultV2Factories: [
      {
        address: '0x4501125508079A99ebBebCE205DeC9593C2b5857',
        fromBlock: 35615206,
      },
    ],
  },
  [CHAIN.POLYGON]: {
    vaultFactories: [
      {
        address: '0xa9c87daB340631C34BB738625C70499e29ddDC98',
        fromBlock: 66931118,
      },
    ],
  },
  [CHAIN.WC]: {
    vaultFactories: [
      {
        address: '0x4DBB3a642a2146d5413750Cca3647086D9ba5F12',
        fromBlock: 9025733,
      },
    ],
    vaultV2Factories: [
      {
        address: '0x6846EA318B6B987Ee6b28eBFd87c3409F1d13108',
        fromBlock: 20253005,
      },
    ],
  },
  [CHAIN.CORN]: {
    vaultFactories: [
      {
        address: '0xe430821595602eA5DD0cD350f86987437c7362fA',
        fromBlock: 253027,
      },
    ],
  },
  [CHAIN.UNICHAIN]: {
    vaultFactories: [
      {
        address: '0xe9EdE3929F43a7062a007C3e8652e4ACa610Bdc0',
        fromBlock: 9316789,
      },
    ],
    vaultV2Factories: [
      {
        address: '0xC9b34c108014B44e5a189A830e7e04c56704a0c9',
        fromBlock: 29092109,
      },
    ],
  },
  [CHAIN.PHAROS]: {
    vaultV2Factories: [
      {
        address: '0x8e01ed1e1a41029b3137fce9aa880c0a54827498',
        fromBlock: 4240410,
      }
    ]
  },
  [CHAIN.KATANA]: {
    vaultFactories: [
      {
        address: '0x1c8De6889acee12257899BFeAa2b7e534de32E16',
        fromBlock: 2741420,
      },
    ],
    vaultV2Factories: [
      {
        address: '0xFcb8b57E56787bB29e130Fca67f3c5a1232975D1',
        fromBlock: 13096629,
      },
    ],
  },
  [CHAIN.ARBITRUM]: {
    vaultFactories: [
      {
        address: '0x878988f5f561081deEa117717052164ea1Ef0c82',
        fromBlock: 296447195,
      },
    ],
    vaultV2Factories: [
      {
        address: '0x6b46fa3cc9EBF8aB230aBAc664E37F2966Bf7971',
        fromBlock: 387016724,
      },
    ],
  },
  [CHAIN.OPTIMISM]: {
    vaultFactories: [
      {
        address: '0x3Bb6A6A0Bc85b367EFE0A5bAc81c5E52C892839a',
        fromBlock: 130770189,
      },
    ],
  },
  [CHAIN.HEMI]: {
    vaultFactories: [
      {
        address: '0x8e52179BeB18E882040b01632440d8Ca0f01da82',
        fromBlock: 1188885,
      },
    ],
  },
  [CHAIN.HYPERLIQUID]: {
    vaultFactories: [
      {
        address: '0xec051b19d654C48c357dC974376DeB6272f24e53',
        fromBlock: 1988677,
      },
    ],
    vaultV2Factories: [
      {
        address: '0xD7217E5687FF1071356C780b5fe4803D9D967da7',
        fromBlock: 14188393,
      },
    ],
  },
  [CHAIN.MONAD]: {
    vaultFactories: [
      {
        address: '0x33f20973275B2F574488b18929cd7DCBf1AbF275',
        fromBlock: 32320327,
      },
    ],
    vaultV2Factories: [
      {
        address: '0x8B2F922162FBb60A6a072cC784A2E4168fB0bb0c',
        fromBlock: 32321811,
      },
    ],
  },
  [CHAIN.STABLE]: {
    vaultFactories: [
      {
        address: '0xb4ae5673c48621189E2bEfBA96F31912032DD1AE',
        fromBlock: 1504774,
      },
    ],
    vaultV2Factories: [
      {
        address: '0x7fc35488803D49D00a94b206A223f7661898BE3a',
        fromBlock: 1506182,
      },
    ],
  },
  [CHAIN.PLUME]: {
    vaultFactories: [
      {
        address: '0x2525D453D9BA13921D5aB5D8c12F9202b0e19456',
        fromBlock: 766079,
      },
    ],
  },
  [CHAIN.ROBINHOOD]: {
    vaultV2Factories: [
      {
        address: '0x0FBad98595b0186dA120E41f77C102beb49f803c',
        fromBlock: 286,
      },
    ],
  },
}

export const EulerConfigs: any = {
  [CHAIN.ETHEREUM]: {
    vaultFactories: [
      '0x29a56a1b8214d9cf7c5561811750d5cbdb45cc8e',
    ],
  },
  [CHAIN.BASE]: {
    vaultFactories: [
      '0x7f321498a801a191a93c840750ed637149ddf8d0',
    ],
  },
  [CHAIN.UNICHAIN]: {
    vaultFactories: [
      '0xbad8b5bdfb2bcbcd78cc9f1573d3aad6e865e752',
    ],
  },
  [CHAIN.SWELLCHAIN]: {
    vaultFactories: [
      '0x238bf86bb451ec3ca69bb855f91bda001ab118b9',
    ],
  },
  [CHAIN.SONIC]: {
    vaultFactories: [
      '0xf075cc8660b51d0b8a4474e3f47edac5fa034cfb',
    ],
    blacklistedVaults: DefaultVaultsBlacklisted[CHAIN.SONIC],
  },
  [CHAIN.BERACHAIN]: {
    vaultFactories: [
      '0x5c13fb43ae9bae8470f646ea647784534e9543af',
    ],
  },
  [CHAIN.AVAX]: {
    vaultFactories: [
      '0xaf4b4c18b17f6a2b32f6c398a3910bdcd7f26181',
    ],
  },
  [CHAIN.BOB]: {
    vaultFactories: [
      '0x046a9837A61d6b6263f54F4E27EE072bA4bdC7e4',
    ],
  },
  [CHAIN.BSC]: {
    vaultFactories: [
      '0x7f53e2755eb3c43824e162f7f6f087832b9c9df6',
    ],
  },
  [CHAIN.TAC]: {
    vaultFactories: [
      '0x2b21621b8Ef1406699a99071ce04ec14cCd50677',
    ],
  },
  [CHAIN.LINEA]: {
    vaultFactories: [
      '0x84711986fd3bf0bfe4a8e6d7f4e22e67f7f27f04',
    ],
  },
  [CHAIN.ARBITRUM]: {
    vaultFactories: [
      '0x78df1cf5bf06a7f27f2acc580b934238c1b80d50',
    ],
  },
  [CHAIN.PLASMA]: {
    vaultFactories: [
      '0x42388213C6F56D7E1477632b58Ae6Bba9adeEeA3',
    ],
  },
  [CHAIN.MONAD]: {
    vaultFactories: [
      '0xba4Dd672062dE8FeeDb665DD4410658864483f1E',
    ],
  },
}
