import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryEventNodesInWindow } from "../../helpers/sui";

// Yosuku (https://yosuku.xyz) is a front end and bot for DeepBook Predict, Mysten's Bitcoin prediction market on Sui.
// Every order Yosuku sends carries Yosuku's DeepBook Predict builder code, and DeepBook Predict records that code on the
// fill events below, so Yosuku's flow is read straight from the chain. Trades execute against DeepBook Predict's vault.
//
// Yosuku's builder code (its BuilderCodeCreated event is at 2026-09-25 23:28 UTC; owner is Yosuku's operations wallet):
const YOSUKU_BUILDER_CODE = "0xd61b49f8ea4f47cb97fdaa2b99079b079135e0de068e0b92caa8633423083ec0";
// DeepBook Predict's event types keep the package's original id across upgrades (predict v5 is 0xb0aaafe0...).
const PREDICT_TYPES = "0x89aea622e7bb3bdd598bde87dde40ee31c9eed4971b9546e23ec83de3c48bbba";
// A buy: premium is the USDC paid for the contracts; trading_fee, penalty_fee and builder_fee are charged on top.
const ORDER_MINTED = `${PREDICT_TYPES}::order_events::OrderMinted`;
// An early sale back to the vault: redeem_amount is the USDC paid out; trading_fee, penalty_fee and builder_fee are charged.
const LIVE_ORDER_REDEEMED = `${PREDICT_TYPES}::order_events::LiveOrderRedeemed`;
// All amounts are Circle USDC on Sui, 6 decimals. Each contract pays 1 USDC if it wins, so quantity is notional in USDC.
const USDC = ADDRESSES.sui.USDC_CIRCLE;

const LABELS = {
  tradingFees: "Prediction Trading Fees",
  builderFees: "Builder Fees",
  builderFeesToYosuku: "Builder Fees To Yosuku",
  tradingFeesToVenue: "Prediction Trading Fees To DeepBook Predict",
};

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const window = { startTimestamp: options.startTimestamp, endTimestamp: options.endTimestamp };
  const [buys, sells] = [
    await queryEventNodesInWindow(ORDER_MINTED, window),
    await queryEventNodesInWindow(LIVE_ORDER_REDEEMED, window),
  ];

  const addFees = (e: any) => {
    // trading_fee and penalty_fee go to DeepBook Predict; builder_fee goes to the builder code's owner (Yosuku)
    const venueFee = (BigInt(e.trading_fee) + BigInt(e.penalty_fee)).toString();
    dailyFees.add(USDC, venueFee, LABELS.tradingFees);
    dailySupplySideRevenue.add(USDC, venueFee, LABELS.tradingFeesToVenue);
    dailyFees.add(USDC, e.builder_fee, LABELS.builderFees);
    dailyRevenue.add(USDC, e.builder_fee, LABELS.builderFeesToYosuku);
  };

  for (const { json } of buys) {
    if (json.builder_code_id !== YOSUKU_BUILDER_CODE) continue;
    dailyVolume.add(USDC, json.premium);
    dailyNotionalVolume.add(USDC, json.quantity);
    addFees(json);
  }
  for (const { json } of sells) {
    if (json.builder_code_id !== YOSUKU_BUILDER_CODE) continue;
    dailyVolume.add(USDC, json.redeem_amount);
    dailyNotionalVolume.add(USDC, json.quantity_closed);
    addFees(json);
  }

  return {
    dailyVolume,
    dailyNotionalVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "USDC paid for prediction contracts bought through Yosuku plus USDC received for contracts sold back early through Yosuku, on DeepBook Predict. Each trade is counted once, from the trader's side (the other side is DeepBook Predict's vault). Fees are not included.",
  NotionalVolume: "Number of contracts bought or sold through Yosuku; each contract pays 1 USDC if it wins.",
  Fees: "DeepBook Predict trading fees (including its penalty fee) and Yosuku's builder fee, paid by traders on every buy and early sale made through Yosuku.",
  UserFees: "All fees are paid by traders.",
  Revenue: "Yosuku's builder fee, which DeepBook Predict pays to Yosuku's builder code.",
  ProtocolRevenue: "All of Yosuku's builder fee is kept by Yosuku. Yosuku has no token.",
  SupplySideRevenue: "DeepBook Predict's trading and penalty fees on Yosuku's orders, which go to DeepBook Predict.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.tradingFees]: "DeepBook Predict's trading fee and penalty fee on buys and early sales placed through Yosuku.",
    [LABELS.builderFees]: "Yosuku's builder fee on buys and early sales placed through Yosuku.",
  },
  Revenue: {
    [LABELS.builderFeesToYosuku]: "Builder fees credited to Yosuku's DeepBook Predict builder code.",
  },
  ProtocolRevenue: {
    [LABELS.builderFeesToYosuku]: "Builder fees credited to Yosuku's DeepBook Predict builder code, kept by Yosuku.",
  },
  SupplySideRevenue: {
    [LABELS.tradingFeesToVenue]: "Trading and penalty fees on Yosuku's orders, kept by DeepBook Predict.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUI],
  start: "2026-09-26",
  // Orders fill on DeepBook Predict, and the builder code only attributes them to Yosuku
  doublecounted: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
