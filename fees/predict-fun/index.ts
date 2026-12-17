import ADDRESSES from '../../helpers/coreAssets.json'
import { SimpleAdapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const USDT_BSC = ADDRESSES.bsc.USDT;

const CONTRACTS = {
  EXCHANGES: [
    "0x8BC070BEdAB741406F4B1Eb65A72bee27894B689",
    "0x6beb5a40c032afc305961162d8204cda16decfa5",
    "0x365fb81bd4A24D6303cd2F19c349dE6894D8d58A",
    "0x8a289d458f5a134ba40015085a8f50ffb681b41d",
  ],
  FEE_MODULES_OLD: [
    "0xF1f8F5C641F20C48526269EF7DFF19172Efa9783",
    "0xFBC2259Abb3f01c019ecE1d0200eE673Bb7BA34f",
    "0xF2311C668aAA8dEc48D5da577d3018eb94b3132F",
    "0xd172f3fbabe763ee8e52d8b32421574236da6057",
  ],
  FEE_MODULES_NEW: [
    "0x0989942f8E5b778E804858A0cC791b4469A5fD63",
    "0xf291a67165d751a2e7b4da4f0a012449eef0a279",
    "0xdcffeb0c30263888a48485a664ec9563a54891a1",
  ]
};

// Yield-bearing markets (CTFExchange 0x6bEb5a40, NegRiskCtfExchange 0x8A289d45) hold their USDT collateral as Venus vUSDT
// in these two contracts; Predict keeps a 10% management fee on the yield and pays the rest to position holders
// (https://docs.predict.fun/the-basics/yields)
const VUSDT = "0xfD5840Cd36d94D7229439859C0112a4185BC0255";
const YIELD_BEARING_CONTRACTS = [
  "0x9400F8Ad57e9e0F352345935d6D3175975eb1d9F", // YieldBearingConditionalTokens
  "0xCfb9beF5F7B748aC72311F057f3a888BC73334D9", // YieldBearingWrappedCollateral
];
const YIELD_START = Date.UTC(2025, 10, 25) / 1e3; // first vUSDT deposit, block 69434680 (2025-11-25 13:29 UTC)

// Venus interest on the collateral: the contracts' vUSDT (average of window start and end) times the growth of vUSDT's exchange rate
const getCollateralYield = async (options: FetchOptions) => {
  const read = async (api: FetchOptions["fromApi"]) => {
    const balances = await api.multiCall({ target: VUSDT, abi: "erc20:balanceOf", calls: YIELD_BEARING_CONTRACTS });
    const rate = await api.call({ target: VUSDT, abi: "uint256:exchangeRateStored" });
    return { vTokens: balances.reduce((sum: bigint, b: any) => sum + BigInt(b), 0n), rate: BigInt(rate) };
  };
  const start = await read(options.fromApi);
  const end = await read(options.toApi);
  return (start.vTokens + end.vTokens) * (end.rate - start.rate) / 2n / BigInt(1e18);
};

const EVENTS = {
  FEE_REFUNDED_OLD: "event FeeRefunded(bytes32 indexed orderHash, address indexed to, uint256 id, uint256 refund, uint256 indexed feeCharged)",
  FEE_REFUNDED_NEW: "event FeeRefunded(bytes32 indexed orderHash, address indexed to, uint256 id, uint256 refund, uint256 feeCharged)",
  ORDER_FILLED: "event OrderFilled(bytes32 indexed orderHash, address indexed maker, address indexed taker, uint256 makerAssetId, uint256 takerAssetId, uint256 makerAmountFilled, uint256 takerAmountFilled, uint256 fee)",
  MAKER_REBATE_DISTRIBUTED: "event MakerRebateDistributed(address indexed maker, uint256 indexed takerFeeTokenId, uint256 rebateAmount)",
  REFERRAL_FEE_DISTRIBUTED: "event ReferralFeeDistributed(address indexed referrer,uint256 indexed takerFeeTokenId, uint256 amount)"
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const isUSDT = (id: any) => String(id) === "0";

  const orderFilledLogs = await options.getLogs({
    targets: CONTRACTS.EXCHANGES,
    eventAbi: EVENTS.ORDER_FILLED,
    flatten: true,
  })

  const feeRefundedLogsOld = await options.getLogs({
    targets: CONTRACTS.FEE_MODULES_OLD,
    eventAbi: EVENTS.FEE_REFUNDED_OLD,
    flatten: true,
  })

  const feeRefundedLogsNew = await options.getLogs({
    targets: CONTRACTS.FEE_MODULES_NEW,
    eventAbi: EVENTS.FEE_REFUNDED_NEW,
    flatten: true,
  })

  const makerRebateDistributedLogs = await options.getLogs({
    targets: CONTRACTS.FEE_MODULES_NEW,
    eventAbi: EVENTS.MAKER_REBATE_DISTRIBUTED,
    flatten: true,
  })

  const referralFeeDistributedLogs = await options.getLogs({
    targets: [...CONTRACTS.FEE_MODULES_OLD, ...CONTRACTS.FEE_MODULES_NEW],
    eventAbi: EVENTS.REFERRAL_FEE_DISTRIBUTED,
    flatten: true,
  })

  const tokensToLatestPriceMap = new Map<string, number>();
  const orderPriceMap = new Map<string, number>();

  for (const log of orderFilledLogs) {
    const token = isUSDT(log.takerAssetId) ? log.makerAssetId : log.takerAssetId;
    const tokenPriceInUsd = isUSDT(log.takerAssetId) ? (Number(log.takerAmountFilled) / Number(log.makerAmountFilled)) : (Number(log.makerAmountFilled) / Number(log.takerAmountFilled));

    tokensToLatestPriceMap.set(`${token}`, tokenPriceInUsd);
    orderPriceMap.set(`${log.orderHash}`, tokenPriceInUsd);

    const feeInUsd = isUSDT(log.takerAssetId) ? log.fee : Number(log.fee) * tokenPriceInUsd;
    dailyFees.add(USDT_BSC, feeInUsd, METRIC.TRADING_FEES);
  }

  // the fee module charges the fee signed in the order and refunds the unused part to the same order's maker in the
  // same transaction (makers pay no fee, so their fee comes back in full): a refund was never paid and is netted from
  // the fee of the fill it belongs to, priced at that order's fill price (the last one in the hour if it filled at several)
  for (const log of [...feeRefundedLogsOld, ...feeRefundedLogsNew]) {
    const orderPrice = orderPriceMap.get(`${log.orderHash}`);
    if (orderPrice === undefined) continue; // the fill's fee was not counted either
    if (isUSDT(log.id)) {
      dailyFees.subtractToken(USDT_BSC, log.refund, METRIC.TRADING_FEES);
    }
    else {
      dailyFees.subtractToken(USDT_BSC, Number(log.refund) * orderPrice, METRIC.TRADING_FEES);
    }
  }


  for (const log of makerRebateDistributedLogs) {
    if (isUSDT(log.takerFeeTokenId)) {
      dailySupplySideRevenue.add(USDT_BSC, log.rebateAmount, "Maker Rebate");
    }
    else {
      const tokenPrice = tokensToLatestPriceMap.get(`${log.takerFeeTokenId}`) ?? 0;
      dailySupplySideRevenue.add(USDT_BSC, Number(log.rebateAmount) * tokenPrice, "Maker Rebate");
    }
  }

  for (const log of referralFeeDistributedLogs) {
    if (isUSDT(log.takerFeeTokenId)) {
      dailySupplySideRevenue.add(USDT_BSC, log.amount, "Referral Fee");
    }
    else {
      const tokenPrice = tokensToLatestPriceMap.get(`${log.takerFeeTokenId}`) ?? 0;
      dailySupplySideRevenue.add(USDT_BSC, Number(log.amount) * tokenPrice, "Referral Fee");
    }
  }

  const revenue = dailyFees.clone()
  revenue.subtract(dailySupplySideRevenue);

  const dailyRevenue = revenue.clone(1, "Trading Fees to Protocol");

  if (options.endTimestamp > YIELD_START) {
    const collateralYield = await getCollateralYield(options);
    const managementFee = collateralYield / 10n; // Predict's 10% management fee
    dailyFees.add(USDT_BSC, collateralYield, "Yield On Market Collateral");
    dailySupplySideRevenue.add(USDT_BSC, collateralYield - managementFee, "Yield To Position Holders");
    dailyRevenue.add(USDT_BSC, managementFee, "Yield Management Fee");
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Trading fees paid on prediction market trades: the fee charged on each filled order minus the part the fee module refunds to the same order in the same transaction. Fees are collected in the taker token; non-USDT tokens are converted to USD using the trade price at the relevant hour. Also the Venus interest earned on the USDT collateral of yield-bearing markets.",
  Revenue: "Trading fees retained by the protocol after maker rebates and referral fees are distributed to the supply side, plus Predict's 10% management fee on the interest earned on yield-bearing market collateral.",
  ProtocolRevenue: "Trading fees retained by the protocol after maker rebates and referral fees are distributed to the supply side, plus Predict's 10% management fee on the interest earned on yield-bearing market collateral.",
  SupplySideRevenue: "Trading fees distributed as maker rebates and referral fees, and the 90% of the interest on yield-bearing market collateral paid to holders of open positions."
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Trading fees paid on prediction market trades, net of the fee refunded to the same order in the same transaction. Fees are collected in the taker token; non-USDT tokens are converted to USD using the trade price at the relevant hour.",
    "Yield On Market Collateral": "Venus interest earned on the USDT collateral of yield-bearing markets, held as vUSDT: the vUSDT held times the growth of its exchange rate.",
  },
  Revenue: {
    "Trading Fees to Protocol": "Trading fees retained by the protocol after maker rebates and referral fees are distributed to the supply side.",
    "Yield Management Fee": "Predict's 10% management fee on the Venus interest earned on yield-bearing market collateral.",
  },
  ProtocolRevenue: {
    "Trading Fees to Protocol": "Trading fees retained by the protocol after maker rebates and referral fees are distributed to the supply side.",
    "Yield Management Fee": "Predict's 10% management fee on the Venus interest earned on yield-bearing market collateral.",
  },
  SupplySideRevenue: {
    "Maker Rebate": "Maker rebates distributed to makers",
    "Referral Fee": "Referral fees distributed to referrers",
    "Yield To Position Holders": "90% of the Venus interest on yield-bearing market collateral, paid weekly in USDT to holders of open positions.",
  }
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.BSC],
  start: "2024-12-10",
  fetch,
  methodology,
  breakdownMethodology,
};

export default adapter;
