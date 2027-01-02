import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Same addresses on Sonic and Kaia: https://repo.sourcify.dev/146/0xf4bff9de75feae581ff663883915ef3fcb079f5b
const ARENA_VAULT = "0xf4bff9de75feae581ff663883915ef3fcb079f5b";
const RELIC_ITEMS = "0x7e4acbb3a8b3e794054357f01c7a5e516106d040";

// Constants in ArenaVault.sol: 81% prize pool (paid back to players, not a fee), 15% referrer, 4% treasury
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
  const houseCut = amount - prizeShare;
  const hasReferrer = referrer.toLowerCase() !== ADDRESSES.null;
  const treasuryShare = hasReferrer ? houseCut - refShare : houseCut;

  addTokenOrNative(dailyFees, token, houseCut, feeLabel);
  if (hasReferrer) addTokenOrNative(dailySupplySideRevenue, token, refShare, LABELS.REFERRAL_REBATES);
  addTokenOrNative(dailyRevenue, token, treasuryShare, LABELS.TREASURY_CUT);
  addTokenOrNative(dailyProtocolRevenue, token, treasuryShare, LABELS.TREASURY_CUT);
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
  Fees: "19% of every Season Raider Pass purchase and Boss Raid entry, plus all Elemental Relic crafting fees. The other 81% of passes and entries goes to the prize pool paid back to players and is not counted.",
  UserFees: "19% of every Season Raider Pass purchase and Boss Raid entry, plus all Elemental Relic crafting fees, paid by players. The 81% prize pool share is not counted.",
  SupplySideRevenue: "15% of pass purchases and raid entries, paid to the player's referrer when they have one.",
  Revenue: "4% protocol treasury cut on referred ArenaVault pass and raid entries (19% when no referrer is bound), plus 100% of RelicItems crafting fees sent to the protocol treasury.",
  ProtocolRevenue: "4% protocol treasury cut on referred ArenaVault pass and raid entries (19% when no referrer is bound), plus 100% of RelicItems crafting fees sent to the protocol treasury.",
  HoldersRevenue: "No external fee revenue is distributed to CHRONO holders; player-initiated CHRONO burns via ChronoShard.burnForOverdrive are gameplay utility sinks of the protocol's native token and are excluded.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.SEASON_PASS]: "19% of 30-day Season Raider Pass purchases, excluding the 81% prize pool share.",
    [LABELS.RAID_ENTRY]: "19% of paid Boss Raid entries, excluding the 81% prize pool share.",
    [LABELS.RELIC_FORGE]: "Native S/KAIA Elemental Relic crafting micro-fees paid into RelicItems.forgeRelic.",
  },
  UserFees: {
    [LABELS.SEASON_PASS]: "19% of 30-day Season Raider Pass purchases paid by players, excluding the 81% prize pool share.",
    [LABELS.RAID_ENTRY]: "19% of Boss Raid entries paid by players, excluding the 81% prize pool share.",
    [LABELS.RELIC_FORGE]: "Native S/KAIA Elemental Relic crafting micro-fees paid by players into RelicItems.",
  },
  SupplySideRevenue: {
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
  start: "2026-12-23",
  methodology,
  breakdownMethodology,
};

export default adapter;
