import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getKalosLogs, kalosReferralExclusion } from "../../helpers/kalos";

// HYPE bankroll that plays against the players in every Fate game; only depositors approved by Kalos can fund it
const FATE_HOUSE = '0xCA10517731a5D3709b40A76DdF382A647852d6ac';
// Coin flip and dice; its vault() is FATE_HOUSE and its protocolSink() is the Kalos revenue splitter
const FATE_ENGINE = '0x6aa33A84A5B9A995927ea1D9a5f21aF0b8C1b8dd';
// First bet of 2026-12-18; earlier coin flip and dice bets include Kalos's own wallets
const FIRST_COUNTED_BET_ID = 1119n;

const AttemptEnteredEvent = 'event AttemptEntered(uint256 indexed attemptId, address indexed buyer, address indexed collection, uint256 tokenId, address seller, uint128 price, uint128 stake, uint16 payBps, uint16 winBps, uint64 listingExpiry, uint64 deadline)';
const AttemptSettledEvent = 'event AttemptSettled(uint256 indexed attemptId, address indexed buyer, uint8 status, uint16 draw, uint8 reason)';
const GET_ATTEMPT = 'function getAttempt(uint256 id) view returns (tuple(address buyer, address collection, address seller, uint256 tokenId, uint128 price, uint128 stake, uint64 listingExpiry, uint64 deadline, uint16 payBps, uint16 winBps, uint16 draw, uint8 status, uint8 refundReason))';
const STATUS_WON = 2;
const STATUS_LOST = 3;

const BetPlacedEvent = 'event BetPlaced(uint256 indexed betId, address indexed player, uint256 stake, uint256 payout, uint16 chanceBps, bool over, address source, bytes32 ref, uint64 readyAt, uint256 vaultBetId)';
const BetFeesEvent = 'event BetFees(uint256 indexed betId, uint256 protocolFee, uint256 safetyFee, bool protocolPaid, bool safetyPaid)';
const BetSettledEvent = 'event BetSettled(uint256 indexed betId, address indexed player, bool won, uint16 roll, uint256 paid)';
const BetRefundedEvent = 'event BetRefunded(uint256 indexed betId, address indexed player, uint256 stake)';

const LABELS = {
  NFT_FATE: 'Fate Gross Gaming Revenue',
  GAMES: 'Fate Coin Flip And Dice Gross Gaming Revenue',
  GAMES_TO_KALOS: 'Fate Coin Flip And Dice Fees To Kalos',
  GAMES_TO_SAFETY_RESERVE: 'Fate Coin Flip And Dice Fees To Safety Reserve',
  GAMES_TO_BANKROLL: 'Fate Coin Flip And Dice Result To Bankroll',
};

const sum = (logs: any[], field: string) => logs.reduce((total: bigint, log: any) => total + BigInt(log[field]), 0n);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const entered = await getKalosLogs(options, FATE_HOUSE, AttemptEnteredEvent);
  dailyVolume.addGasToken(sum(entered, 'stake'));

  const settledAttempts = (await getKalosLogs(options, FATE_HOUSE, AttemptSettledEvent))
    .filter((log: any) => Number(log.status) === STATUS_WON || Number(log.status) === STATUS_LOST);
  const attempts = await options.toApi.multiCall({ target: FATE_HOUSE, abi: GET_ATTEMPT, calls: settledAttempts.map((log: any) => log.attemptId) });
  settledAttempts.forEach((log: any, i: number) => {
    const stake = BigInt(attempts[i].stake);
    // on a win the house buys the NFT for the player at its listing price
    const houseResult = Number(log.status) === STATUS_LOST ? stake : stake - BigInt(attempts[i].price);
    dailyFees.addGasToken(houseResult, LABELS.NFT_FATE);
    dailyRevenue.addGasToken(houseResult, LABELS.NFT_FATE);
  });

  const getBetLogs = async (eventAbi: string) =>
    (await getKalosLogs(options, FATE_ENGINE, eventAbi)).filter((log: any) => BigInt(log.betId) >= FIRST_COUNTED_BET_ID);
  const betFees = await getBetLogs(BetFeesEvent);
  const stakes = sum(await getBetLogs(BetPlacedEvent), 'stake');
  const paidToPlayers = sum(await getBetLogs(BetSettledEvent), 'paid') + sum(await getBetLogs(BetRefundedEvent), 'stake');
  const toKalos = sum(betFees, 'protocolFee');
  const toSafetyReserve = sum(betFees, 'safetyFee');

  dailyVolume.addGasToken(stakes);
  dailyFees.addGasToken(stakes - paidToPlayers, LABELS.GAMES);
  dailyRevenue.addGasToken(toKalos, LABELS.GAMES_TO_KALOS);
  dailyRevenue.addGasToken(toSafetyReserve, LABELS.GAMES_TO_SAFETY_RESERVE);
  dailyRevenue.addGasToken(stakes - paidToPlayers - toKalos - toSafetyReserve, LABELS.GAMES_TO_BANKROLL);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue: options.createBalances(),
  };
};

const REFERRAL_EXCLUSION = kalosReferralExclusion('coin flip and dice');

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // players can win more than they stake in a period, so the house result can be negative
  allowNegativeValue: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: '2026-11-09',
  methodology: {
    Volume: "HYPE staked by players on NFT Fate, and on coin flip and dice since 2026-12-18. Excludes earlier coin flip and dice bets, which include Kalos's own wallets, and free flips paid for by Kalos.",
    Fees: "What players lose to the house: stakes minus winnings and refunds, on NFT Fate, and on coin flip and dice since 2026-12-18. Negative when players win more than they lose. Excludes free flips paid for by Kalos.",
    UserFees: "What players lose to the house on NFT Fate, coin flip and dice, after their winnings and refunds.",
    Revenue: `All net player losses, kept by Kalos in its revenue splitter, the Fate safety reserve and the Fate bankroll. ${REFERRAL_EXCLUSION}`,
    ProtocolRevenue: `All net player losses on NFT Fate, coin flip and dice, kept by Kalos. ${REFERRAL_EXCLUSION}`,
    SupplySideRevenue: "Zero, as the Kalos founder wallet is the only depositor in the Fate bankroll.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.NFT_FATE]: "Stakes of lost NFT Fate attempts, minus what the house paid above the stake to buy the NFT on won attempts.",
      [LABELS.GAMES]: "Coin flip and dice stakes, minus winnings and refunds paid to players.",
    },
    UserFees: {
      [LABELS.NFT_FATE]: "What players lost on NFT Fate, minus what the house paid above the stake to buy the NFTs they won.",
      [LABELS.GAMES]: "What players staked on coin flip and dice, minus their winnings and refunds.",
    },
    Revenue: {
      [LABELS.NFT_FATE]: "Net NFT Fate player losses, kept in the Fate bankroll.",
      [LABELS.GAMES_TO_KALOS]: "0.5% of every coin flip and dice stake, sent to the Kalos revenue splitter.",
      [LABELS.GAMES_TO_SAFETY_RESERVE]: "0.5% of every coin flip and dice stake, sent to the Fate safety reserve that backs the bankroll.",
      [LABELS.GAMES_TO_BANKROLL]: "Coin flip and dice stakes left after both 0.5% fees, winnings and refunds, kept in the Fate bankroll.",
    },
    ProtocolRevenue: {
      [LABELS.NFT_FATE]: "Net NFT Fate player losses, kept in the Kalos-funded Fate bankroll.",
      [LABELS.GAMES_TO_KALOS]: "0.5% of every coin flip and dice stake, sent to the Kalos revenue splitter.",
      [LABELS.GAMES_TO_SAFETY_RESERVE]: "0.5% of every coin flip and dice stake, sent to the Fate safety reserve that backs the bankroll.",
      [LABELS.GAMES_TO_BANKROLL]: "Coin flip and dice stakes left after both 0.5% fees, winnings and refunds, kept in the Kalos-funded Fate bankroll.",
    },
  },
};

export default adapter;
