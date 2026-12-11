import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from '../../helpers/coreAssets.json'
import { addTokensReceived } from "../../helpers/token"
import { FLASHLOAN_WALLETS } from "./flashloan-wallets"

const contracts = {
  FPMM_FACTORY_V1: "0x8e50578aca3c5e2ef5ed2aa4bd66429b5e44c16e",
  FPMM_FACTORY: "0xc397d5d70cb3b56b26dd5c2824d49a96c4dabf50",

  // legacy
  CTF_EXCHANGE: "0xa4409d988ca2218d956beefd3874100f444f0dc3",
  NEG_RISK_CTF_EXCHANGE: "0x5a38afc17f7e97ad8d6c547ddb837e40b4aedfc6",
  FEE_MODULE: "0x6d8a7d1898306ca129a74c296d14e55e20aae87d",
  NEG_RISK_FEE_MODULE: "0x73fc1b1395ba964fea8705bff7ef8ea5c23cc661",

  CTF_EXCHANGE_V2: "0xf1de958f8641448a5ba78c01f434085385af096d",
  NEG_RISK_CTF_EXCHANGE_V2: "0x46e607d3f4a8494b0ab9b304d1463e2f4848891d",
  FEE_MODULE_V2: "0xEECD2Cf0FF29D712648fC328be4EE02FC7931c7A",
  NEG_RISK_FEE_MODULE_V2: "0x18B3E1192c01286050A0994Bc26f7226Ae4A483d",

  // new main exchanges
  CTF_EXCHANGE_V3: "0x05c748e2f4dcde0ec9fa8ddc40de6b867f923fa5",
  NEG_RISK_CTF_EXCHANGE_V3: "0xe3e00ba3a9888d1de4834269f62ac008b4bb5c47",
  FEE_MODULE_V3: "0x5130c2c398F930c4f43B15635410047cBEa9D6EB",
  NEG_RISK_FEE_MODULE_V3: "0xfeb646D32a2A558359419a1C9c5dfb47fD92dADb",

  FEE_MODULE_V4: "0xF94ef760884b0605E433853Aed17DA574160226E",
  NEG_RISK_FEE_MODULE_V4: "0x6978254F397B18Cf946eED8cBaF3eeE712a712b9",

  // NegRiskCollateralFeeModule wrappers of CTF_EXCHANGE_V3 / NEG_RISK_CTF_EXCHANGE_V3, charge takers in USDC
  COLLATERAL_FEE_MODULE: "0x7b6ffe5ba8b5ec7afb0aabae629d12da5bc62565",
  NEG_RISK_COLLATERAL_FEE_MODULE: "0x01b7df643247b377d5c39fcc40b9c28b4a827524",

  WRAPPED_COLLATERAL_1: "0x5d6C6a4fEA600E0b1A3Ab3eF711060310E27886A",
  WRAPPED_COLLATERAL_2: "0x8f4fA186E00E376a9054968a03172cfa1c2EedfE",
  WRAPPED_COLLATERAL_3: "0x81140765fcf9D3a66CD9AA11cb972F9e07bc5deA",

  CONDITIONAL_TOKENS: "0xC9c98965297Bc527861c898329Ee280632B76e18",
  FEE_RECIPIENT: "0x88eaf31f9fE392002e0E818527f8259af92287b1",

  // batch distributor that pays maker rebates, LP rewards and creator fees to traders
  REWARDS_DISTRIBUTOR: "0xE895CaE6B705d584b03cd82Fdd57cf7F8c52FaDB",
};

const abi = {
  FPMM_CREATION: 'event FixedProductMarketMakerCreation (address indexed creator, address fixedProductMarketMaker, address indexed conditionalTokens, address indexed collateralToken, bytes32[] conditionIds, uint256 fee)',
  FPMM_BUY: 'event FPMMBuy (address indexed buyer, uint256 investmentAmount, uint256 feeAmount, uint256 indexed outcomeIndex, uint256 outcomeTokensBought)',
  FPMM_SELL: 'event FPMMSell(address indexed seller, uint256 returnAmount, uint256 feeAmount, uint256 indexed outcomeIndex, uint256 outcomeTokensSold)',
  ORDERS_MATCHED: 'event OrdersMatched (bytes32 indexed takerOrderHash, address indexed takerOrderMaker, uint256 makerAssetId, uint256 takerAssetId, uint256 makerAmountFilled, uint256 takerAmountFilled)',
  TAKER_ORDER_MATCHED: 'event TakerOrderMatched(bytes32 indexed takerOrderHash, address indexed taker, uint256 indexed tokenId, uint8 side, uint256 takerFillAmount, uint256 notional, uint256 shares, uint256 takerFeeAmount, uint256 maxFeeRateBps, address feeRecipient, address operator)',
};

// FPMM trades under $0.001/share are flash-loan dust sweeps of resolved markets
const MAX_FPMM_SHARES_PER_COLLATERAL = 1000;
const isDustFpmmTrade = (collateralAmount: bigint, shares: bigint) => Number(shares) > Number(collateralAmount) * MAX_FPMM_SHARES_PER_COLLATERAL;

const FEE_LABELS = {
  ORDERBOOK: 'Orderbook Fees',
  AMM: 'AMM Fees',
  TRADER_REWARDS: 'Trader Rewards',
};

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const ammFees = options.createBalances();
  const orderbookFees = options.createBalances();
  const dailyNotionalVolume = options.createBalances();
  const fpmmMarkets: any[] = [];

  const exchangeTargets = [
    contracts.CTF_EXCHANGE,
    contracts.NEG_RISK_CTF_EXCHANGE,
    contracts.CTF_EXCHANGE_V2,
    contracts.NEG_RISK_CTF_EXCHANGE_V2,
    contracts.CTF_EXCHANGE_V3,
    contracts.NEG_RISK_CTF_EXCHANGE_V3,
  ];

  const marketCreationLogs = await options.getLogs({
    eventAbi: abi.FPMM_CREATION,
    targets: [contracts.FPMM_FACTORY, contracts.FPMM_FACTORY_V1],
    fromBlock: 13549462,
    cacheInCloud: true,
    skipIndexer: true,
  });

  marketCreationLogs.forEach(market => {
    fpmmMarkets.push({ fixedProductMarketMaker: market.fixedProductMarketMaker, collateralToken: market.collateralToken })
  });

  const fpmmMarketMap: any = {}
  fpmmMarkets.forEach(market => {
    fpmmMarketMap[market.fixedProductMarketMaker.toLowerCase()] = market.collateralToken
  })

  const buyLogs = await options.getLogs({ eventAbi: abi.FPMM_BUY, noTarget: true, entireLog: true, parseLog: true })
  const sellLogs = await options.getLogs({ eventAbi: abi.FPMM_SELL, noTarget: true, entireLog: true, parseLog: true })

  buyLogs.forEach(log => {
    const collateralToken = fpmmMarketMap[log.address.toLowerCase()]
    if (!collateralToken || FLASHLOAN_WALLETS.has(log.args.buyer.toLowerCase())) return;
    if (isDustFpmmTrade(log.args.investmentAmount, log.args.outcomeTokensBought)) return;
    dailyVolume.addToken(collateralToken, log.args.investmentAmount);
    dailyNotionalVolume.addToken(collateralToken, log.args.outcomeTokensBought);
    ammFees.addToken(collateralToken, log.args.feeAmount);
  })
  sellLogs.forEach(log => {
    const collateralToken = fpmmMarketMap[log.address.toLowerCase()]
    if (!collateralToken || FLASHLOAN_WALLETS.has(log.args.seller.toLowerCase())) return;
    if (isDustFpmmTrade(log.args.returnAmount, log.args.outcomeTokensSold)) return;
    dailyVolume.addToken(collateralToken, log.args.returnAmount);
    dailyNotionalVolume.addToken(collateralToken, log.args.outcomeTokensSold);
    ammFees.addToken(collateralToken, log.args.feeAmount);
  })

  const orderMatchedLogs = await options.getLogs({
    eventAbi: abi.ORDERS_MATCHED,
    targets: exchangeTargets
  });

  orderMatchedLogs.forEach(order => {
    const { makerAssetId, makerAmountFilled, takerAmountFilled } = order;
    const makerIdStr = makerAssetId?.toString?.() ?? String(makerAssetId);
    const tradeVolume = makerIdStr === '0' ? makerAmountFilled : takerAmountFilled;
    const notionalTradeVolume = makerIdStr === '0' ? takerAmountFilled : makerAmountFilled;
    dailyVolume.addToken(ADDRESSES.base.USDC, tradeVolume);
    dailyNotionalVolume.addToken(ADDRESSES.base.USDC, notionalTradeVolume);
  });

  await addTokensReceived({
    options,
    balances: orderbookFees,
    fromAdddesses: [contracts.CONDITIONAL_TOKENS, contracts.FEE_MODULE, contracts.FEE_MODULE_V2, contracts.FEE_MODULE_V3, contracts.FEE_MODULE_V4, contracts.WRAPPED_COLLATERAL_1, contracts.WRAPPED_COLLATERAL_2, contracts.WRAPPED_COLLATERAL_3, contracts.NEG_RISK_FEE_MODULE, contracts.NEG_RISK_FEE_MODULE_V2, contracts.NEG_RISK_FEE_MODULE_V3, contracts.NEG_RISK_FEE_MODULE_V4],
    target: contracts.FEE_RECIPIENT,
    token: ADDRESSES.base.USDC
  });

  const takerFeeLogs = await options.getLogs({
    eventAbi: abi.TAKER_ORDER_MATCHED,
    targets: [contracts.COLLATERAL_FEE_MODULE, contracts.NEG_RISK_COLLATERAL_FEE_MODULE],
  });
  takerFeeLogs.forEach(log => orderbookFees.add(ADDRESSES.base.USDC, log.takerFeeAmount));

  dailyFees.addBalances(orderbookFees, FEE_LABELS.ORDERBOOK);
  dailyFees.addBalances(ammFees, FEE_LABELS.AMM);

  // Taker fees swept to the treasury are forwarded in full to traders as maker
  // rebates, LP rewards and creator fees. Count that as supply side, not revenue.
  const traderRewards = await addTokensReceived({
    options,
    fromAdddesses: [contracts.REWARDS_DISTRIBUTOR],
    token: ADDRESSES.base.USDC,
  });

  const orderbookRevenue = orderbookFees.clone();
  orderbookRevenue.subtract(traderRewards);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addBalances(traderRewards, FEE_LABELS.TRADER_REWARDS);

  const dailyRevenue = options.createBalances();
  dailyRevenue.addBalances(orderbookRevenue, FEE_LABELS.ORDERBOOK);
  dailyRevenue.addBalances(ammFees, FEE_LABELS.AMM);

  return {
    dailyVolume,
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailyHoldersRevenue: 0,
    dailyNotionalVolume,
  };
}

const methodology = {
  Volume: "USDC value of every trade, counting the orderbook and the AMM markets once each",
  NotionalVolume: "Number of outcome shares changing hands, counted at one share per trade",
  Fees: "Trading fees paid by takers. Only takers pay: the orderbook charges 0.40%-3.00% on buys and 0.42%-1.50% on sells depending on the price, and maker fees are refunded in full. AMM markets charge a flat 0.40%.",
  SupplySideRevenue: "Maker rebates, liquidity provider rewards and market creator fees, paid out to traders in USDC every day",
  Revenue: "Trading fees left over after the daily payouts to makers, liquidity providers and market creators",
  ProtocolRevenue: "Trading fees left over after the daily payouts to makers, liquidity providers and market creators",
  HoldersRevenue: "Zero. No portion of trading fees reaches LMTS holders on-chain today.",
};

const breakdownMethodology = {
  Fees: {
    [FEE_LABELS.ORDERBOOK]: "Orderbook taker fees: USDC charged per trade by the collateral fee modules, plus fees swept from the older fee modules post fee refunds",
    [FEE_LABELS.AMM]: "FPMM (AMM) trading fees from FPMMBuy and FPMMSell events",
  },
  Revenue: {
    [FEE_LABELS.ORDERBOOK]: "Orderbook trading fees left over after the daily payouts to makers, liquidity providers and market creators",
    [FEE_LABELS.AMM]: "AMM trading fees, which the protocol keeps in full because it is the only liquidity provider in those markets",
  },
  ProtocolRevenue: {
    [FEE_LABELS.ORDERBOOK]: "Orderbook trading fees left over after the daily payouts to makers, liquidity providers and market creators",
    [FEE_LABELS.AMM]: "AMM trading fees, which the protocol keeps in full because it is the only liquidity provider in those markets",
  },
  SupplySideRevenue: {
    [FEE_LABELS.TRADER_REWARDS]: "Maker rebates, liquidity provider rewards and market creator fees, paid out to traders in USDC every day",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BASE],
  methodology,
  breakdownMethodology,
  start: '2024-04-23',
  // payouts are batched daily and can exceed the fees swept on the same day
  allowNegativeValue: true,
};

export default adapter;