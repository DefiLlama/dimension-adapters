import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { graphqlCall } from "../helpers/sui";

const LABEL_STAKE_SUBSIDY = "Stake subsidy";

const DAY = 86400;
// Start of epoch 0, 2023-04-12 17:00 UTC: `epoch(epochId: 0) { startTimestamp }` on the same endpoint
const EPOCH_0_START = 1681318800;
// No epoch has been shorter than 24 hours, so an epoch's number is at most the number of days since epoch 0.
// It falls behind when an epoch runs long: 7 hours by the end of 2026, most of it from epochs 1007 and 1142
const MAX_EPOCHS_BEHIND = 5;
// Epochs that ended in safe mode (October 2024). They paid nothing and epoch 563 paid for all four:
// https://github.com/MystenLabs/sui/blob/d2d28392eed1deddadf4a2c8c756b0ac5558ff51/crates/sui-framework/packages/sui-system/sources/sui_system_state_inner.move#L941-L955
const SAFE_MODE_EPOCHS = [560, 561, 562];

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const dailyTokenIncentives = options.createBalances();

  const newest = Math.floor((endTimestamp - EPOCH_0_START) / DAY);
  const oldest = Math.max(Math.floor((startTimestamp - EPOCH_0_START) / DAY) - MAX_EPOCHS_BEHIND, 0);
  const keys = Array.from({ length: newest - oldest + 1 }, (_, i) => oldest + i);
  // multiGetEpochs returns one entry per key, in order, and null for an epoch it does not have
  const { checkpoint, multiGetEpochs: epochs } = await graphqlCall(`query ($keys: [UInt53!]!) {
    checkpoint { timestamp epoch { epochId } }
    multiGetEpochs(keys: $keys) { epochId startTimestamp endTimestamp totalStakeSubsidies }
  }`, { keys });

  // Written as !(a >= b) and !(a < b) so that a missing timestamp throws as well
  if (!(Date.parse(checkpoint.timestamp) / 1e3 >= endTimestamp))
    throw new Error(`Sui GraphQL has not indexed up to ${new Date(endTimestamp * 1e3).toISOString()} yet`);
  // The epoch before `oldest` ends when `oldest` starts, so `oldest` has to start before the window does
  if (!(Date.parse(epochs[0]?.startTimestamp) / 1e3 < startTimestamp))
    throw new Error("Sui epochs have fallen further behind the day count than MAX_EPOCHS_BEHIND allows");

  // An epoch's subsidy is paid when the epoch ends, so count the epochs that end inside the window
  const currentEpoch = checkpoint.epoch.epochId;
  for (const [i, epochId] of keys.entries()) {
    // The latest checkpoint is past the end of the window, so its epoch and later ones cannot end inside it
    if (epochId >= currentEpoch) return { dailyTokenIncentives };
    const epoch = epochs[i];
    const epochEnd = Date.parse(epoch?.endTimestamp) / 1e3;
    // Every epoch before the current one has ended. If its end is not there, the endpoint is missing data
    if (epoch?.epochId !== epochId || Number.isNaN(epochEnd))
      throw new Error(`Sui GraphQL has no end for epoch ${epochId} although epoch ${currentEpoch} has started`);
    if (epochEnd >= endTimestamp) return { dailyTokenIncentives };
    if (epochEnd < startTimestamp) continue;
    // The end and the subsidy come from the same record, so null here means the epoch ended in safe mode
    if (epoch.totalStakeSubsidies == null && !SAFE_MODE_EPOCHS.includes(epochId))
      throw new Error(`Sui epoch ${epochId} ended in safe mode: check whether its subsidy was paid later, then add it to SAFE_MODE_EPOCHS`);
    dailyTokenIncentives.addCGToken("sui", Number(epoch.totalStakeSubsidies ?? 0) / 1e9, LABEL_STAKE_SUBSIDY);
  }

  // None of the epochs asked for reaches the end of the window, so their numbers no longer follow the day count
  throw new Error("Sui epochs have run ahead of the day count: an epoch was shorter than 24 hours");
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUI],
  start: "2023-05-03",
  protocolType: ProtocolType.CHAIN,
  methodology: {
    TokenIncentives:
      "SUI released from the stake subsidy fund (1 billion SUI set aside at genesis, not newly minted) and added to the staking rewards of validators and their stakers at the end of each epoch, about once a day, excluding gas fees.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_STAKE_SUBSIDY]:
        "SUI taken from the stake subsidy fund when an epoch ends and added to that epoch's staking rewards.",
    },
  },
};

export default adapter;
