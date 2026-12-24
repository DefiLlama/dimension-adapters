import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// AssetClaw (https://assetclaw.xyz) is a cross-chain app for Asset Chain whose AI-agent
// tools (an MCP server) also build perpetual orders that the user's own wallet signs.
// This adapter covers its GMX V2 integration on Arbitrum One.
//
// Attribution: every GMX order AssetClaw builds carries AssetClaw's `uiFeeReceiver`
// (its fee wallet below) and its referral code "assetclaw". GMX echoes both in the
// `PositionFeesCollected` event of each executed increase or decrease, so AssetClaw
// volume is the subset of GMX V2 executions tagged with that receiver.
// Liquidations and ADL are created by GMX keepers with a zero uiFeeReceiver; a keeper
// decrease on a position carrying the "assetclaw" code is counted like GMX counts it.
//
// Fees are only AssetClaw's own take: the GMX UI fee (0.05% of trade size) and the
// affiliate reward earned by the "assetclaw" code, whose owner is the same fee wallet.
// GMX position, borrowing and funding fees are counted under GMX V2 Perps.
//
// GMX V2 EventEmitter (Arbitrum One):
// https://arbiscan.io/address/0xC8ee91A54287DB53897056e12D9819156D3822Fb
const EVENT_EMITTER = "0xC8ee91A54287DB53897056e12D9819156D3822Fb";
const EVENT_LOG_1_TOPIC = "0x137a44067c8961cd7e1d876f4754a5a3a75989b4552f1843fc69c3b372def160";
const POSITION_FEES_COLLECTED_TOPIC = "0xe096982abd597114bdaa4a60612f87fabfcc7206aa12d61c50e7ba1e6c291100";

// AssetClaw fee wallet: GMX uiFeeReceiver (uiFeeFactor 0.05%) and owner of the referral code.
const ASSETCLAW_UI_FEE_RECEIVER = "0x8029f31ccfeeae24c0ba3338b0b4a63519fba146";
// bytes32("assetclaw"), registered on GMX ReferralStorage
// (https://arbiscan.io/address/0xe6fab3F0c7199b0d34d7FbE83394fc0e0D06e99d) by the fee wallet.
const ASSETCLAW_REFERRAL_CODE = "0x6173736574636c61770000000000000000000000000000000000000000000000";

const EVENT_LOG_1_ABI = "event EventLog1(address msgSender, string eventName, string indexed eventNameHash, bytes32 indexed topic1, tuple(tuple(tuple(string key, address value)[] items, tuple(string key, address[] value)[] arrayItems) addressItems, tuple(tuple(string key, uint256 value)[] items, tuple(string key, uint256[] value)[] arrayItems) uintItems, tuple(tuple(string key, int256 value)[] items, tuple(string key, int256[] value)[] arrayItems) intItems, tuple(tuple(string key, bool value)[] items, tuple(string key, bool[] value)[] arrayItems) boolItems, tuple(tuple(string key, bytes32 value)[] items, tuple(string key, bytes32[] value)[] arrayItems) bytes32Items, tuple(tuple(string key, bytes value)[] items, tuple(string key, bytes[] value)[] arrayItems) bytesItems, tuple(tuple(string key, string value)[] items, tuple(string key, string[] value)[] arrayItems) stringItems) eventData)";

const UI_FEES = "GMX UI Fees";
const AFFILIATE_REWARDS = "GMX Affiliate Rewards";

type KeyValue = { key?: string; value?: any; 0?: string; 1?: any };

function toRecord(items: KeyValue[]): Record<string, any> {
  return Object.fromEntries(items.map((item) => [item.key ?? item[0], item.value ?? item[1]]));
}

function uint(record: Record<string, any>, key: string): bigint {
  const item = record[key];
  return item == null ? 0n : BigInt(item.toString());
}

// GMX V2 USD values are 30-decimal fixed point; keep 6 decimals of USD precision.
function usd30(amount: bigint): number {
  return Number(amount / 10n ** 24n) / 1e6;
}

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();

  // uiFeeReceiver is not indexed, so the receiver filter runs on the decoded payload.
  const logs = await options.getLogs({
    targets: [EVENT_EMITTER],
    topics: [EVENT_LOG_1_TOPIC, POSITION_FEES_COLLECTED_TOPIC],
    eventAbi: EVENT_LOG_1_ABI,
  });

  for (const log of logs) {
    const eventData = log.eventData ?? log[4];
    const addresses = toRecord(eventData.addressItems.items);
    const uints = toRecord(eventData.uintItems.items);
    const bytes32s = toRecord(eventData.bytes32Items.items);

    const uiFeeReceiver = String(addresses.uiFeeReceiver ?? "").toLowerCase();
    const referralCode = String(bytes32s.referralCode ?? "").toLowerCase();
    const isAssetClawOrder = uiFeeReceiver === ASSETCLAW_UI_FEE_RECEIVER;
    const isAssetClawReferral = referralCode === ASSETCLAW_REFERRAL_CODE;
    if (!isAssetClawOrder && !isAssetClawReferral) continue;

    const collateralToken: string = addresses.collateralToken;
    const isKeeperOrder = uiFeeReceiver === ADDRESSES.null;

    if (isAssetClawOrder || (isAssetClawReferral && isKeeperOrder)) {
      dailyVolume.addUSDValue(usd30(uint(uints, "tradeSizeUsd")));
    }

    if (isAssetClawOrder) {
      const uiFee = uint(uints, "uiFeeAmount");
      if (uiFee > 0n) {
        dailyFees.add(collateralToken, uiFee.toString(), UI_FEES);
        dailyUserFees.add(collateralToken, uiFee.toString(), UI_FEES);
      }
    }

    if (isAssetClawReferral) {
      const affiliateReward = uint(uints, "referral.affiliateRewardAmount");
      if (affiliateReward > 0n) dailyFees.add(collateralToken, affiliateReward.toString(), AFFILIATE_REWARDS);
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees,
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const methodology = {
  Volume: "Notional USD size of every GMX V2 position increase or decrease placed through AssetClaw (orders carrying the AssetClaw uiFeeReceiver), plus liquidations and ADL executed by GMX keepers on positions carrying the \"assetclaw\" referral code, from the PositionFeesCollected event. Same basis as GMX V2 marginVolumeUsd; this volume is also counted by GMX V2 Perps.",
  Fees: "Fees collected by AssetClaw: the GMX UI fee (0.05% of trade size) on AssetClaw orders and the affiliate reward earned by the \"assetclaw\" referral code on GMX position fees. GMX position, borrowing and funding fees are counted under GMX V2 Perps.",
  UserFees: "The GMX UI fee paid by AssetClaw traders. Affiliate rewards are excluded because they are a rebate out of the fee the trader pays to GMX.",
  Revenue: "All AssetClaw fees (GMX UI fees and affiliate rewards) are revenue.",
  ProtocolRevenue: "All revenue accrues to the AssetClaw fee wallet.",
};

const breakdownMethodology = {
  Fees: {
    [UI_FEES]: "GMX uiFee (uiFeeFactor x trade size) paid by AssetClaw traders to the AssetClaw uiFeeReceiver.",
    [AFFILIATE_REWARDS]: "Affiliate share of GMX position fees paid to the owner of the \"assetclaw\" referral code.",
  },
  UserFees: {
    [UI_FEES]: "GMX uiFee paid by AssetClaw traders.",
  },
  Revenue: {
    [UI_FEES]: "GMX uiFee paid to the AssetClaw uiFeeReceiver.",
    [AFFILIATE_REWARDS]: "Affiliate rewards paid to the \"assetclaw\" referral code owner.",
  },
  ProtocolRevenue: {
    [UI_FEES]: "GMX uiFee paid to the AssetClaw uiFeeReceiver.",
    [AFFILIATE_REWARDS]: "Affiliate rewards paid to the \"assetclaw\" referral code owner.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // settles on GMX V2, whose Arbitrum volume and fees are already tracked
  chains: [CHAIN.ARBITRUM],
  start: "2026-12-23", // first executed AssetClaw order on GMX: 2026-12-24 ~18:48 UTC; one day earlier so the first day's hourly windows are not skipped
  fetch,
  methodology,
  breakdownMethodology,
};

export default adapter;
