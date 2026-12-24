import asyncRetry from "async-retry";
import { EventFragment, Interface } from "ethers";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { sleep } from "../../utils/utils";

// Kalos Fate (https://www.kalos.fun) on Kinetiq Elysium: an NFT chance game against a house bankroll.
// A player picks a KalosMarket listing and pays a stake of payBps of its price for a winBps = payBps - 100 chance to win
// it (EDGE_BPS = 100, a 1% edge). A keeper settles each attempt with a draw: a loss leaves the stake to the house; a win
// makes the house buy the listing on KalosMarket and send the NFT to the player; an attempt that cannot be filled is refunded.
// KalosFateHouse (proxy 0xCA10517731a5D3709b40A76DdF382A647852d6ac, implementation 0xcA1055187544CB05dE2EEceaE1eCf4E2810B96E6)
// holds the native HYPE bankroll, deposited against kFATE shares by approved depositors only.
const FATE_HOUSE = '0xCA10517731a5D3709b40A76DdF382A647852d6ac';
const FATE_START = '2026-11-09'; // first attempt entered in block 3,311,832

// Coin flip and dice, since 2026-11-25 (first bet placed in block 10,633,079): FateEngine plays against the same
// KalosFateHouse bankroll. A player stakes native HYPE on a win chance of 1% to 95%, and a win pays stake x (1 - edge) /
// chance, rounded down to hundredths (edgeBps = 200, a 2% edge). At bet open the engine sends protocolFeeBps (50, 0.5%) of
// the stake to the Kalos revenue splitter and safetyFeeBps (50, 0.5%) to the Fate safety reserve (BetFees); the reserve's
// only way out is a donation back to the house bankroll. The house takes the rest of the stake and pays the wins.
// Free flips (FateFreeFlips) are paid from a separate budget funded by Kalos and never go through the engine or the house,
// so they are not counted.
const FATE_ENGINE = '0x6aa33A84A5B9A995927ea1D9a5f21aF0b8C1b8dd';
// Coin flip and dice bets before 2026-12-18 are not counted: earlier bets include bets from Kalos's own wallets.
const FATE_GAMES_FROM_BLOCK = 26857707; // the first block of 2026-12-18 00:00:00 UTC
// the first bet placed from that block on (bet ids are sequential): an earlier bet stays out whole, even if it settles later
const FATE_GAMES_FIRST_BET_ID = 1119n;

const AttemptEnteredEvent = 'event AttemptEntered(uint256 indexed attemptId, address indexed buyer, address indexed collection, uint256 tokenId, address seller, uint128 price, uint128 stake, uint16 payBps, uint16 winBps, uint64 listingExpiry, uint64 deadline)';
const AttemptSettledEvent = 'event AttemptSettled(uint256 indexed attemptId, address indexed buyer, uint8 status, uint16 draw, uint8 reason)';
const GET_ATTEMPT = 'function getAttempt(uint256 id) view returns (tuple(address buyer, address collection, address seller, uint256 tokenId, uint128 price, uint128 stake, uint64 listingExpiry, uint64 deadline, uint16 payBps, uint16 winBps, uint16 draw, uint8 status, uint8 refundReason))';
const STATUS_WON = 2;
const STATUS_LOST = 3;

const BetPlacedEvent = 'event BetPlaced(uint256 indexed betId, address indexed player, uint256 stake, uint256 payout, uint16 chanceBps, bool over, address source, bytes32 ref, uint64 readyAt, uint256 vaultBetId)';
const BetFeesEvent = 'event BetFees(uint256 indexed betId, uint256 protocolFee, uint256 safetyFee, bool protocolPaid, bool safetyPaid)';
const BetSettledEvent = 'event BetSettled(uint256 indexed betId, address indexed player, bool won, uint16 roll, uint256 paid)';
const BetRefundedEvent = 'event BetRefunded(uint256 indexed betId, address indexed player, uint256 stake)';
// the four engine events are read with one getLogs (a topic0 OR-list) and parsed here, to keep the calls per window low
const ENGINE_EVENTS = [BetPlacedEvent, BetFeesEvent, BetSettledEvent, BetRefundedEvent];
const ENGINE_TOPICS = ENGINE_EVENTS.map((event) => EventFragment.from(event).topicHash);
const ENGINE_INTERFACE = new Interface(ENGINE_EVENTS);

// Elysium's public RPC answers 429 to bursts: pace and retry each read (as fees/kalos-launch.ts does)
const ELYSIUM_PACE_MS = 300;
const RETRY = { retries: 2, minTimeout: 3000, factor: 1 };
const read = <T>(fn: () => Promise<T>) =>
  asyncRetry(async () => {
    await sleep(ELYSIUM_PACE_MS);
    return fn();
  }, RETRY);
// getLogs can return the same log twice when it splits a busy block range (seen on Elysium by dexs/montra)
const dedupe = (logs: any[]) => {
  const seen = new Set<string>();
  return logs.filter((log) => {
    const logIndex = Number(log.logIndex ?? log.log_index ?? log.index);
    if (!Number.isFinite(logIndex)) throw new Error('kalos-fate: a FateEngine log has no log index');
    const key = `${String(log.transactionHash ?? log.transaction_hash).toLowerCase()}-${logIndex}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const LABEL = 'Fate Gross Gaming Revenue';
const GAMES_LABELS = {
  fees: 'Fate Coin Flip And Dice Gross Gaming Revenue',
  toKalos: 'Fate Coin Flip And Dice Fees To Kalos',
  toSafetyReserve: 'Fate Coin Flip And Dice Fees To Safety Reserve',
  toBankroll: 'Fate Coin Flip And Dice Result To Bankroll',
};

/** Fate stakes in the window, and the house result: NFT Fate attempts settled in the window, coin flip and dice bets */
const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  // volume: stakes paid for attempts entered in the period
  const entered = await read(() => options.getLogs({ target: FATE_HOUSE, eventAbi: AttemptEnteredEvent }));
  for (const attempt of entered) dailyVolume.addGasToken(attempt.stake);

  // house result of attempts settled in the period: + stake for a loss, stake - price for a win (the house pays the
  // listing price for the NFT); refunds return the stake and count 0
  const settled = (await read(() => options.getLogs({ target: FATE_HOUSE, eventAbi: AttemptSettledEvent })))
    .filter((log: any) => Number(log.status) === STATUS_WON || Number(log.status) === STATUS_LOST);
  if (settled.length) {
    const attempts = await read(() => options.toApi.multiCall({ target: FATE_HOUSE, abi: GET_ATTEMPT, calls: settled.map((log: any) => log.attemptId) }));
    settled.forEach((log: any, i: number) => {
      const stake = BigInt(attempts[i].stake);
      const price = BigInt(attempts[i].price);
      const result = Number(log.status) === STATUS_LOST ? stake : stake - price;
      dailyFees.addGasToken(result, LABEL);
      dailyRevenue.addGasToken(result, LABEL);
    });
  }

  // coin flip and dice: stakes of bets placed in the period, minus the wins paid on bets settled in the period and any
  // refunded stakes, each booked when it moves (a bet settles seconds after it is placed, once its drand round is out);
  // a window that ends before 2026-12-18 reads nothing from the engine
  const engineLogs = (await options.getToBlock()) < FATE_GAMES_FROM_BLOCK ? []
    : dedupe(await read(() => options.getLogs({ target: FATE_ENGINE, topics: [ENGINE_TOPICS] as any, onlyArgs: false })));
  if (engineLogs.length) {
    let stakes = 0n;
    let protocolFees = 0n;
    let safetyFees = 0n;
    let paidOut = 0n;
    for (const log of engineLogs) {
      // only logs from the first block of 2026-12-18 on, and only bets placed from then on: all four events carry the
      // bet id, so a bet placed before 2026-12-18 is left out whole
      if (Number(log.blockNumber ?? log.block_number) < FATE_GAMES_FROM_BLOCK) continue;
      const event = ENGINE_INTERFACE.parseLog({ topics: log.topics, data: log.data });
      if (!event || BigInt(event.args.betId) < FATE_GAMES_FIRST_BET_ID) continue;
      if (event.name === 'BetPlaced') stakes += BigInt(event.args.stake);
      else if (event.name === 'BetFees') {
        protocolFees += BigInt(event.args.protocolFee);
        safetyFees += BigInt(event.args.safetyFee);
      } else if (event.name === 'BetSettled') paidOut += BigInt(event.args.paid);
      else if (event.name === 'BetRefunded') paidOut += BigInt(event.args.stake);
    }

    dailyVolume.addGasToken(stakes);
    dailyFees.addGasToken(stakes - paidOut, GAMES_LABELS.fees);
    dailyRevenue.addGasToken(protocolFees, GAMES_LABELS.toKalos);
    dailyRevenue.addGasToken(safetyFees, GAMES_LABELS.toSafetyReserve);
    dailyRevenue.addGasToken(stakes - protocolFees - safetyFees - paidOut, GAMES_LABELS.toBankroll);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue: options.createBalances(),
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // a won attempt pays out the whole listing price for a stake that can be a small part of it, and a won dice bet pays
  // up to 98x its stake (1% chance), so a period with few attempts or bets can end with the players ahead; the house
  // result is then legitimately negative
  allowNegativeValue: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: FATE_START,
  methodology: {
    Volume: 'Stakes paid for Fate attempts entered in the period (AttemptEntered.stake) and for coin flip and dice bets placed in the period (FateEngine BetPlaced.stake), in native HYPE. Coin flip and dice bets are counted from 2026-12-18. Free flips, paid from a separate budget funded by Kalos, are not counted.',
    Fees: 'Gross gaming revenue. NFT Fate: the stakes of lost attempts, less the listing price minus the stake of won attempts (the house buys the NFT for the winner), for attempts settled in the period; refunded attempts count zero. Coin flip and dice: the stakes of bets placed in the period, minus the wins paid on bets settled in the period and any refunded stakes. Negative when players win more than they lose. Free flips are not counted.',
    UserFees: 'Gross gaming revenue: what players lost to the house on NFT Fate, coin flip and dice, net of what winning players received.',
    Revenue: 'All of the gross gaming revenue. Of every coin flip and dice stake, 0.5% goes to the Kalos revenue splitter and 0.5% to the Fate safety reserve, which can only pay it back into the Fate bankroll. The rest of the coin flip and dice result, and all of the NFT Fate result, accrues to the Fate bankroll, which only depositors approved by Kalos can join; today every kFATE share is held by the Kalos founder wallet.',
    ProtocolRevenue: 'All of the gross gaming revenue: the 0.5% coin flip and dice fee paid to the Kalos revenue splitter, the 0.5% fee kept in the Kalos-controlled Fate safety reserve, and the rest kept in the Kalos-controlled Fate bankroll. Bankroll deposits and redemptions are not counted.',
    SupplySideRevenue: 'Zero: there are no outside bankroll depositors.',
  },
  breakdownMethodology: {
    Fees: {
      [LABEL]: 'Stakes of lost Fate attempts minus (price - stake) of won attempts, settled in the period (AttemptSettled + getAttempt).',
      [GAMES_LABELS.fees]: 'Stakes of coin flip and dice bets placed in the period (BetPlaced), minus the wins paid on bets settled in the period (BetSettled.paid) and refunded stakes (BetRefunded).',
    },
    UserFees: {
      [LABEL]: 'Stakes of lost Fate attempts minus (price - stake) of won attempts, settled in the period.',
      [GAMES_LABELS.fees]: 'What players staked on coin flip and dice in the period, minus what winning players were paid and any refunded stakes.',
    },
    Revenue: {
      [LABEL]: 'The house result of settled Fate attempts, kept in the Fate bankroll.',
      [GAMES_LABELS.toKalos]: 'The protocol fee, 0.5% of every coin flip and dice stake, sent by FateEngine to the Kalos revenue splitter at bet open (BetFees.protocolFee).',
      [GAMES_LABELS.toSafetyReserve]: 'The safety fee, 0.5% of every coin flip and dice stake, sent by FateEngine to the Fate safety reserve at bet open (BetFees.safetyFee); the reserve can only pay it back into the Fate bankroll.',
      [GAMES_LABELS.toBankroll]: "The house's own coin flip and dice result: stakes less both fees, minus the wins it paid and any refunded stakes, kept in the Fate bankroll.",
    },
    ProtocolRevenue: {
      [LABEL]: 'The house result of settled Fate attempts, kept in the Fate bankroll.',
      [GAMES_LABELS.toKalos]: 'The protocol fee, 0.5% of every coin flip and dice stake, paid to the Kalos revenue splitter.',
      [GAMES_LABELS.toSafetyReserve]: 'The safety fee, 0.5% of every coin flip and dice stake, kept in the Kalos-controlled Fate safety reserve until it is paid back into the Fate bankroll.',
      [GAMES_LABELS.toBankroll]: "The house's own coin flip and dice result, kept in the Kalos-controlled Fate bankroll.",
    },
  },
};

export default adapter;
