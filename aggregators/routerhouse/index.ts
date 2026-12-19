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

// RouterHouse cross-chain swaps (ERC-7683 style): the user opens an order on the origin chain; a solver delivers the
// output on the destination chain through the fill settler (same address on every chain), which emits `OrderFilled`.
// Counted once, on the destination chain, as the output delivered. The settlers take no fee on chain.
const FILL_SETTLER = "0xf296c2e3a8A7F79923438c6F809109153D8487CD";
const ORDER_FILLED_EVENT =
  "event OrderFilled(bytes32 indexed orderId, address indexed solver, address indexed recipient, address token, uint256 amount, address repayTo, bytes32 messageId)";

const LABELS = {
  VOLUME: "Routed Swaps",
  XCHAIN_VOLUME: "Cross-chain Fills",
  PROTOCOL_FEE: "Router Fees",
  PROTOCOL_FEE_TO_TREASURY: "Router Fees To RouterHouse Treasury",
  INTEGRATOR_FEE: "Integrator Fees",
  INTEGRATOR_FEE_TO_APPS: "Integrator Fees To Integrating Apps",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const fills: any[] = await options.getLogs({ target: ROUTER, eventAbi: FILLED_EVENT, entireLog: true, parseLog: true });
  for (const { args: f } of fills) {
    dailyVolume.add(f.currencyIn, BigInt(f.amountIn) - BigInt(f.refund), LABELS.VOLUME);
    // Router fee: 15 bps on outside venues today (cap 50 bps, a raise waits 7 days on chain), 0 on Gully Core pools.
    dailyFees.add(f.currencyIn, f.feeAmount, LABELS.PROTOCOL_FEE);
    dailyRevenue.add(f.currencyIn, f.feeAmount, LABELS.PROTOCOL_FEE_TO_TREASURY);
    dailyProtocolRevenue.add(f.currencyIn, f.feeAmount, LABELS.PROTOCOL_FEE_TO_TREASURY);
  }

  const integratorFees: any[] = await options.getLogs({ target: ROUTER, eventAbi: INTEGRATOR_FEE_EVENT });
  for (const log of integratorFees) {
    dailyFees.add(log.currency, log.amount, LABELS.INTEGRATOR_FEE);
    dailySupplySideRevenue.add(log.currency, log.amount, LABELS.INTEGRATOR_FEE_TO_APPS);
  }

  const xFills = await options.getLogs({ target: FILL_SETTLER, eventAbi: ORDER_FILLED_EVENT });
  for (const log of xFills) {
    dailyVolume.add(log.token, log.amount, LABELS.XCHAIN_VOLUME);
  }

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  // Router v2 deploy blocks (2026-12-11): Robinhood 135756605, Kinetiq Elysium 22637819, Base 69131930, BNB Chain 138777501.
  // The fill settler was deployed on the same four chains after that.
  chains: [CHAIN.ROBINHOOD, CHAIN.ELYSIUM, CHAIN.BASE, CHAIN.BSC],
  start: "2026-12-11",
  methodology: {
    Volume:
      "Input amount of every swap routed through the RouterHouse fill router (Filled events: amountIn minus the refunded part), plus the output delivered for RouterHouse cross-chain orders on the destination chain (OrderFilled on the fill settler). Swaps a wallet sends directly to a DEX are not counted.  Every fill is counted, including RouterHouse's own live-check wallets (small).",
    Fees: "RouterHouse router fee (feeAmount in Filled, 15 bps on outside venues, 0 on Gully Core pools) plus the optional fee an integrating app adds (IntegratorFeeCharged). Cross-chain settlers take no fee on chain.",
    Revenue: "The RouterHouse router fee, paid to the RouterHouse treasury Safe.",
    ProtocolRevenue: "The RouterHouse router fee, paid to the RouterHouse treasury Safe.",
    SupplySideRevenue: "Integrator fees, paid to (or credited to) the apps that route their users' swaps through RouterHouse.",
  },
  breakdownMethodology: {
    Volume: {
      [LABELS.VOLUME]: "Swaps routed by RouterHouse through its fill router, counted on the input token.",
      [LABELS.XCHAIN_VOLUME]: "Cross-chain orders, counted once on the destination chain as the output the solver delivered.",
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
