import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

/**
 * InoVaults - code-guessing game on Cronos by Kcalb Ltd.
 * https://inovaults.com
 *
 * Each vault holds a VVS V3 concentrated-liquidity position as its prize and a
 * secret code. A player buys a try on one code; every wrong try eliminates that
 * code and raises the vault. The game charges a flat fee on each try, on top of
 * the amount that goes into the vault.
 *
 * VaultGame is the only contract that prices and books a try.
 * https://explorer.cronos.org/address/0x750dfb2ee21e9ceb361fdb7bae2c74ad8d427a51
 */
const VAULT_GAME = "0x750dfb2ee21e9ceb361fdb7bae2c74ad8d427a51";

/**
 * Every amount the game emits is a USDC-denominated accounting value (6 decimals).
 * A player may settle a try in INO, XTC, CANDY, CRO or USDC - PaidWithToken records
 * the token actually spent - but the game books the try, the vault and the fee at
 * their USDC value, so USDC is the unit these amounts are denominated in.
 */
const USDC = "0x3D7F2C478aAfdB65542BCB44bCeeC05849999d2D";

const TRY_PLAYED =
  "event TryPlayed(uint64 indexed vaultId, uint64 indexed seq, address indexed player, uint32 code, uint256 priceUsdc, uint256 feeUsdc, uint256 vaultBeforeUsdc, uint32 codesLeftAfter, bytes32 chain, uint8 payKind)";

const PRIZE_CLAIMED =
  "event PrizeClaimed(uint64 indexed vaultId, address indexed winner, uint256 prizeUsdc, uint256 claimFeeUsdc, uint256 netUsdc)";

const SHARE_CLAIMED =
  "event ShareClaimed(uint64 indexed vaultId, address indexed player, uint256 grossUsdc, uint256 feeUsdc)";

const METRIC = {
  TRY_FEES: "Try Fees",
  PRIZE_CLAIM_FEES: "Prize Claim Fees",
  REWARD_SHARE_FEES: "Reward Share Claim Fees",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  const [tries, prizeClaims, shareClaims] = await Promise.all([
    options.getLogs({ target: VAULT_GAME, eventAbi: TRY_PLAYED }),
    options.getLogs({ target: VAULT_GAME, eventAbi: PRIZE_CLAIMED }),
    options.getLogs({ target: VAULT_GAME, eventAbi: SHARE_CLAIMED }),
  ]);

  /**
   * feeUsdc is the game's cut of a try. The rest of priceUsdc goes into the vault
   * and is paid out to the winner or refunded to the players, so it is neither fees
   * nor supply-side revenue - it stays with the players.
   */
  for (const { feeUsdc } of tries) dailyFees.add(USDC, feeUsdc, METRIC.TRY_FEES);

  // claimFeeUsdc is withheld from the prize when a winner claims it: netUsdc = prizeUsdc - claimFeeUsdc.
  for (const { claimFeeUsdc } of prizeClaims) dailyFees.add(USDC, claimFeeUsdc, METRIC.PRIZE_CLAIM_FEES);

  /**
   * feeUsdc is withheld when a player claims their share of the trading fees the
   * vault's VVS position earned. Those trading fees are VVS's, earned by the
   * position, so only the game's cut of the claim is counted here.
   */
  for (const { feeUsdc } of shareClaims) dailyFees.add(USDC, feeUsdc, METRIC.REWARD_SHARE_FEES);

  /**
   * The three fees are collected by the game and routed to TicketRevenue
   * (0x26b61f5395cd6e138c47c494829aa95d7d45c68c). No published revenue split sends
   * any part of them to a third party, so all of it is the protocol's.
   */
  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
    dailySupplySideRevenue: 0,
  };
};

const methodology = {
  Fees: "The fee charged on each code tried, plus the fee withheld when a winner claims a vault and when a player claims their share of the trading fees the vault's position earned. The part of a try that funds the vault itself is paid out to players and is not counted.",
  UserFees: "Players pay every fee: a fee on each try, and a fee withheld from a prize or reward-share claim.",
  Revenue: "InoVaults keeps all three fees; no part is shared with a third party.",
  ProtocolRevenue: "All fees are routed to the InoVaults TicketRevenue contract.",
  SupplySideRevenue: "No supply side: the vault prizes are funded by the players' own tries and paid back to players, and no liquidity provider, integrator or referrer takes a cut of the fees.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRY_FEES]: "The flat fee the game charges on each code tried, on top of the amount that funds the vault.",
    [METRIC.PRIZE_CLAIM_FEES]: "The fee withheld from a vault prize when its winner claims it.",
    [METRIC.REWARD_SHARE_FEES]: "The fee withheld when a player claims their share of the trading fees the vault's VVS position earned.",
  },
  UserFees: {
    [METRIC.TRY_FEES]: "Paid by the player on each code tried.",
    [METRIC.PRIZE_CLAIM_FEES]: "Paid by the winner out of the prize.",
    [METRIC.REWARD_SHARE_FEES]: "Paid by the player out of their reward share.",
  },
  Revenue: {
    [METRIC.TRY_FEES]: "Kept by InoVaults.",
    [METRIC.PRIZE_CLAIM_FEES]: "Kept by InoVaults.",
    [METRIC.REWARD_SHARE_FEES]: "Kept by InoVaults.",
  },
  ProtocolRevenue: {
    [METRIC.TRY_FEES]: "Routed to the TicketRevenue contract.",
    [METRIC.PRIZE_CLAIM_FEES]: "Routed to the TicketRevenue contract.",
    [METRIC.REWARD_SHARE_FEES]: "Routed to the TicketRevenue contract.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.CRONOS],
  start: "2026-11-02", // first vault activated, 2026-11-02 12:02 UTC
  methodology,
  breakdownMethodology,
};

export default adapter;
