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
 * A player may settle a try in INO, XTC, CANDY, CRO or USDC - payKind records the
 * kind of settlement - but the game books the try, the vault and the fee at their
 * USDC value, so USDC is the unit these amounts are denominated in.
 */
const USDC = "0x3D7F2C478aAfdB65542BCB44bCeeC05849999d2D";

const TRY_PLAYED =
  "event TryPlayed(uint64 indexed vaultId, uint64 indexed seq, address indexed player, uint32 code, uint256 priceUsdc, uint256 feeUsdc, uint256 vaultBeforeUsdc, uint32 codesLeftAfter, bytes32 chain, uint8 payKind)";

const METRIC = {
  TRY_FEES: "Try Fees",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  const tries = await options.getLogs({ target: VAULT_GAME, eventAbi: TRY_PLAYED });

  /**
   * feeUsdc is the game's cut of a try. The rest of priceUsdc goes into the vault
   * and is paid out to the winner or refunded to the players, so it is neither fees
   * nor supply-side revenue - it stays with the players.
   */
  for (const { feeUsdc } of tries) dailyFees.add(USDC, feeUsdc, METRIC.TRY_FEES);

  /**
   * Not counted, because it cannot be read: prizes and reward shares are settled by
   * a separate rewards contract (0x0F7AA5b029d86596f44875F98EfD9713F9C377B4), whose
   * RewardClaimed(uint64,address,address,uint256) event carries the amount delivered
   * and no fee field, and VaultGame emits nothing on those transactions. Example
   * claim: 0x9a8d330f35cb30b098d61f23f9d42eb8654649bb27ac1bcbaaf649c48154bcbf.
   * If a fee on claims becomes readable on-chain it belongs here as its own label.
   *
   * The try fees are collected by the game and routed to TicketRevenue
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
  Fees: "The fee charged on each code a player tries. The part of a try that funds the vault itself is paid out to players and is not counted, and no fee is counted on claiming a prize or a reward share because the rewards contract does not report one.",
  UserFees: "Players pay the fee on every code they try.",
  Revenue: "InoVaults keeps the whole try fee; no part is shared with a third party.",
  ProtocolRevenue: "The whole try fee is routed to the InoVaults TicketRevenue contract.",
  SupplySideRevenue: "No supply side: the vault prizes are funded by the players' own tries and paid back to players, and no liquidity provider, integrator or referrer takes a cut of the fee.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRY_FEES]: "The flat fee the game charges on each code tried, on top of the amount that funds the vault.",
  },
  UserFees: {
    [METRIC.TRY_FEES]: "Paid by the player on each code tried.",
  },
  Revenue: {
    [METRIC.TRY_FEES]: "Kept by InoVaults.",
  },
  ProtocolRevenue: {
    [METRIC.TRY_FEES]: "Routed to the TicketRevenue contract.",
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
