import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Blot (https://blot.wtf/perps, https://blot.wtf/docs/fees): trading app for Nado on Ink. Its orders carry Nado builder code 300,
// and Nado charges Blot's fee (0.05% today) on top of its own on every fill.
// Nado contracts: https://docs.nado.xyz/more/contracts
const NADO_OFFCHAIN_EXCHANGE = "0x8373C3Aa04153aBc0cfD28901c3c971a946994ab"; // OffchainExchange, settles every fill
const NADO_PERP_ENGINE = "0xF8599D58d1137fC56EcDd9C16ee139C8BDf96da1"; // PerpEngine, getEngineByType(1) on the clearinghouse
const BUILDER_ID = 300; // getBuilder(300) on the exchange

const LABELS = { PERP: "Nado Perp Builder Fees", SPOT: "Nado Spot Builder Fees" };

const abs = (value: bigint) => (value < 0n ? -value : value);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const logs = await options.getLogs({
    target: NADO_OFFCHAIN_EXCHANGE,
    eventAbi: "event BuilderFeePayment(bytes32 indexed subaccount, uint32 indexed builder, uint32 indexed productId, bytes32 digest, int128 builderFee, int128 fee, int128 quoteDelta)",
    topics: [null as any, null, "0x" + BUILDER_ID.toString(16).padStart(64, "0")],
  });
  const perpIds = logs.length ? await options.api.call({ target: NADO_PERP_ENGINE, abi: "function getProductIds() view returns (uint32[])" }) : [];
  const perps = new Set(perpIds.map(Number));

  let volume = 0;
  const fees = { PERP: 0, SPOT: 0 };
  for (const log of logs) {
    const kind = perps.has(Number(log.productId)) ? "PERP" : "SPOT";
    fees[kind] += Number(log.builderFee) / 1e18;
    // x18 fixed point, quote is USDT0. The quote change is booked after both fees: adding them back gives the trade's value
    if (kind === "PERP") volume += Number(abs(log.quoteDelta + log.builderFee + log.fee)) / 1e18;
  }
  dailyVolume.addUSDValue(volume);
  dailyFees.addUSDValue(fees.PERP, LABELS.PERP);
  dailyFees.addUSDValue(fees.SPOT, LABELS.SPOT);

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
};

const breakdown = {
  [LABELS.PERP]: "Blot's fee on perp trades placed on Nado through Blot, on top of Nado's own fee.",
  [LABELS.SPOT]: "Blot's fee on spot trades placed on Nado through Blot, on top of Nado's own fee.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-02-23", // first fill with Blot's builder code
  doublecounted: true, // the trades are already counted in the Nado listings
  methodology: {
    Volume: "Value of the perp trades placed on Nado through Blot. Spot trades are not counted here.",
    Fees: "Fees users pay to Blot on perp and spot trades placed on Nado through Blot, on top of Nado's own fee.",
    UserFees: "Fees users pay to Blot on perp and spot trades placed on Nado through Blot, on top of Nado's own fee.",
    Revenue: "All fees users pay to Blot on Nado trades, paid to Blot.",
    ProtocolRevenue: "All fees users pay to Blot on Nado trades, paid to Blot.",
  },
  breakdownMethodology: { Fees: breakdown, UserFees: breakdown, Revenue: breakdown, ProtocolRevenue: breakdown },
};

export default adapter;
