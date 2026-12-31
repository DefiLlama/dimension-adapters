import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { graphqlCall } from "../helpers/sui";

const LABEL_STAKE_SUBSIDY = "Stake subsidy";

const DAY = 86400;
// Start of epoch 0: `epoch(epochId: 0) { startTimestamp }` on the Sui GraphQL RPC
const EPOCH_0_START = 1681318800;
// Epochs last 24 hours or slightly longer, so epoch numbers slowly fall behind the day count
const MAX_EPOCHS_BEHIND = 5;

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const dailyTokenIncentives = options.createBalances();

  const newest = Math.floor((endTimestamp - EPOCH_0_START) / DAY);
  const oldest = Math.max(Math.floor((startTimestamp - EPOCH_0_START) / DAY) - MAX_EPOCHS_BEHIND, 0);
  const epochIds = Array.from({ length: newest - oldest + 1 }, (_, i) => oldest + i);

  const { checkpoint, multiGetEpochs } = await graphqlCall(`query ($epochIds: [UInt53!]!) {
    checkpoint { timestamp epoch { epochId } }
    multiGetEpochs(keys: $epochIds) { endTimestamp totalStakeSubsidies }
  }`, { epochIds });

  if (Date.parse(checkpoint.timestamp) / 1e3 < endTimestamp)
    throw new Error(`Sui GraphQL has not indexed up to ${new Date(endTimestamp * 1e3).toISOString()} yet`);

  epochIds.forEach((epochId, i) => {
    if (epochId >= checkpoint.epoch.epochId) return;
    const epoch = multiGetEpochs[i];
    if (!epoch?.endTimestamp) throw new Error(`Sui GraphQL has no end time for epoch ${epochId}`);

    const epochEnd = Date.parse(epoch.endTimestamp) / 1e3;
    if (epochEnd < startTimestamp || epochEnd >= endTimestamp) return;
    // Null when the epoch ended in safe mode, which pays no subsidy
    dailyTokenIncentives.addCGToken("sui", Number(epoch.totalStakeSubsidies ?? 0) / 1e9, LABEL_STAKE_SUBSIDY);
  });

  return { dailyTokenIncentives };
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
