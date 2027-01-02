import ADDRESSES from '../helpers/coreAssets.json'
import { Adapter, FetchOptions, FetchResultFees } from "../adapters/types"
import { CHAIN } from "../helpers/chains";
import { LIQUIDATION_FEES_TO_LIQUIDATORS } from "../helpers/compoundV2";
import { METRIC } from "../helpers/metrics";
import { getTronGridEvents, TRONGRID_DELAY_MS, TronGridEvent } from "../helpers/tron";
import { sleep } from "../utils/utils";
import * as sdk from "@defillama/sdk";
import { BigNumberish } from "ethers";

const { tronToEvmAddress, evmToTronAddress } = sdk.util;

// A liquidator takes collateral worth 8% more than the debt it repays. The comptroller's liquidationIncentiveMantissa is 1.08, set only once, on 2020-12-05:
// https://tronscan.org/#/transaction/c0a65deee5db1b0318a512ceba2efe9a5e7dc65ad108c0a382b8823a21d20d1e
const LIQUIDATION_PENALTY = 0.08;

interface IContext {
  markets: string[];
  underlyings: string[];
  reserveFactors: string[];
}
interface IAccrueInterestLog {
  market: string;
  cashPrior: BigNumberish;
  interestAccumulated: BigNumberish;
  borrowIndexNew: BigNumberish;
  totalBorrowsNew: BigNumberish;
  timestamp: number;
}

// Reserve factor changes since the adapter's start date, from each jToken's `NewReserveFactor` events, e.g.
// https://tronscan.org/#/transaction/ca6ff3841fc4ed3c20a737bb4f1c3b4134c0d934f7becadee1b6347298014a12
// The list in getContext holds each market's factor before its first change here.
const reserveFactorChanges: Record<string, { timestamp: number, factor: string }[]> = {
  '0xea09611b57e89d67fbb33a516eb90508ca95a3e5': [{ timestamp: 1719651690, factor: '100000000000000000' }], // jUSDT, 2024-06-29
  '0x6ef7c4870977c6a2543b0e8cf4f659af883c96dc': [{ timestamp: 1751168907, factor: '1000000000000000000' }], // jUSDJ, 2025-06-29
  '0xcba95c5726a36046503570496e2c5a457ed7c008': [{ timestamp: 1711638504, factor: '1000000000000000000' }], // jWBTT, 2024-03-28
  '0xa60befaf69b18090b762a83177f09831773967ea': [{ timestamp: 1731900567, factor: '200000000000000000' }], // jETH, 2024-11-18
  '0x88bb336c70a33fe2506240a19826c2ad487ae6d8': [ // jUSDC
    { timestamp: 1711638564, factor: '100000000000000000' }, // 2024-03-28
    { timestamp: 1729827780, factor: '1000000000000000000' }, // 2024-10-25
  ],
  '0xe7f8a90ede3d84c7c0166bd84a4635e4675accfc': [{ timestamp: 1752460533, factor: '1000000000000000000' }], // old jUSDD, 2025-07-14
  '0xddcbbcb2f17db034fc970fbd87ffa7da51bebbfc': [{ timestamp: 1787309226, factor: '1000000000000000000' }], // jETHB, 2026-08-21
  '0x22163f4926c1b7e1d22dbbc76fbef7f54d364d87': [{ timestamp: 1719651690, factor: '100000000000000000' }], // jwstUSDT, 2024-06-29
};

// A factor change accrues interest at the old factor in its own transaction, so it applies to later blocks only.
const getReserveFactor = (market: string, initialFactor: string, timestamp: number): number => {
  const changes = (reserveFactorChanges[market.toLowerCase()] ?? []).filter((change) => timestamp > change.timestamp);
  return Number(changes.length ? changes[changes.length - 1].factor : initialFactor) / 1e18;
}

const fetch = async ({ createBalances, fromTimestamp, toTimestamp, }: FetchOptions): Promise<FetchResultFees> => {
  const dailyProtocolFees = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailyLiquidationFees = createBalances();
  await getDailyProtocolFees(getContext(), { fromTimestamp, toTimestamp }, { dailyProtocolFees, dailyProtocolRevenue, dailyLiquidationFees });
  const dailySupplySideRevenue = createBalances();
  const tempBalance = dailyProtocolFees.clone();
  tempBalance.subtract(dailyProtocolRevenue);
  dailySupplySideRevenue.addBalances(tempBalance, 'Borrow Interest');

  // added after the split above, as the liquidators keep the whole penalty and not the lenders
  dailyProtocolFees.addBalances(dailyLiquidationFees, METRIC.LIQUIDATION_FEES);
  dailySupplySideRevenue.addBalances(dailyLiquidationFees, LIQUIDATION_FEES_TO_LIQUIDATORS);

  // Energy Rental market income is paid to sTRX and counted in fees/justlend-strx.ts
  return {
    dailyFees: dailyProtocolFees,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue: 0,
    dailySupplySideRevenue: dailySupplySideRevenue
  }
}

const getContext = (): IContext => {
  const underlyings: string[] = [
    ADDRESSES.tron.WTRX,
    ADDRESSES.tron.USDT,
    ADDRESSES.tron.USDJ,
    ADDRESSES.tron.SUN_1,
    'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7',
    ADDRESSES.tron.BTC,
    ADDRESSES.tron.JST,
    ADDRESSES.tron.WBTT,
    ADDRESSES.tron.ETH,
    ADDRESSES.tron.TUSD,
    'TFczxzPhnThNSqr5by8tvxsdCFRRz6cPNq',
    ADDRESSES.tron.SUN,
    ADDRESSES.tron.USDC,
    ADDRESSES.tron.BTT,
    ADDRESSES.tron.USDD,
    ADDRESSES.tron.BUSD,
    'TU3kjFuhtEo42tsCBtfYUAZxoqQ4yuSLQ5',
    'TRFe3hT5oYhjSZ6f3ji5FJ7YCfrkWnHRvh',
    'TGkxzkDKyMeq2T7edKnyjZoFypyzjkkssq',
    'TXDk8mbtRbXeYuMNS83CfKPaYYT8XWv9Hz', // new USDD
    'TPFqcBAaaUMCSVRCqPaQ9QnzKhmuoLR6Rc', // USD1
    'TYhWwKpw43ENFWBTGpzLHn3882f2au7SMi', // WBTC
    'TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6', // HTX
    'TFNirp6PbqYE1ZTtWuCMUKJWLNZkoCoeFJ' // U
  ];

  const allMarketAddressess: string[] = [
    '0x2C7c9963111905d29eB8Da37d28b0F53A7bB5c28',
    '0xea09611b57e89d67FBB33A516eB90508Ca95a3e5',
    '0x6eF7C4870977C6a2543b0E8cF4F659AF883C96Dc',
    '0x4434BECA3Ac7D96E2b4eeF1974CF9bDdCb7A328B',
    '0xAC456571aC5A383b77C65D9Fdcd66D8aC2ed62bB',
    '0x7513102BC947f138B88F4BcC6acF73AcB8D4D087',
    '0xE03473f8720297d9bf887f2D7E4eC2EFc70c3460',
    '0xCbA95c5726a36046503570496E2C5a457Ed7c008',
    '0xa60befaf69b18090b762A83177F09831773967ea',
    '0xB5B1A24c3067f985ac2da2F6BcE0FA685Bf8eC06',
    '0x40262ab2a177fb3fc6d2709A816dB3b1A10BC78E',
    '0x94A7a1e585A77E2eDFd834005BE9F545Fe1f3C97',
    '0x88bb336C70A33FE2506240a19826C2aD487AE6d8',
    '0xcC1d948F9397dB4c047de179eB74Ca013529022A',
    '0xE7F8A90ede3d84c7c0166BD84A4635E4675aCcfC',
    '0x71169CC742905196D4ae1b6330e5366B5459A3dC',
    '0x5C78c77bbAD44c3EBD2088E6B7b5D5f01Bb0a8F5',
    '0xDDCBbCb2F17Db034fC970fBD87ffa7Da51bebbfC',
    '0x22163f4926c1B7e1d22dBbC76FBEF7F54d364d87',
    '0x65c9fede72ba73cd1b0dca2a974c070153dc6fcb',
    '0x0dd3f1b2e5781688d5cf8c350050c5c236535642',
    '0xdb856d6b452971e16b9fc85169b14b781aa5d442',
    '0x22f39357b77c4a2459e362ae4c6a822028dbeacc',
    '0x83cdb09fe143998ab7fe4ad59075443a3fdac1f9'
  ];

  // The last five (new jUSDD, jUSD1, jWBTC, jHTX, jU) are `reserveFactorMantissa()` on each jToken, read on 2026-11-24. They match the
  // `reserveFactorMantissa` in each market's first `JTokenStatus` event, and none has emitted `NewReserveFactor`:
  // new jUSDD https://tronscan.org/#/transaction/94bccc83e179139bcc01f224d99abbfaa087c14e21f9e2764c3982fc5c41f1cc
  // jUSD1 https://tronscan.org/#/transaction/0daac63db1386cbdff258b825713092fb8e6f4c580041cf8208a13d5d42f63e3
  // jWBTC https://tronscan.org/#/transaction/95331fbc1530836e78241f718a88c2d0e877a6ef6d5a9d9fa11baa0bcbe5f797
  // jHTX https://tronscan.org/#/transaction/77d5c962f50222510c164b458f67c6e75ce665bbfe33ced3b72d4eab0f1e04ee
  // jU https://tronscan.org/#/transaction/0240530ead801fea1377f44a178b3b30b2de6b0e72388cfede5236e988faef68
  const reserveFactors: string[] = [
    '100000000000000000', '50000000000000000',
    '50000000000000000', '1000000000000000000',
    '200000000000000000', '100000000000000000',
    '200000000000000000', '200000000000000000',
    '1000000000000000000', '50000000000000000',
    '200000000000000000', '300000000000000000',
    '50000000000000000', '200000000000000000',
    '50000000000000000', '1000000000000000000',
    '100000000000000000', '100000000000000000',
    '50000000000000000', '50000000000000000',
    '100000000000000000', '50000000000000000',
    '300000000000000000', '100000000000000000'
  ]

  return {
    markets: allMarketAddressess,
    underlyings,
    reserveFactors,
  };
};

const getDailyProtocolFees = async ({
  markets,
  underlyings,
  reserveFactors,
}: IContext, { fromTimestamp, toTimestamp }: { fromTimestamp: number, toTimestamp: number }, { dailyProtocolFees, dailyProtocolRevenue, dailyLiquidationFees }: { dailyProtocolFees: sdk.Balances, dailyProtocolRevenue: sdk.Balances, dailyLiquidationFees: sdk.Balances }) => {

  let logs: TronGridEvent[] = [];
  for (let i = 0; i < markets.length; i++) {
    const address = evmToTronAddress(markets[i]);
    await sleep(TRONGRID_DELAY_MS)
    const _logs = await getTronGridEvents(address, 'AccrueInterest', fromTimestamp, toTimestamp);
    logs = logs.concat(_logs);

    // a liquidation first accrues interest on the market of the repaid debt, so a market without accruals had none
    if (!_logs.length) continue;
    await sleep(TRONGRID_DELAY_MS)
    const liquidations = await getTronGridEvents(address, 'LiquidateBorrow', fromTimestamp, toTimestamp);
    // BigInt throws on a missing amount
    for (const { result } of liquidations) dailyLiquidationFees.add(underlyings[i].toLowerCase(), Number(BigInt(result.repayAmount)) * LIQUIDATION_PENALTY);
  }

  const raw_data: IAccrueInterestLog[] = logs.map((e) => {
    const x = e;
    const address = tronToEvmAddress(x.contract_address);
    return {
      market: address,
      cashPrior: x.result.cashPrior,
      interestAccumulated: x.result.interestAccumulated,
      borrowIndexNew: x.result.borrowIndex,
      totalBorrowsNew: x.result.totalBorrows,
      timestamp: x.block_timestamp / 1000,
    }
  });

  raw_data.forEach((log: IAccrueInterestLog) => {
    const marketIndex = markets.findIndex((e: string) => e.toLowerCase() === log.market.toLowerCase());
    const underlying = underlyings[marketIndex].toLowerCase();
    dailyProtocolFees.add(underlying, Number(log.interestAccumulated), 'Borrow Interest');
    dailyProtocolRevenue.add(underlying, Number(log.interestAccumulated) * getReserveFactor(markets[marketIndex], reserveFactors[marketIndex], log.timestamp), 'Protocol Reserve Share');
  });
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.TRON],
  start: '2023-11-19',
  // runAtCurrTime: true,
  methodology: {
    Fees: "Total interest paid by borrowers across all lending markets, plus the 8% liquidation penalty paid by liquidated borrowers",
    Revenue: "Protocol's share of interest based on each market's reserve factor",
    ProtocolRevenue: "Protocol's share of interest based on each market's reserve factor",
    HoldersRevenue: "No revenue distributed to JST holders",
    SupplySideRevenue: "Interest paid to lenders in liquidity pools, plus the liquidation penalty, which liquidators keep in full",
  },
  breakdownMethodology: {
    Fees: {
      'Borrow Interest': 'Interest accrued from borrowers across all lending markets, calculated from AccrueInterest events',
      [METRIC.LIQUIDATION_FEES]: 'Liquidation penalty paid by borrowers: collateral worth 8% more than the debt repaid for them, calculated from LiquidateBorrow events',
    },
    Revenue: {
      'Protocol Reserve Share': 'Portion of borrow interest kept by the protocol based on each market\'s reserve factor',
    },
    ProtocolRevenue: {
      'Protocol Reserve Share': 'Portion of borrow interest kept by the protocol based on each market\'s reserve factor',
    },
    SupplySideRevenue: {
      'Borrow Interest': 'Borrow interest distributed to lenders (total interest minus protocol reserve share)',
      [LIQUIDATION_FEES_TO_LIQUIDATORS]: 'The whole liquidation penalty, JustLend V1 takes no share of it',
    },
  }
};

export default adapter;
