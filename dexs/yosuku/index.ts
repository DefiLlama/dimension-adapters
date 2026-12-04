import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryEventNodesInWindow } from "../../helpers/sui";

// Yosuku's DeepBook Predict builder code (BuilderCodeCreated 2026-09-25)
const YOSUKU_BUILDER_CODE = "0xd61b49f8ea4f47cb97fdaa2b99079b079135e0de068e0b92caa8633423083ec0";
// DeepBook Predict original package id; event types keep it across upgrades
const PREDICT_PACKAGE = "0x89aea622e7bb3bdd598bde87dde40ee31c9eed4971b9546e23ec83de3c48bbba";
const ORDER_MINTED = `${PREDICT_PACKAGE}::order_events::OrderMinted`;
const LIVE_ORDER_REDEEMED = `${PREDICT_PACKAGE}::order_events::LiveOrderRedeemed`;
const USDC = ADDRESSES.sui.USDC_CIRCLE;

const BUILDER_FEES = "Builder Fees";

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const window = { startTimestamp: options.startTimestamp, endTimestamp: options.endTimestamp };
  const [buys, sells] = await Promise.all([
    queryEventNodesInWindow(ORDER_MINTED, window),
    queryEventNodesInWindow(LIVE_ORDER_REDEEMED, window),
  ]);

  for (const { json } of buys) {
    if (json.builder_code_id !== YOSUKU_BUILDER_CODE) continue;
    dailyVolume.add(USDC, json.premium);
    dailyNotionalVolume.add(USDC, json.quantity);
    dailyFees.add(USDC, json.builder_fee, BUILDER_FEES);
  }
  for (const { json } of sells) {
    if (json.builder_code_id !== YOSUKU_BUILDER_CODE) continue;
    dailyVolume.add(USDC, json.redeem_amount);
    dailyNotionalVolume.add(USDC, json.quantity_closed);
    dailyFees.add(USDC, json.builder_fee, BUILDER_FEES);
  }

  return {
    dailyVolume,
    dailyNotionalVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const methodology = {
  Volume: "USDC paid for DeepBook Predict contracts bought through Yosuku plus USDC received for contracts sold back early through Yosuku, counted once from the trader's side (the counterparty is DeepBook Predict's vault). Fees are not included.",
  NotionalVolume: "Number of contracts bought or sold through Yosuku; each contract pays 1 USDC if it wins.",
  Fees: "Yosuku's builder fee paid by traders on buys and early sales placed through Yosuku. DeepBook Predict's own trading and penalty fees are excluded.",
  UserFees: "Yosuku's builder fee paid by traders on buys and early sales placed through Yosuku.",
  Revenue: "Yosuku's builder fee on buys and early sales placed through Yosuku, all kept by Yosuku.",
  ProtocolRevenue: "Yosuku's builder fee on buys and early sales placed through Yosuku, all kept by Yosuku (no token).",
};

const builderFeesBreakdown = {
  [BUILDER_FEES]: "Yosuku's builder fee on buys and early sales of DeepBook Predict contracts placed through Yosuku.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUI],
  start: "2026-09-26",
  doublecounted: true,
  methodology,
  breakdownMethodology: {
    Fees: builderFeesBreakdown,
    UserFees: builderFeesBreakdown,
    Revenue: builderFeesBreakdown,
    ProtocolRevenue: builderFeesBreakdown,
  },
};

export default adapter;
