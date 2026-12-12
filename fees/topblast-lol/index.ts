/**
 * topblast.lol — TON launchpad (DeDust Uranus bonding curves, then TopBlast V2 bonding curves)
 *
 * Fees are read on-chain, in TON, from three wallets:
 *   0:8382c497dd75753c720ae7dfa909c9fc1a9b2a613eeb8b181de048561a268a2b  TopBlast V2 fee multisig, paid by the V2 curves
 *   0:a582447478b816011d2d661f186d0c83a9af899f9c143f55c73cb0c1e919803f  groypfilaunchpad.ton (UQClgkR0…)
 *   0:eee00893fff24abaa4f46678ded11a1721030f723e2e20661999edd42b884594  groypfihouse.ton (UQDu4AiT…), launch fees only
 *
 * groypfihouse.ton's Uranus partner and graduated-pool fee claims are counted by aggregators/groypfi, so they are
 * not counted here. Everything else those wallets receive (transfers from other wallets, deposits passed straight on,
 * swap payouts, gas refunds) is not a fee.
 */

import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { normAddr, pageToncenterMessages, pageToncenterTxs, toncenterGet } from "../../helpers/ton";

const V2_FEE_MULTISIG = "0:8382c497dd75753c720ae7dfa909c9fc1a9b2a613eeb8b181de048561a268a2b";
const LAUNCHPAD_WALLET = "0:a582447478b816011d2d661f186d0c83a9af899f9c143f55c73cb0c1e919803f"; // groypfilaunchpad.ton
const HOUSE_WALLET = "0:eee00893fff24abaa4f46678ded11a1721030f723e2e20661999edd42b884594"; // groypfihouse.ton

// Factories that deploy TopBlast V2 curves (op 0x43494e54 with the curve's state init); they deployed every curve
// listed by https://gyihzeiwelsuikfrschp.supabase.co/functions/v1/topblastv2-tokens
const V2_FACTORIES = [
  "0:4b2d89aec1952934a88dc7c8707d3468d4b78b1f1ee36184a418eb8d8a9d92b2",
  "0:3742c887f93ea3ecf96a5325281b292aae74c5a32b34d3a549e446bba81645c0",
  "0:ade5ae128e9a31c4fe20b4938a56ad83c586b0ec9c0a689ad56631e4987707d3",
  "0:adb7119fdfe366fb2a3502684263555a5bef2346213efc18a6f0612c81a9221b",
  "0:bf712ec709992ea2898cc4354114a974d61efc566a5c6498c7878d4dca2006a6",
  "0:e4742e7ed4e4af511ee093e593033a9d356318c50a94c458b0d16be3d98dcb05",
  "0:b3846d96ac208cfecb1c09df95c9d2765910686c7048d243fa995396a83a12d4",
];
const V2_CURVE_INIT = "0x43494e54";
const V2_START = 1788876316; // first V2 curve deployment, by 0:3742c887…, 2026-09-08

// Opcodes from https://github.com/ton-blockchain/abis/tree/master/data/dedust
const URANUS_CLAIM_PARTNER_FEE = "0x7f4bcbf4";
const URANUS_PAYOUT = "0x66c8ad72";
const CPMM_CLAIM_CREATOR_FEES = "0xbe3e3179";
const CPMM_PAYOUT_POSITION_FEES = "0x29ff1bcf";
const CPMM_PAYOUT = "0x3216ca09";

// Creator share of launchpad fees paid out by groypfilaunchpad.ton, matched like aggregators/groypfi does
const isCreatorPayout = (comment?: string) => !!comment && /creator|topblast rewards|toplast rewards/i.test(comment);

const LAUNCH_FEES = "Launch Fees";
const LABELS = {
  V2_CURVE: "V2 Curve Fees",
  URANUS_PARTNER: "Uranus Partner Fees",
  POOL_CREATOR: "Graduated Pool Creator Fees",
  POOL_LP: "Graduated Pool LP Fees",
  LAUNCHPAD_RETAINED: "Launchpad Fees Retained",
};

// Payout opcode -> opcode of the request that triggered it -> label. Both payout opcodes are also sent for
// other operations (buy callbacks, swap payouts), so the request is read from the payout's trace.
const TRACE_PAYOUTS: Record<string, Record<string, string>> = {
  [URANUS_PAYOUT]: { [URANUS_CLAIM_PARTNER_FEE]: LABELS.URANUS_PARTNER },
  [CPMM_PAYOUT]: { [CPMM_CLAIM_CREATOR_FEES]: LABELS.POOL_CREATOR, [CPMM_PAYOUT_POSITION_FEES]: LABELS.POOL_LP },
};

async function getV2Curves(endTimestamp: number): Promise<Set<string>> {
  const curves = new Set<string>();
  if (endTimestamp <= V2_START) return curves;
  for (const source of V2_FACTORIES) {
    const messages = await pageToncenterMessages({ source, opcode: V2_CURVE_INIT, startTimestamp: V2_START, endTimestamp });
    for (const m of messages) curves.add(normAddr(m.destination));
  }
  if (!curves.size) throw new Error("No TopBlast V2 curve deployments found");
  return curves;
}

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const addFee = (value: any, label: string, revenueLabel = label) => {
    dailyFees.addGasToken(value, label);
    dailyRevenue.addGasToken(value, revenueLabel);
  };
  const curves = await getV2Curves(options.endTimestamp);
  // deduped by hash and restricted to [start, end) by the helper
  const txs = await pageToncenterTxs({
    account: [V2_FEE_MULTISIG, LAUNCHPAD_WALLET, HOUSE_WALLET],
    startTimestamp: options.startTimestamp,
    endTimestamp: options.endTimestamp,
  });

  const payouts: any[] = [];
  for (const tx of txs) {
    if (tx.description?.action?.success === false) continue;
    if (normAddr(tx.account) === LAUNCHPAD_WALLET) {
      for (const m of tx.out_msgs ?? []) {
        const to = normAddr(m.destination);
        if (isCreatorPayout(m.message_content?.decoded?.comment) && to !== HOUSE_WALLET && to !== LAUNCHPAD_WALLET)
          dailySupplySideRevenue.addGasToken(m.value, METRIC.CREATOR_FEES);
      }
    }
    const inMsg = tx.in_msg;
    if (!inMsg?.source || inMsg.bounced) continue;
    const destination = normAddr(inMsg.destination);
    const source = normAddr(inMsg.source);

    if (destination === V2_FEE_MULTISIG) {
      // plain TON transfer from a V2 curve: its fee on a buy or sell, its graduation fee, or its share of harvested pool fees
      if (curves.has(source) && !inMsg.opcode) addFee(inMsg.value, LABELS.V2_CURVE);
      continue;
    }
    if (destination !== LAUNCHPAD_WALLET && destination !== HOUSE_WALLET) continue;
    if (source === LAUNCHPAD_WALLET || source === HOUSE_WALLET) continue;

    if (inMsg.message_content?.decoded?.comment === "Topblast Launch") {
      addFee(inMsg.value, LAUNCH_FEES);
    } else if (destination === LAUNCHPAD_WALLET && TRACE_PAYOUTS[inMsg.opcode]) {
      if (!tx.trace_id) throw new Error(`Missing trace ID for payout ${tx.hash}`);
      payouts.push(tx);
    }
  }

  // Claims are batched, so one trace covers many payouts; the claim request may sit in an earlier window
  const traceTxs = new Map<string, any[]>();
  for (const traceId of new Set<string>(payouts.map(tx => tx.trace_id))) {
    const response = await toncenterGet({ path: "traces", params: { trace_id: traceId } });
    const trace = response.traces?.[0];
    if (!trace || trace.is_incomplete || trace.trace_info?.trace_state !== "complete")
      throw new Error(`Incomplete payout trace: ${traceId}`);
    traceTxs.set(traceId, Object.values(trace.transactions ?? {}));
  }
  for (const tx of payouts) {
    const sender = traceTxs.get(tx.trace_id)!.find(t => t.out_msgs?.some((m: any) => m.hash === tx.in_msg.hash));
    if (!sender) throw new Error(`Missing payout sender: ${tx.hash}`);
    const label = TRACE_PAYOUTS[tx.in_msg.opcode][sender.in_msg?.opcode];
    if (label) addFee(tx.in_msg.value, label, LABELS.LAUNCHPAD_RETAINED);
  }
  dailyRevenue.subtract(dailySupplySideRevenue, LABELS.LAUNCHPAD_RETAINED);

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue: 0,
  };
};

const methodology = {
  Fees: "TON fees paid to topblast.lol: what TopBlast V2 bonding curves send the TopBlast V2 multisig (the fee on each buy and sell, the graduation fee and its share of the pool fees a graduated curve harvests), the Uranus partner fees and graduated-pool creator and LP fees claimed by groypfilaunchpad.ton, and 'Topblast Launch' payments to groypfilaunchpad.ton and groypfihouse.ton. The Uranus partner and graduated-pool fees groypfihouse.ton claims are counted in the GroypFi listing, not here. Other transfers into these wallets (from other wallets, deposits passed straight on, swap payouts, gas refunds) are not fees.",
  UserFees: "TON fees paid by topblast.lol users: traders pay the TopBlast V2 curve fees and the Uranus curve and graduated-pool trading fees claimed by groypfilaunchpad.ton, and token creators pay the launch fee.",
  Revenue: "TopBlast V2 curve fees, launch fees and the Uranus partner and graduated-pool fees claimed by groypfilaunchpad.ton, minus the creator rewards it pays out to token creators.",
  ProtocolRevenue: "TopBlast V2 curve fees, launch fees and the Uranus partner and graduated-pool fees claimed by groypfilaunchpad.ton, minus the creator rewards it pays out to token creators. All of it is kept by topblast.lol.",
  SupplySideRevenue: "Creator rewards groypfilaunchpad.ton pays to token creators, matched by their on-chain comment (Creator Rewards, Topblast Rewards).",
  HoldersRevenue: "0, no fees are distributed to token holders.",
};

const feeBreakdown = {
  [LABELS.V2_CURVE]: "Plain TON transfers from TopBlast V2 bonding curves to the TopBlast V2 multisig: the fee of about 0.55% on each buy and sell, the fee a curve pays when it graduates to a DeDust pool, and the multisig's share of the pool fees a graduated curve harvests.",
  [LABELS.URANUS_PARTNER]: "Partner share of DeDust Uranus bonding-curve trading fees, claimed by groypfilaunchpad.ton.",
  [LABELS.POOL_CREATOR]: "Creator share of trading fees on DeDust v2 pools of graduated Uranus tokens, claimed by groypfilaunchpad.ton.",
  [LABELS.POOL_LP]: "Trading fees earned by the liquidity positions groypfilaunchpad.ton holds in DeDust v2 pools of graduated Uranus tokens.",
  [LAUNCH_FEES]: "TON sent with the comment 'Topblast Launch' to groypfilaunchpad.ton or groypfihouse.ton when a token is launched.",
};

const revenueBreakdown = {
  [LABELS.V2_CURVE]: feeBreakdown[LABELS.V2_CURVE],
  [LAUNCH_FEES]: feeBreakdown[LAUNCH_FEES],
  [LABELS.LAUNCHPAD_RETAINED]: "Uranus partner fees and graduated-pool creator and LP fees claimed by groypfilaunchpad.ton, minus the creator rewards it pays out; negative on days a payout covers fees claimed earlier.",
};

const breakdownMethodology = {
  Fees: feeBreakdown,
  UserFees: feeBreakdown,
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
  SupplySideRevenue: { [METRIC.CREATOR_FEES]: "Creator rewards paid out of groypfilaunchpad.ton to token creators." },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.TON],
  start: "2026-05-01",
  methodology,
  breakdownMethodology,
  allowNegativeValue: true, // creator rewards are paid from fees groypfilaunchpad.ton claimed on earlier days
};

export default adapter;
