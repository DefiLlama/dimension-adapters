import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Verified Mainnet Contracts (Solidity 0.8.24, Sourcify exact_match on Sonic 146 & Kaia 8217):
// https://github.com/chronoslabdev/chronoraidarena/tree/main/contracts/src
// TVL Registry (merged): https://github.com/DefiLlama/DefiLlama-Adapters/pull/22983
const ARENA_VAULT = "0xf4bff9de75feae581ff663883915ef3fcb079f5b";
const RELIC_ITEMS = "0x7e4acbb3a8b3e794054357f01c7a5e516106d040";

// Immutable split constants in ArenaVault.sol: 81% Prize Pool / 15% Referrer / 4% Treasury
const BPS_DENOMINATOR = 10_000n;
const PRIZE_POOL_BPS = 8_100n;
const REFERRAL_BPS = 1_500n;

const SEASON_PASS_EVENT =
  "event SeasonPassPurchased(address indexed player, address indexed token, uint256 price, uint256 expiry, address indexed referrer)";
const RAID_ENTERED_EVENT =
  "event RaidEntered(uint256 indexed raidDay, address indexed player, address indexed token, uint256 amount, address referrer)";
const RELIC_FORGED_EVENT =
  "event RelicForged(address indexed player, uint256 indexed relicId, uint256 newPower, uint256 feePaid)";

const LABELS = {
  SEASON_PASS: "Season Raider Pass Fees",
  RAID_ENTRY: "Boss Raid Entry Fees",
  RELIC_FORGE: "Elemental Relic Forge Fees",
  BOUNTY_POOL: "Raider Bounty Pool Allocation",
  REFERRAL_REBATES: "Same-Block Referrer Rebates",
  TREASURY_CUT: "Arena Treasury Share",
};

const addTokenOrNative = (
  balances: ReturnType<FetchOptions["createBalances"]>,
  token: string,
  amount: bigint,
  label: string
) => {
  if (amount <= 0n) return;
  if (token.toLowerCase() === ADDRESSES.null) {
    balances.addGasToken(amount, label);
  } else {
    balances.add(token, amount, label);
  }
};

const splitArenaFee = (
  token: string,
  amount: bigint,
  referrer: string,
  feeLabel: string,
  dailyFees: ReturnType<FetchOptions["createBalances"]>,
  dailySupplySideRevenue: ReturnType<FetchOptions["createBalances"]>,
  dailyRevenue: ReturnType<FetchOptions["createBalances"]>,
  dailyProtocolRevenue: ReturnType<FetchOptions["createBalances"]>
) => {
  const prizeShare = (amount * PRIZE_POOL_BPS) / BPS_DENOMINATOR;
  const refShare = (amount * REFERRAL_BPS) / BPS_DENOMINATOR;
  const hasReferrer = Boolean(referrer) && referrer.toLowerCase() !== ADDRESSES.null;

  addTokenOrNative(dailyFees, token, amount, feeLabel);
  addTokenOrNative(dailySupplySideRevenue, token, prizeShare, LABELS.BOUNTY_POOL);

  if (hasReferrer) {
    const treasuryShare = amount - prizeShare - refShare;
    addTokenOrNative(dailySupplySideRevenue, token, refShare, LABELS.REFERRAL_REBATES);
    addTokenOrNative(dailyRevenue, token, treasuryShare, LABELS.TREASURY_CUT);
    addTokenOrNative(dailyProtocolRevenue, token, treasuryShare, LABELS.TREASURY_CUT);
  } else {
    // When no referrer is bound, ArenaVault._collectAndSplit credits (treasuryShare + refShare) = 19% to treasury
    const unreferredTreasuryShare = amount - prizeShare;
    addTokenOrNative(dailyRevenue, token, unreferredTreasuryShare, LABELS.TREASURY_CUT);
    addTokenOrNative(dailyProtocolRevenue, token, unreferredTreasuryShare, LABELS.TREASURY_CUT);
  }
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const passLogs = await options.getLogs({ target: ARENA_VAULT, eventAbi: SEASON_PASS_EVENT });
  for (const log of passLogs) {
    splitArenaFee(
      log.token,
      BigInt(log.price),
      log.referrer,
      LABELS.SEASON_PASS,
      dailyFees,
      dailySupplySideRevenue,
      dailyRevenue,
      dailyProtocolRevenue
    );
  }

  const raidLogs = await options.getLogs({ target: ARENA_VAULT, eventAbi: RAID_ENTERED_EVENT });
  for (const log of raidLogs) {
    splitArenaFee(
      log.token,
      BigInt(log.amount),
      log.referrer,
      LABELS.RAID_ENTRY,
      dailyFees,
      dailySupplySideRevenue,
      dailyRevenue,
      dailyProtocolRevenue
    );
  }

  const relicLogs = await options.getLogs({ target: RELIC_ITEMS, eventAbi: RELIC_FORGED_EVENT });
  for (const log of relicLogs) {
    const feePaid = BigInt(log.feePaid);
    if (feePaid > 0n) {
      dailyFees.addGasToken(feePaid, LABELS.RELIC_FORGE);
      dailyRevenue.addGasToken(feePaid, LABELS.RELIC_FORGE);
      dailyProtocolRevenue.addGasToken(feePaid, LABELS.RELIC_FORGE);
    }
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const methodology = {
  Fees: "All on-chain Season Raider Pass fees and Boss Raid entry fees paid into ArenaVault (in native S/KAIA or whitelisted stablecoins), plus native Elemental Relic crafting fees paid into RelicItems.",
  UserFees: "All on-chain Season Raider Pass fees, Boss Raid entry fees, and Elemental Relic crafting fees paid directly by players.",
  SupplySideRevenue: "81% of every ArenaVault pass and raid entry fee allocated to the player Raider Bounty Pool, plus 15% credited atomically in the same block to player referrers when a referrer is bound.",
  Revenue: "4% protocol treasury cut on referred ArenaVault pass and raid entries (19% when no referrer is bound), plus 100% of RelicItems crafting fees sent to the protocol treasury.",
  ProtocolRevenue: "4% protocol treasury cut on referred ArenaVault pass and raid entries (19% when no referrer is bound), plus 100% of RelicItems crafting fees sent to the protocol treasury.",
  HoldersRevenue: "No external fee revenue is distributed to CHRONO holders; player-initiated CHRONO burns via ChronoShard.burnForOverdrive are gameplay utility sinks of the protocol's native token and are excluded.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.SEASON_PASS]: "30-day Season Raider Pass purchases paid into ArenaVault.purchaseSeasonPass.",
    [LABELS.RAID_ENTRY]: "Paid ranked Boss Raid entries paid into ArenaVault.enterBossRaid.",
    [LABELS.RELIC_FORGE]: "Native S/KAIA Elemental Relic crafting micro-fees paid into RelicItems.forgeRelic.",
  },
  UserFees: {
    [LABELS.SEASON_PASS]: "30-day Season Raider Pass purchases paid by players into ArenaVault.",
    [LABELS.RAID_ENTRY]: "Paid ranked Boss Raid entries paid by players into ArenaVault.",
    [LABELS.RELIC_FORGE]: "Native S/KAIA Elemental Relic crafting micro-fees paid by players into RelicItems.",
  },
  SupplySideRevenue: {
    [LABELS.BOUNTY_POOL]: "81% of every ArenaVault pass and raid entry fee locked for daily Top-3 and First-Blood player bounty payouts.",
    [LABELS.REFERRAL_REBATES]: "15% of referred ArenaVault pass and raid entry fees credited in the same block to the player's referrer.",
  },
  Revenue: {
    [LABELS.TREASURY_CUT]: "4% treasury share of referred ArenaVault entries, or 19% (4% + unreferred 15%) when the player has no referrer.",
    [LABELS.RELIC_FORGE]: "100% of native S/KAIA RelicItems crafting fees transferred atomically to the protocol treasury.",
  },
  ProtocolRevenue: {
    [LABELS.TREASURY_CUT]: "4% treasury share of referred ArenaVault entries, or 19% (4% + unreferred 15%) when the player has no referrer.",
    [LABELS.RELIC_FORGE]: "100% of native S/KAIA RelicItems crafting fees transferred atomically to the protocol treasury.",
  },
  HoldersRevenue: {},
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SONIC, CHAIN.KLAYTN],
  start: "2026-12-22",
  methodology,
  breakdownMethodology,
};

export default adapter;
