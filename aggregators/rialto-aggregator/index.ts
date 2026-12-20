import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Rialto router contracts on Robinhood.
const RIALTO_ROUTERS = [
  '0xC94135b63772b91D79d0A2DaAb2a8801f32359bD',
  '0xb63cEcf4Aa3F0E31bD58496b2487e9CE3521b8b3', // https://robinhoodchain.blockscout.com/address/0xb63cEcf4Aa3F0E31bD58496b2487e9CE3521b8b3
  '0x9b86F2a57c693D7c3013992CB4d858F4c3dd32f0', // https://robinhoodchain.blockscout.com/address/0x9b86F2a57c693D7c3013992CB4d858F4c3dd32f0
  '0x0bAA5C5De5EcfA2bc654aBb829D60adbd0EA172A', // https://robinhoodchain.blockscout.com/address/0x0bAA5C5De5EcfA2bc654aBb829D60adbd0EA172A
];

const swapExecutedEvent = 'event SwapExecuted(address indexed sender, address indexed recipient, address indexed sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, bytes32 quoteId, bytes32 referralCode)';
const feeChargedEvent = 'event FeeCharged(address indexed token, address indexed recipient, uint256 amount, uint16 bps, bytes32 integratorId)';

/**
 * Returns volume and fees emitted by completed Rialto swaps for the requested period.
 */
async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const swapExecutedLogs = await options.getLogs({
    targets: RIALTO_ROUTERS,
    eventAbi: swapExecutedEvent,
  });

  const feeChargedLogs = await options.getLogs({
    targets: RIALTO_ROUTERS,
    eventAbi: feeChargedEvent,
  });

  for (const log of swapExecutedLogs) {
    await addOneToken({ balances: dailyVolume, token0: log.sellToken, amount0: log.sellAmount, token1: log.buyToken, amount1: log.buyAmount });
  }

  for (const log of feeChargedLogs) {
    dailyFees.add(log.token, Number(log.amount), "Platform Fees");
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

const methodology = {
  Volume: "Input volume emitted once for each completed swap routed through Rialto.",
  Fees: "5-10 BPs of platform fees charged on all swaps.",
  Revenue: "5-10 BPs of platform fees charged on all swaps.",
  ProtocolRevenue: "5-10 BPs of platform fees charged on all swaps.",
}

const breakdownMethodology = {
  Fees: {
    "Platform Fees": "5-10 BPs of platform fees charged on all swaps.",
  },
  Revenue: {
    "Platform Fees": "5-10 BPs of platform fees charged on all swaps.",
  },
  ProtocolRevenue: {
    "Platform Fees": "5-10 BPs of platform fees charged on all swaps.",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-06-12",
  methodology,
  breakdownMethodology,
}

export default adapter;
