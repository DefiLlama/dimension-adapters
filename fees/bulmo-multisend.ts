import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Bulmo Multisend (https://bulmo.xyz, https://x.com/BulmoLabs): sends native coins or ERC-20 tokens to up to
// 500 wallets in one transaction. Source: https://github.com/BulmoLabs/bulmo-multisend-contracts (verified on
// every explorer). Same addresses on every chain (CREATE2).
//
// Two fees, both paid in the chain's native coin and forwarded to the Bulmo treasury
// 0x4b96a3dB5E25bF5b363f8F5Ea2A728180b768427 in the same transaction:
//  - a flat fee per batch on BulmoMultisend, priced in USD by recipient-count tier and charged in native coin at
//    the Chainlink price (tiers: https://bulmo.xyz/docs/multisend/fees-and-gas). The amount charged is emitted as `fee`.
//  - a one-time purchase of a Personal Multisend from BulmoMultisendFactory, emitted as `pricePaid`.
// Personal Multisends (clones created by the factory) charge no fee per send, so they are not tracked here.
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

// Contracts deployed on all chains on 2026-11-22
const chainConfig: Record<string, { start: string }> = {
  [CHAIN.ETHEREUM]: { start: "2026-11-22" },
  [CHAIN.BSC]: { start: "2026-11-22" },
  [CHAIN.BASE]: { start: "2026-11-22" },
  [CHAIN.ARBITRUM]: { start: "2026-11-22" },
  [CHAIN.HYPERLIQUID]: { start: "2026-11-22" },
  [CHAIN.ROBINHOOD]: { start: "2026-11-22" },
  // Elysium has no Chainlink feed yet, so only the free tier (up to 5 recipients) works there and fees are 0
  [CHAIN.ELYSIUM]: { start: "2026-11-22" },
};

// Some RPCs (Elysium, see dexs/montra) can return the same log twice when they split a busy block range.
const dedupe = (logs: any[]) => {
  const seen = new Set<string>();
  return logs.filter((log) => {
    const key = `${String(log.transactionHash).toLowerCase()}-${Number(log.logIndex)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const nativeSends = await options.getLogs({ target: BULMO_MULTISEND, eventAbi: EVENTS.NativeMultisent, onlyArgs: false });
  const tokenSends = await options.getLogs({ target: BULMO_MULTISEND, eventAbi: EVENTS.TokenMultisent, onlyArgs: false });
  const purchases = await options.getLogs({ target: BULMO_MULTISEND_FACTORY, eventAbi: EVENTS.PersonalMultisendCreated, onlyArgs: false });

  for (const log of [...dedupe(nativeSends), ...dedupe(tokenSends)]) {
    dailyFees.addGasToken(log.args.fee, LABELS.SEND_FEES);
    dailyRevenue.addGasToken(log.args.fee, LABELS.SEND_FEES_TO_TREASURY);
  }
  for (const log of dedupe(purchases)) {
    dailyFees.addGasToken(log.args.pricePaid, LABELS.PURCHASES);
    dailyRevenue.addGasToken(log.args.pricePaid, LABELS.PURCHASES_TO_TREASURY);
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
  UserFees: "Users pay a flat native-coin fee per multisend batch and a one-time price for a Personal Multisend.",
  Revenue: "All multisend fees and Personal Multisend purchases are kept by Bulmo; there is no supply-side share.",
  ProtocolRevenue: "All multisend fees and Personal Multisend purchases are sent to the Bulmo treasury in the same transaction.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.SEND_FEES]: "Flat fee per batch sent through Bulmo Multisend, set in USD by recipient tier and paid in native coin.",
    [LABELS.PURCHASES]: "One-time price paid in native coin to create a Personal Multisend, which then sends without fees.",
  },
  UserFees: {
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
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
