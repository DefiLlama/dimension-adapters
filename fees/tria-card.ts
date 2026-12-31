import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const LABEL = 'Card Service Fees';

const CARD_BOOKING = '0x123ae52505570Ba1300aA4519722f5963aeDE10e';
const PAYMENT_EVENTS = [
  {
    eventAbi: 'event CardBooked((address recipient, uint256 cardTypeId, address tokenAddress, uint256 amount, string triaName, address payer, string paymentMethod, uint256 timestamp, string orderId, string promoCode) payment)',
    amountField: 'amount',
  },
  {
    eventAbi: 'event MembershipBooked((address recipient, uint256[] membershipTypeIds, uint256[] quantities, address tokenAddress, uint256 totalAmount, address payer, string paymentMethod, uint256 timestamp, string orderId, string accessCode) payment)',
    amountField: 'totalAmount',
  },
  {
    eventAbi: 'event CardRenewed((string paymentId, string paymentMethod, address member, address payer, address tokenAddress, uint256 amountQuoted, uint256 amountPaid, uint256 renewalTokenId, uint256 deadline, uint256 timestamp) payment)',
    amountField: 'amountPaid',
  },
  {
    eventAbi: 'event FeePaid((address feeRecipient, uint256 cardTypeId, address tokenAddress, uint256 feeAmount, address payer, string paymentMethod, uint256 timestamp, string orderId) payment)',
    amountField: 'feeAmount',
  },
];

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  for (const { eventAbi, amountField } of PAYMENT_EVENTS) {
    const logs = await options.getLogs({ target: CARD_BOOKING, eventAbi });
    logs.forEach(({ payment }) => dailyFees.add(payment.tokenAddress, payment[amountField], LABEL));
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.OPTIMISM],
  start: '2025-06-05',
  methodology: {
    Fees: 'Total fees from membership bookings, card purchases (Virtual, Signature, Premium) and card renewals',
    Revenue: 'Total fees from membership bookings, card purchases (Virtual, Signature, Premium) and card renewals',
    ProtocolRevenue: 'Total fees from membership bookings, card purchases (Virtual, Signature, Premium) and card renewals',
  },
  breakdownMethodology: {
    Fees: { [LABEL]: 'Total fees from membership bookings, card purchases (Virtual, Signature, Premium) and card renewals' },
    Revenue: { [LABEL]: 'Total fees from membership bookings, card purchases (Virtual, Signature, Premium) and card renewals' },
    ProtocolRevenue: { [LABEL]: 'Total fees from membership bookings, card purchases (Virtual, Signature, Premium) and card renewals' },
  },
};

export default adapter;
