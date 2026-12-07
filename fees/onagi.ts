import { id } from "ethers";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived } from "../helpers/token";
import ADDRESSES from "../helpers/coreAssets.json";
import { getOnagiSolanaTrades } from "../dexs/onagi";
import { getOnagiSplit } from "../helpers/onagi";

// Onagi: trading app with an AI agent on Robinhood Chain and Solana (https://onagi.si).
// On Robinhood Chain two income sources, pooled together and split the same way:
// 1. Platform fees: every token and stock token trade made in Onagi pays its fee in USDG into one fee vault contract.
// 2. ONAGI token fees: the creator share of Pons V2 fees on ONAGI trades (paired with native ETH),
//    read from the ONAGI curve and its graduated pool, like the hedge-pons adapter.
// Onagi's perps and prediction market fees go into the same pool and split; they are tracked with their volume
// in dexs/onagi-perps.ts and under onagi-predict in factory/polymarket.ts.
// On Solana every token trade pays the platform fee in USDC into Onagi's Solana fee account (read in dexs/onagi.ts).
// That account is not part of the pooled split: the fee is kept by Onagi, so it is protocol revenue only.
// Docs: https://onagi.si/docs , split and payout ledger of every cycle: https://onagi.si/data/cycles.json
const FEE_VAULT = "0xe2f197bA0D1C0864b86FA36186c0c80B57f54F49";
const USDG = ADDRESSES.robinhood.USDG;

const ONAGI_CURVE = "0xD312Cb6E1bE47BfB71CC33AdBd1233DA6Bc3D246";
const PONS_HOOK = "0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044";
const ONAGI_POOL_ID = "0x7854e6e94a0d3ad53a35c793e2633ed2bc0d7674e8baeadb6bbe090170a968d4";

const CURVE_FEES_SWEPT = "event FeesSwept(uint256 protocolAmount, uint256 buybackAmount, uint256 creatorAmount)";
const POOL_FEES_SWEPT = "event PoolFeesSwept(bytes32 indexed poolId, uint256 protocolAmount, uint256 buybackAmount, uint256 creatorAmount, uint256 tokensLocked)";

// The split of what Onagi keeps is read for each period from the cycle ledger (getOnagiSplit in helpers/onagi.ts).

const LABELS = {
  PLATFORM_FEES: "Platform Trading Fees",
  ONAGI_TOKEN_FEES: "ONAGI Token Swap Fees",
  ONAGI_TOKEN_FEES_TO_ONAGI: "ONAGI Token Swap Fees To Onagi",
  ONAGI_TOKEN_FEES_TO_PONS: "ONAGI Token Swap Fees To Pons",
  HOLDER_PAYOUTS: "Holder Payouts",
  BUYBACK_BURN: "Token Buyback And Burn",
  TREASURY: "Treasury",
  SOLANA_PLATFORM_FEES_TO_TREASURY: "Solana Platform Fees To Treasury",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();

  const [platformFees, curveSweeps, poolSweeps] = await Promise.all([
    addTokensReceived({ options, target: FEE_VAULT, token: USDG }),
    options.getLogs({ target: ONAGI_CURVE, eventAbi: CURVE_FEES_SWEPT }),
    options.getLogs({
      target: PONS_HOOK,
      eventAbi: POOL_FEES_SWEPT,
      topics: [id("PoolFeesSwept(bytes32,uint256,uint256,uint256,uint256)"), ONAGI_POOL_ID],
    }),
  ]);

  // what Onagi keeps, before the split
  const kept = options.createBalances();

  dailyFees.addBalances(platformFees, LABELS.PLATFORM_FEES);
  dailyUserFees.addBalances(platformFees, LABELS.PLATFORM_FEES);
  dailyRevenue.addBalances(platformFees, LABELS.PLATFORM_FEES);
  kept.addBalances(platformFees);

  for (const log of [...curveSweeps, ...poolSweeps]) {
    const pons = BigInt(log.protocolAmount) + BigInt(log.buybackAmount);
    const creator = BigInt(log.creatorAmount);
    dailyFees.addGasToken(pons + creator, LABELS.ONAGI_TOKEN_FEES);
    dailyUserFees.addGasToken(pons + creator, LABELS.ONAGI_TOKEN_FEES);
    dailySupplySideRevenue.addGasToken(pons, LABELS.ONAGI_TOKEN_FEES_TO_PONS);
    dailyRevenue.addGasToken(creator, LABELS.ONAGI_TOKEN_FEES_TO_ONAGI);
    kept.addGasToken(creator);
  }

  const split = await getOnagiSplit(options.startTimestamp, options.endTimestamp);
  if (split.payout) dailyHoldersRevenue.addBalances(kept.clone(split.payout), LABELS.HOLDER_PAYOUTS);
  if (split.buybackBurn) dailyHoldersRevenue.addBalances(kept.clone(split.buybackBurn), LABELS.BUYBACK_BURN);
  if (split.kept) dailyProtocolRevenue.addBalances(kept.clone(split.kept), LABELS.TREASURY);

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
    dailyProtocolRevenue,
  };
};

const fetchSolana = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  dailyFees.add(ADDRESSES.solana.USDC, (await getOnagiSolanaTrades(options)).fee, LABELS.PLATFORM_FEES);
  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: dailyFees,
    dailySupplySideRevenue: 0,
    dailyHoldersRevenue: 0,
    dailyProtocolRevenue: dailyFees.clone(1, LABELS.SOLANA_PLATFORM_FEES_TO_TREASURY),
  };
};

const methodology = {
  Fees: "Platform fees on every token and stock token trade made in Onagi: on Robinhood Chain paid in USDG into the Onagi fee vault, on Solana paid in USDC into the Onagi Solana fee account inside each Jupiter swap. Plus all Pons V2 swap fees and creator tax charged on ONAGI token trades (curve and graduated pool sweep events). Platform fees include a small reimbursement for network gas that Onagi pays on behalf of users, which is not separated on chain.",
  UserFees: "Platform fees paid on every token and stock token trade made in Onagi (USDG on Robinhood Chain, USDC on Solana), plus all Pons V2 swap fees and creator tax charged on ONAGI token trades (curve and graduated pool sweep events).",
  Revenue: "Platform fees plus the creator share of ONAGI token swap fees that Pons credits to Onagi.",
  SupplySideRevenue: "The Pons protocol and Pons buyback share of ONAGI token swap fees, not kept by Onagi.",
  HoldersRevenue: "The share of Robinhood Chain revenue that goes to ONAGI holders: USDG paid to eligible holders and ONAGI bought and sent to the burn address. The shares are read for each period from the split Onagi records on every cycle in https://onagi.si/data/cycles.json.",
  ProtocolRevenue: "The rest of Robinhood Chain revenue, kept by Onagi, per the same published split. Solana platform fees stay in Onagi's Solana fee account, outside the split, so all of them are protocol revenue.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.PLATFORM_FEES]: "USDG fees paid into the Onagi fee vault on every Robinhood Chain token and stock token trade, including gas reimbursement; USDC received by the Onagi Solana fee account in each Jupiter swap.",
    [LABELS.ONAGI_TOKEN_FEES]: "protocolAmount + buybackAmount + creatorAmount from FeesSwept on the ONAGI curve and PoolFeesSwept for the ONAGI pool, in ETH.",
  },
  UserFees: {
    [LABELS.PLATFORM_FEES]: "Same as Fees.",
    [LABELS.ONAGI_TOKEN_FEES]: "Same as Fees.",
  },
  Revenue: {
    [LABELS.PLATFORM_FEES]: "All platform fees.",
    [LABELS.ONAGI_TOKEN_FEES_TO_ONAGI]: "creatorAmount of each ONAGI sweep, credited to Onagi in the Pons fee escrow.",
  },
  SupplySideRevenue: {
    [LABELS.ONAGI_TOKEN_FEES_TO_PONS]: "protocolAmount + buybackAmount of each ONAGI sweep.",
  },
  HoldersRevenue: {
    [LABELS.HOLDER_PAYOUTS]: "split.payoutBps share of Robinhood Chain revenue, paid to eligible ONAGI holders in USDG.",
    [LABELS.BUYBACK_BURN]: "split.buybackBps share of Robinhood Chain revenue, used to buy ONAGI and burn it.",
  },
  ProtocolRevenue: {
    [LABELS.TREASURY]: "The rest of Robinhood Chain revenue (split.treasuryBps and any other share Onagi keeps).",
    [LABELS.SOLANA_PLATFORM_FEES_TO_TREASURY]: "All Solana platform fees, kept in the Onagi Solana fee account.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ROBINHOOD]: { fetch, start: "2026-10-22" },
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: "2026-10-25" },
  },
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology,
  doublecounted: true, // pons
};

export default adapter;
