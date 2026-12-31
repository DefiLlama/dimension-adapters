import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Same addresses on every chain (CREATE2), source: https://github.com/BulmoLabs/bulmo-multisend-contracts
const BULMO_MULTISEND = "0xEF37b4902AD3eDc923112BD47C0D776bd2A419B3";
const BULMO_MULTISEND_FACTORY = "0xC90079E3C00671B13a8f85d2FC2c9E9A0F3305D9";

const EVENTS = {
  NativeMultisent: "event NativeMultisent(address indexed sender, uint256 recipients, uint256 total, uint256 fee)",
  TokenMultisent: "event TokenMultisent(address indexed sender, address indexed token, uint256 recipients, uint256 total, uint256 fee)",
  PersonalMultisendCreated: "event PersonalMultisendCreated(address indexed buyer, address indexed multisend, bytes32 salt, uint256 pricePaid)",
};

const LABELS = {
  SEND_FEES: "Multisend Fees",
  PURCHASES: "Personal Multisend Purchases",
  SEND_FEES_TO_TREASURY: "Multisend Fees To Treasury",
  PURCHASES_TO_TREASURY: "Personal Multisend Purchases To Treasury",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const nativeSends = await options.getLogs({ target: BULMO_MULTISEND, eventAbi: EVENTS.NativeMultisent });
  const tokenSends = await options.getLogs({ target: BULMO_MULTISEND, eventAbi: EVENTS.TokenMultisent });
  const purchases = await options.getLogs({ target: BULMO_MULTISEND_FACTORY, eventAbi: EVENTS.PersonalMultisendCreated });

  for (const { fee } of [...nativeSends, ...tokenSends]) {
    dailyFees.addGasToken(fee, LABELS.SEND_FEES);
    dailyRevenue.addGasToken(fee, LABELS.SEND_FEES_TO_TREASURY);
  }
  for (const { pricePaid } of purchases) {
    dailyFees.addGasToken(pricePaid, LABELS.PURCHASES);
    dailyRevenue.addGasToken(pricePaid, LABELS.PURCHASES_TO_TREASURY);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const methodology = {
  Fees: "Flat fees users pay per multisend batch (by number of recipients, sends to up to 5 wallets are free) plus one-time Personal Multisend purchases, paid in the chain's native coin.",
  Revenue: "All multisend fees and Personal Multisend purchases are kept by Bulmo; there is no supply-side share.",
  ProtocolRevenue: "All multisend fees and Personal Multisend purchases are sent to the Bulmo treasury in the same transaction.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.SEND_FEES]: "Flat fee per batch sent through Bulmo Multisend, set in USD by recipient tier and paid in native coin.",
    [LABELS.PURCHASES]: "One-time price paid in native coin to create a Personal Multisend, which then sends without fees.",
  },
  Revenue: {
    [LABELS.SEND_FEES_TO_TREASURY]: "All multisend batch fees, sent to the Bulmo treasury.",
    [LABELS.PURCHASES_TO_TREASURY]: "All Personal Multisend purchase payments, sent to the Bulmo treasury.",
  },
  ProtocolRevenue: {
    [LABELS.SEND_FEES_TO_TREASURY]: "All multisend batch fees, sent to the Bulmo treasury.",
    [LABELS.PURCHASES_TO_TREASURY]: "All Personal Multisend purchase payments, sent to the Bulmo treasury.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-11-22",
  methodology,
  breakdownMethodology,
};

export default adapter;
