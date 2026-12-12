import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// RouterHouse FillRouter v2 (GullyCoreFillRouterV2), one CREATE3 address on every chain, source verified on Sourcify.
// Every routed swap emits `Filled`. `amountIn` is what the router received; `refund` is the unspent input sent back,
// so `amountIn - refund` = venue part + RouterHouse fee + integrator fee = what the user actually swapped.
// `currencyIn` = address(0) means the chain's native coin.
const ROUTER = "0xCAdD4bCB372a721f71244908c0a1DB9F490C5263";
const FILLED_EVENT =
  "event Filled(address indexed payer, address indexed target, address indexed recipient, address currencyIn, address currencyOut, uint256 amountIn, uint256 spent, uint256 feeAmount, uint256 amountOut, uint256 refund)";
// An app that routes through RouterHouse may add its own fee (max 1 %, a constant in the contract). It is paid to the
// app (or credited to it inside the router) and never kept by RouterHouse.
const INTEGRATOR_FEE_EVENT =
  "event IntegratorFeeCharged(address indexed integrator, address indexed currency, uint256 amount, uint16 bps, bool paid)";

const LABELS = {
  VOLUME: "Routed Swaps",
  PROTOCOL_FEE: "Router Fees",
  PROTOCOL_FEE_TO_TREASURY: "Router Fees To RouterHouse Treasury",
  INTEGRATOR_FEE: "Integrator Fees",
  INTEGRATOR_FEE_TO_APPS: "Integrator Fees To Integrating Apps",
};

// Start = UTC day of the router deploy block (deploy records, 2026-12-11).
const chainConfig: Record<string, { start: string }> = {
  [CHAIN.ROBINHOOD]: { start: "2026-12-11" }, // block 135756605
  [CHAIN.ELYSIUM]: { start: "2026-12-11" }, // block 22637819
  [CHAIN.BASE]: { start: "2026-12-11" }, // block 69131930
  [CHAIN.BSC]: { start: "2026-12-11" }, // block 138777501
  [CHAIN.ARBITRUM]: { start: "2026-12-11" }, // block 532449456
  [CHAIN.ETHEREUM]: { start: "2026-12-11" }, // block 26609112
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const fills = await options.getLogs({ target: ROUTER, eventAbi: FILLED_EVENT });
  for (const log of fills) {
    dailyVolume.add(log.currencyIn, BigInt(log.amountIn) - BigInt(log.refund), LABELS.VOLUME);
    // Router fee: 15 bps on outside venues today (cap 50 bps, a raise waits 7 days on chain), 0 on Gully Core pools.
    dailyFees.add(log.currencyIn, log.feeAmount, LABELS.PROTOCOL_FEE);
    dailyRevenue.add(log.currencyIn, log.feeAmount, LABELS.PROTOCOL_FEE_TO_TREASURY);
    dailyProtocolRevenue.add(log.currencyIn, log.feeAmount, LABELS.PROTOCOL_FEE_TO_TREASURY);
  }

  const integratorFees = await options.getLogs({ target: ROUTER, eventAbi: INTEGRATOR_FEE_EVENT });
  for (const log of integratorFees) {
    dailyFees.add(log.currency, log.amount, LABELS.INTEGRATOR_FEE);
    dailySupplySideRevenue.add(log.currency, log.amount, LABELS.INTEGRATOR_FEE_TO_APPS);
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume:
      "Input amount of every swap routed through the RouterHouse fill router (Filled events): amountIn minus the refunded part. Swaps a wallet sends directly to a DEX are not counted.",
    Fees: "RouterHouse router fee (feeAmount in Filled, 15 bps on outside venues, 0 on Gully Core pools) plus the optional fee an integrating app adds (IntegratorFeeCharged).",
    Revenue: "The RouterHouse router fee, paid to the RouterHouse treasury Safe.",
    ProtocolRevenue: "The RouterHouse router fee, paid to the RouterHouse treasury Safe.",
    SupplySideRevenue: "Integrator fees, paid to (or credited to) the apps that route their users' swaps through RouterHouse.",
  },
  breakdownMethodology: {
    Volume: {
      [LABELS.VOLUME]: "Swaps routed by RouterHouse through its fill router, counted on the input token.",
    },
    Fees: {
      [LABELS.PROTOCOL_FEE]: "RouterHouse router fee taken in the input token before the venue call.",
      [LABELS.INTEGRATOR_FEE]: "Optional fee (max 1 %) an integrating app adds to its users' swaps.",
    },
    Revenue: {
      [LABELS.PROTOCOL_FEE_TO_TREASURY]: "Router fee sent to the immutable fee recipient, the RouterHouse treasury Safe.",
    },
    ProtocolRevenue: {
      [LABELS.PROTOCOL_FEE_TO_TREASURY]: "Router fee sent to the immutable fee recipient, the RouterHouse treasury Safe.",
    },
    SupplySideRevenue: {
      [LABELS.INTEGRATOR_FEE_TO_APPS]: "Integrator fee paid or credited to the integrating app.",
    },
  },
};

export default adapter;
