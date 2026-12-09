import ADDRESSES from '../../helpers/coreAssets.json'
import { Chain } from "../../adapters/types";
import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addTokensReceived } from "../../helpers/token";
import { METRIC } from "../../helpers/metrics";

// LayerZero Foundation ZRO buyback wallet funded by Stargate net revenue since the Aug 2025 acquisition
// https://layerzero.foundation/zro-buybacks | https://layerzero.network/blog/reintroducing-zro
const ZRO_BUYBACK_WALLET = "0x6ac55e733dff03a54251670df0667774e8f7d28f";
const ZRO_TOKEN = "0x6985884c4392d348587b19cb9eaaf157f13271cd";

type IAddress = {
  [s: string | Chain]: string[];
};

interface withdrawalLog {
  address: string;
  amountSD: bigint;
}

const abi = {
  token: "address:token",
  fee: "uint64:treasuryFee",
  decimals: "erc20:decimals",
  withdrawals: "event TreasuryFeeWithdrawn(address to, uint64 amountSD)"
};

const SHARED_DECIMALS = 6n;
const NATIVE_DECIMALS = 18n;

function toLocalDecimals(amountSD: bigint, localDecimals: bigint) {
  return localDecimals >= SHARED_DECIMALS
    ? amountSD * 10n ** (localDecimals - SHARED_DECIMALS)
    : amountSD / 10n ** (SHARED_DECIMALS - localDecimals);
}

const contracts: IAddress = {
  [CHAIN.ETHEREUM]: [
    "0x77b2043768d28E9C9aB44E1aBfC95944bcE57931",
    "0xc026395860Db2d07ee33e05fE50ed7bD583189C7",
    "0x933597a323Eb81cAe705C5bC29985172fd5A3973",
    "0xcDafB1b2dB43f366E48e6F614b8DCCBFeeFEEcD3",
    "0x268Ca24DAefF1FaC2ed883c598200CcbB79E931D",
    "0x783129e4d7bA0Af0c896C239E57c06DF379aAE8C",
  ],
  [CHAIN.BSC]: [
    "0x138EB30f73BC423c6455C53df6D89CB01d9eBc63",
    "0x962Bd449E630b0d928f308Ce63f1A21F02576057"
  ],
  [CHAIN.AVAX]: [
    "0x5634c4a5FEd09819E3c46D86A965Dd9447d86e47",
    "0x12dC9256Acc9895B076f6638D628382881e62CeE",
  ],
  [CHAIN.POLYGON]: [
    "0x9Aa02D4Fae7F58b8E8f34c66E756cC734DAc7fe4",
    "0xd47b03ee6d86Cf251ee7860FB2ACf9f91B9fD4d7",
  ],
  [CHAIN.ARBITRUM]: [
    "0xA45B5130f36CDcA45667738e2a258AB09f4A5f7F",
    "0xe8CDF27AcD73a434D661C84887215F7598e7d0d3",
    "0xcE8CcA271Ebc0533920C83d39F417ED6A0abB7D0",
  ],
  [CHAIN.OPTIMISM]: [
    "0xe8CDF27AcD73a434D661C84887215F7598e7d0d3",
    "0xcE8CcA271Ebc0533920C83d39F417ED6A0abB7D0",
    "0x19cFCE47eD54a88614648DC3f19A5980097007dD",
  ],
  [CHAIN.METIS]: [
    "0xD9050e7043102a0391F81462a3916326F86331F0",
    "0x36ed193dc7160D3858EC250e69D12B03Ca087D08",
    "0x4dCBFC0249e8d5032F89D6461218a9D2eFff5125",
  ],
  [CHAIN.LINEA]: [
    "0x81F6138153d473E8c5EcebD3DC8Cd4903506B075"
  ],
  [CHAIN.MANTLE]: [
    "0x4c1d3Fc3fC3c177c3b633427c2F769276c547463",
    "0xAc290Ad4e0c891FDc295ca4F0a6214cf6dC6acDC",
    "0xB715B85682B731dB9D5063187C450095c91C57FC",
    "0xF7628d84a2BbD9bb9c8E686AC95BB5d55169F3F1",
  ],
  [CHAIN.BASE]: [
    "0xdc181Bd607330aeeBEF6ea62e03e5e1Fb4B6F7C7",
    "0x27a16dc786820B16E5c9028b75B99F6f604b5d26",
  ],
  [CHAIN.KAVA]: [
    "0x41A5b0470D96656Fb3e8f68A218b39AdBca3420b"
  ],
  [CHAIN.SCROLL]: [
    "0xC2b638Cb5042c1B3c5d5C969361fB50569840583",
    "0x3Fc69CC4A842838bCDC9499178740226062b14E4",
  ],
  [CHAIN.AURORA]: [
    "0x81F6138153d473E8c5EcebD3DC8Cd4903506B075"
  ],
  [CHAIN.UNICHAIN]: [
    "0xe9aBA835f813ca05E50A6C0ce65D0D74390F7dE7"
  ],
  [CHAIN.ABSTRACT]: [
    "0x221F0E1280Ec657503ca55c708105F1e1529527D"
  ],
  [CHAIN.XDAI]: [
    "0xB1EeAD6959cb5bB9B20417d6689922523B2B86C3",
    "0xe9aBA835f813ca05E50A6C0ce65D0D74390F7dE7",
  ],
  [CHAIN.SEI]:[
    "0x45d417612e177672958dC0537C45a8f8d754Ac2E",
    "0x0dB9afb4C33be43a0a0e396Fd1383B4ea97aB10a"
  ], 
  [CHAIN.LIGHTLINK_PHOENIX]: [
    "0x8731d54E9D02c286767d56ac03e8037C07e01e98"
  ],
  [CHAIN.HEMI]: [
    ADDRESSES.fuse.WETH_3
  ],
  [CHAIN.SONIC]: [
    "0xa272FFe20cFFe769CDFc4b63088DCD2C82A2D8f9"
  ],
  [CHAIN.SONEIUM]:[
    "0x45f1A95A4D3f3836523F5c83673c797f4d4d263B",
    ADDRESSES.fuse.WETH_3
  ],
  [CHAIN.MANTA]:[
    "0x9895D81bB462A195b4922ED7De0e3ACD007c32CB"
  ],
  [CHAIN.SWELLCHAIN]:[
    "0xCc0587aeBDa397146cc828b445dB130a94486e74"
  ],
  [CHAIN.CORE]: [
    ADDRESSES.fuse.WETH_3,
    "0x45f1A95A4D3f3836523F5c83673c797f4d4d263B",
  ],
  [CHAIN.DOMA]: [
    "0x5d46805bBFACa875a96eBbD22aAa3dE4a81180F5"
  ]
};  

async function getPoolFees(
  options: FetchOptions,
  contracts: string[]
): Promise<FetchResultV2> {
  const { api, fromApi, toApi, createBalances, getLogs, startTimestamp, endTimestamp } = options;
  const dailyFees = createBalances();
  const dailyHoldersRevenue = createBalances();

  // skip sei on 2026-01-26 because there's a withdrawal and getLogs is disabled for sei
  if (api.chain === CHAIN.SEI && startTimestamp >= 1769299199 && endTimestamp <= 1769385600) {
    return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees, dailyHoldersRevenue }
  }

  const [assets, prevFees, currFees, withdrawals] = await Promise.all([
    api.multiCall({ calls: contracts, abi: abi.token, permitFailure: true }),
    fromApi.multiCall({ calls: contracts, abi: abi.fee, permitFailure: true }),
    toApi.multiCall({ calls: contracts, abi: abi.fee, permitFailure: true }),
    api.chain === CHAIN.SEI
       ? contracts.map(() => [])
       : getLogs({ targets: contracts, eventAbi: abi.withdrawals, flatten: false })
  ]);
  const erc20Assets = assets.filter((asset: string) => asset && asset !== ADDRESSES.null);
  const erc20Decimals = await api.multiCall({ calls: erc20Assets, abi: abi.decimals });
  const decimalsByAsset: Record<string, bigint> = {};
  erc20Assets.forEach((asset: string, i: number) => decimalsByAsset[asset] = BigInt(erc20Decimals[i]));
  assets.forEach((asset, index) => {
    const prevFee = prevFees[index];
    const currFee = currFees[index];
    if (prevFee == null || currFee == null) return;
    const withdrawn = (withdrawals[index] || []).reduce((acc: bigint, log: withdrawalLog) => acc + log.amountSD, 0n);
    const amountSD = BigInt(currFee) - BigInt(prevFee) + withdrawn;
    const decimals = asset === ADDRESSES.null ? NATIVE_DECIMALS : decimalsByAsset[asset];
    dailyFees.add(asset, toLocalDecimals(amountSD, decimals), 'Bridge Fees');
  });

  if (api.chain === CHAIN.ETHEREUM) {
    const buyback = await addTokensReceived({
      options,
      target: ZRO_BUYBACK_WALLET,
      tokens: [ZRO_TOKEN],
    });
    dailyHoldersRevenue.addBalances(buyback, METRIC.TOKEN_BUY_BACK);
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
    dailyHoldersRevenue,
  };
}

function adapterByChain(contracts: string[], timestamp: number) {
  return {
    fetch: (options: FetchOptions) => getPoolFees(options, contracts),
    start: timestamp,
  };
}

const timestamp = 1716892946;
const adapter: Adapter = {
  adapter: Object.keys(contracts).reduce((acc: Record<string, any>, chain: Chain) => {
    acc[chain] = {
      ...adapterByChain(contracts[chain], timestamp),
    };
    return acc;
  }, {}),
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // due to bridge gas fees
  methodology: {
    Fees: "All bridge fees paid by users while using Stargate V2 pools.",
    Revenue: "Total Stargate V2 bridge fees, owned by LayerZero Foundation since the August 2025 Stargate acquisition.",
    ProtocolRevenue: "Bridge fees collected by Stargate/LayerZero treasury before monthly ZRO buybacks.",
    HoldersRevenue: "Monthly ZRO buybacks funded by Stargate net revenue into LayerZero Foundation buyback wallet 0x6ac55e73... on Ethereum (50% of net revenue for the first six months post-acquisition, 100% thereafter).",
  },
  breakdownMethodology: {
    Fees: {
      'Bridge Fees': "Treasury fees collected by Stargate V2 bridge pools across supported chains.",
    },
    Revenue: {
      'Bridge Fees': "Bridge fees collected by Stargate V2 pools.",
    },
    ProtocolRevenue: {
      'Bridge Fees': "Bridge fees collected by Stargate/LayerZero treasury before monthly ZRO buybacks.",
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: "Monthly ZRO buybacks funded by Stargate net revenue (https://layerzero.foundation/zro-buybacks).",
    },
  },
};

export default adapter;
