import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { METRIC } from "../../helpers/metrics";

const CONTRACTS = [
  "0x9da1bB4e725ACc0d96010b7cE2A7244Cda446617",
  "0x4Fdce033b9F30019337dDC5cC028DC023580585e"
]

// Player contract renewals are paid in USDC straight to the fee Safe that also receives the trade fees.
// Renewal contract 0x6f0bdfb0: renewals from 2025-08-08 until July 2026.
// PaymentRouter 0xeB9C635d: renewals from 2026-07-16 (NFL) and 2026-07-17 (football), one purpose per sport.
const FEE_SAFE = "0xBCBF7b37975AeA196Aae35F0A14C0b2951C11af4";
const RENEWAL_CONTRACT = "0x6f0bdfb013443c3ff40e6ba11ecc543f302dd470";
const PAYMENT_ROUTER = "0xeB9C635d51dEc51Fc4aa30c3610931F82bDd66F4";
const RENEWAL_PURPOSES = [
  "0x92484194655a837c47f41e49f5ec3290f11e15e9a67fd367e912cc2416b3f3fc", // football
  "0x7f01feea0105a6b6c2b3e1c3fc7956eec9e2a4901a1966a0d16d4a11aa22158c", // NFL
]
const PLAYER_CONTRACT_RENEWALS = "Player Contract Renewals";

const RENEWAL_EVENT = "event ContractRenewed(address indexed user, uint256 indexed playerTokenId, uint256 amount, uint256 gamesAdded, address indexed token)"
const BATCH_RENEWAL_EVENT = "event BatchContractRenewed(address indexed user, uint256[] playerTokenIds, uint256 amount, uint256[] gamesAdded, address indexed token)"
const PAYMENT_EVENT = "event PaymentConfirmed(bytes32 indexed id, address indexed payer, address token, uint256 amount, address indexed recipient, bytes32 purpose, address signer)"

const BUY_EVENT = {
  event: "event PlayerTokensPurchase(address indexed buyer, address indexed recipient, uint256[] playerTokenIds, uint256[] playerTokenAmountsToBuy, uint256[] currencySpent, uint256[] newPlayerPrices, uint256[] feeAmounts)"
}

const SELL_EVENT = {
  event: "event CurrencyPurchase(address indexed buyer, address indexed recipient, uint256[] playerTokenIds, uint256[] playerTokenAmounts, uint256[] currencyReceived, uint256[] newPlayerPrices, uint256[] feeAmounts)"
}

const SWAP_EVENT = {
  event: "event TokensSwapped(address indexed swapper, address indexed recipient, uint256[] playerTokenIdsIn, uint256[] playerTokenAmountsIn, uint256[] playerTokenIdsOut, uint256[] playerTokenAmountsOut, uint256[] currencyReceivedArr, uint256[] sellFeeAmounts)"
}

async function fetch(options: FetchOptions) {
  const [buyEvents1, sellEvents1, swapEvents1, buyEvents2, sellEvents2, swapEvents2, renewalEvents, batchRenewalEvents, paymentEvents] = await Promise.all([
    options.getLogs({
      target: CONTRACTS[0],
      eventAbi: BUY_EVENT.event,
    }),
    options.getLogs({
      target: CONTRACTS[0],
      eventAbi: SELL_EVENT.event,
    }),
    options.getLogs({
      target: CONTRACTS[0],
      eventAbi: SWAP_EVENT.event,
    }),
    options.getLogs({
      target: CONTRACTS[1],
      eventAbi: BUY_EVENT.event,
    }),
    options.getLogs({
      target: CONTRACTS[1],
      eventAbi: SELL_EVENT.event,
    }),
    options.getLogs({
      target: CONTRACTS[1],
      eventAbi: SWAP_EVENT.event,
    }),
    options.getLogs({ target: RENEWAL_CONTRACT, eventAbi: RENEWAL_EVENT }),
    options.getLogs({ target: RENEWAL_CONTRACT, eventAbi: BATCH_RENEWAL_EVENT }),
    options.getLogs({ target: PAYMENT_ROUTER, eventAbi: PAYMENT_EVENT }),
  ]);

  const buyEvents = [...buyEvents1, ...buyEvents2];
  const sellEvents = [...sellEvents1, ...sellEvents2];
  const swapEvents = [...swapEvents1, ...swapEvents2];


  const buyfees = buyEvents.map(event => event.feeAmounts).flat().reduce((acc, fee) => acc + Number(fee), 0); // Includes both buy and buys within swaps
  const sellfees = sellEvents.map(event => event.feeAmounts).flat().reduce((acc, fee) => acc + Number(fee), 0);
  const swapfees = swapEvents.map(event => event.sellFeeAmounts).flat().reduce((acc, fee) => acc + Number(fee), 0); // These are sell fees within swap events
  const buyVolume = buyEvents.map(event => event.currencySpent).flat().reduce((acc, volume) => acc + Number(volume), 0); // Includes both buy and buys within swaps
  const sellVolume = sellEvents.map(event => event.currencyReceived).flat().reduce((acc, volume) => acc + Number(volume), 0);
  const swapVolume = swapEvents.map(event => event.currencyReceivedArr).flat().reduce((acc, volume) => acc + Number(volume), 0); // These are sell volumes within swap events

  const dailyVolume = (Number(buyVolume) + Number(sellVolume) + Number(swapVolume)) / 1e6;
  const isUSDC = (token: string) => token.toLowerCase() === ADDRESSES.base.USDC.toLowerCase();
  const renewals = [...renewalEvents, ...batchRenewalEvents].filter(event => isUSDC(event.token))
    .concat(paymentEvents.filter(event => isUSDC(event.token) && event.recipient.toLowerCase() === FEE_SAFE.toLowerCase() && RENEWAL_PURPOSES.includes(event.purpose.toLowerCase())))
    .reduce((acc, event) => acc + Number(event.amount), 0);

  const dailyFees = options.createBalances();
  dailyFees.addUSDValue((Number(buyfees) + Number(sellfees) + Number(swapfees)) / 1e6, METRIC.TRADING_FEES);
  dailyFees.addUSDValue(renewals / 1e6, PLAYER_CONTRACT_RENEWALS);

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
    dailyVolume
  };
}

const methodology = {
  Fees: "Dynamic Fees are collected For player token purchase and sell, plus the USDC users pay to renew player contracts.",
  Revenue: "Dynamic Fees from player token purchase and sell, plus player contract renewal payments.",
  ProtocolRevenue: "Dynamic Fees from player token purchase and sell and player contract renewal payments go to treasury.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Dynamic fees on player token purchases, sales and swaps.",
    [PLAYER_CONTRACT_RENEWALS]: "USDC users pay to the treasury to renew player contracts for more games.",
  },
  Revenue: {
    [METRIC.TRADING_FEES]: "Dynamic fees on player token purchases, sales and swaps, all kept by Sport.fun.",
    [PLAYER_CONTRACT_RENEWALS]: "USDC users pay to the treasury to renew player contracts, all kept by Sport.fun.",
  },
  ProtocolRevenue: {
    [METRIC.TRADING_FEES]: "Dynamic fees on player token purchases, sales and swaps, paid to the treasury.",
    [PLAYER_CONTRACT_RENEWALS]: "USDC users pay to the treasury to renew player contracts.",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BASE],
  start: "2025-08-03",
  methodology,
  breakdownMethodology,
};

export default adapter;
