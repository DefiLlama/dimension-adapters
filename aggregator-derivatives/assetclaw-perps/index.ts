import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// AssetClaw orders on GMX V2 carry its uiFeeReceiver, echoed in PositionFeesCollected.
// Keeper liquidations and ADL have a zero uiFeeReceiver and are not counted: a referral code alone does not prove AssetClaw placed the trade.
// GMX V2 EventEmitter: https://arbiscan.io/address/0xC8ee91A54287DB53897056e12D9819156D3822Fb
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
const UI_FEES_TO_TREASURY = "GMX UI Fees To Treasury";
const AFFILIATE_REWARDS_TO_TREASURY = "GMX Affiliate Rewards To Treasury";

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
  const dailyRevenue = options.createBalances();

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

    if (isAssetClawOrder) {
      dailyVolume.addUSDValue(usd30(uint(uints, "tradeSizeUsd")));

      const uiFee = uint(uints, "uiFeeAmount");
      if (uiFee > 0n) {
        dailyFees.add(collateralToken, uiFee.toString(), UI_FEES);
        dailyUserFees.add(collateralToken, uiFee.toString(), UI_FEES);
        dailyRevenue.add(collateralToken, uiFee.toString(), UI_FEES_TO_TREASURY);
      }
    }

    if (isAssetClawReferral) {
      const affiliateReward = uint(uints, "referral.affiliateRewardAmount");
      if (affiliateReward > 0n) {
        dailyFees.add(collateralToken, affiliateReward.toString(), AFFILIATE_REWARDS);
        dailyRevenue.add(collateralToken, affiliateReward.toString(), AFFILIATE_REWARDS_TO_TREASURY);
      }
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const methodology = {
  Volume: "Dollar size, including leverage, of perpetual positions opened, increased, reduced or closed through AssetClaw on GMX V2; forced closures (liquidations and auto-deleveraging) are not counted.",
  Fees: "AssetClaw's 0.05% fee on the size of each trade, plus the referral rewards GMX pays AssetClaw out of its own trading fees; the trading, borrowing and funding fees charged by GMX are excluded.",
  UserFees: "AssetClaw's 0.05% fee on the size of each trade, paid by traders on top of GMX's fees; referral rewards are excluded because GMX pays them, not the trader.",
  Revenue: "The 0.05% trade fee paid by traders and the referral rewards paid by GMX, all kept by AssetClaw.",
  ProtocolRevenue: "The 0.05% trade fee paid by traders and the referral rewards paid by GMX, all collected by the AssetClaw treasury wallet.",
};

const breakdownMethodology = {
  Fees: {
    [UI_FEES]: "0.05% of the size of each trade placed through AssetClaw, paid by the trader on top of GMX's fees; the fee on token swaps made as part of a trade is not counted.",
    [AFFILIATE_REWARDS]: "Share of GMX's trading fee that GMX pays AssetClaw when a trader uses the AssetClaw referral code.",
  },
  UserFees: {
    [UI_FEES]: "0.05% of the size of each trade placed through AssetClaw, paid by the trader on top of GMX's fees.",
  },
  Revenue: {
    [UI_FEES_TO_TREASURY]: "The 0.05% fee traders pay on trades placed through AssetClaw, all kept by AssetClaw.",
    [AFFILIATE_REWARDS_TO_TREASURY]: "Referral rewards GMX pays out of its trading fees, all kept by AssetClaw.",
  },
  ProtocolRevenue: {
    [UI_FEES_TO_TREASURY]: "The 0.05% fee traders pay on trades placed through AssetClaw, collected by the AssetClaw treasury wallet.",
    [AFFILIATE_REWARDS_TO_TREASURY]: "Referral rewards GMX pays out of its trading fees, collected by the AssetClaw treasury wallet.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // settles on GMX V2, whose Arbitrum volume and fees are already tracked
  chains: [CHAIN.ARBITRUM],
  start: "2026-12-24",
  fetch,
  methodology,
  breakdownMethodology,
};

export default adapter;
