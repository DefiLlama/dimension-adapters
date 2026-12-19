import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

/**
 * InoVaults - code-guessing game on Cronos by Kcalb Ltd.
 * https://inovaults.com
 *
 * Each vault holds a VVS V3 concentrated-liquidity position as its prize and a
 * secret code. A player buys a try on one code; every wrong try eliminates that
 * code and raises the vault. The game charges a flat fee on each try, on top of
 * the try price, and keeps a tenth of that price back from the vault.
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

/**
 * A try pays priceUsdc into the vault plus feeUsdc on top. Of priceUsdc, 90% reaches
 * the prize vault (80% this vault and 10% the next ones, per InoVaults' published
 * rules) and 10% goes to the NftTicketRevenue contract
 * (0x26b61f5395cd6e138c47c494829aa95d7d45c68c), which the protocol's own transparency
 * page describes as distributing "liquidity, staking rewards, company revenue and
 * operating gas". feeUsdc goes to that same contract.
 *
 * Checked against the USDC that actually leaves VaultGame on three purchases at two
 * price tiers; each matches feeUsdc + 10% of priceUsdc to the cent:
 *   4 tries at 2.80: 10.08 to the prize vault, 1.84 to ticket revenue
 *   0xc4a2f55f916ecda12509089758d2e79c7a9ce845ddc9bedb0a26371bc49b5257
 *   1 try  at 2.80:  2.52 to the prize vault, 0.46 to ticket revenue
 *   0x1c7e48e7e8d8d2f1fd60fce770c2fd6694524438f10b33440f369f002a37a446
 *   1 try  at 2.00:  1.80 to the prize vault, 0.38 to ticket revenue
 *   0x95890887f9bcc673c8055fc18f81f4fd78403fbcc556a2fd186c94cbc596c165
 */
const TICKET_REVENUE_BPS = 1000n;
const BPS = 10000n;

const METRIC = {
  TRY_FEES: "Try Fees",
  TICKET_SHARE: "Ticket Revenue Share",
  TICKET_SHARE_DEST: "Ticket Revenue Share To Liquidity, Staking And Operations",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const tries = await options.getLogs({ target: VAULT_GAME, eventAbi: TRY_PLAYED });

  for (const { priceUsdc, feeUsdc } of tries) {
    const share = (BigInt(priceUsdc) * TICKET_REVENUE_BPS) / BPS;

    dailyFees.add(USDC, feeUsdc, METRIC.TRY_FEES);
    dailyFees.add(USDC, share, METRIC.TICKET_SHARE);

    // feeUsdc is the game's own fee, stated to the player before they confirm.
    dailyRevenue.add(USDC, feeUsdc, METRIC.TRY_FEES);

    /**
     * The 10% share is mixed: part of it is company revenue, part funds liquidity and
     * staking rewards that flow back to players. NftTicketRevenue splits it through
     * swap routes and wallets with nothing in its events tying a payout back to a try,
     * so the split cannot be derived. It is reported as supply side rather than
     * counted as revenue the protocol may not keep; when the split becomes readable,
     * the company-revenue part moves to dailyRevenue.
     */
    dailySupplySideRevenue.add(USDC, share, METRIC.TICKET_SHARE_DEST);
  }

  /**
   * Not counted, because it cannot be read: prizes and reward shares are settled by
   * a separate rewards contract (0x0F7AA5b029d86596f44875F98EfD9713F9C377B4), whose
   * RewardClaimed(uint64,address,address,uint256) event carries the amount delivered
   * and no fee field, and VaultGame emits nothing on those transactions. Example
   * claim: 0x9a8d330f35cb30b098d61f23f9d42eb8654649bb27ac1bcbaaf649c48154bcbf.
   * If a fee on claims becomes readable on-chain it belongs here as its own label.
   */
  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Everything a try pays that does not end up in the prize: the fee charged on each code tried, plus the tenth of the try price that InoVaults routes to its ticket revenue contract. The nine tenths that fund the vault are paid out to players and are not counted, and no fee is counted on claiming a prize or a reward share because the rewards contract does not report one.",
  UserFees: "Players pay both the fee and the ticket revenue share inside the price of every code they try.",
  Revenue: "The fee charged on each code tried, which InoVaults keeps in full. The ticket revenue share is not counted here because part of it funds liquidity and staking rewards that go back to players.",
  ProtocolRevenue: "The fee charged on each code tried, routed to the InoVaults ticket revenue contract.",
  SupplySideRevenue: "The tenth of each try price that funds liquidity and staking rewards. The protocol also draws its operating costs from this share, so this figure is the upper bound of what reaches players; the split is not reported on-chain.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRY_FEES]: "The flat fee the game charges on each code tried, on top of the amount that funds the vault.",
    [METRIC.TICKET_SHARE]: "The tenth of each try price that leaves the vault for the ticket revenue contract.",
  },
  UserFees: {
    [METRIC.TRY_FEES]: "Paid by the player on each code tried.",
    [METRIC.TICKET_SHARE]: "Paid by the player inside the try price.",
  },
  Revenue: {
    [METRIC.TRY_FEES]: "Kept by InoVaults.",
  },
  ProtocolRevenue: {
    [METRIC.TRY_FEES]: "Routed to the ticket revenue contract.",
  },
  SupplySideRevenue: {
    [METRIC.TICKET_SHARE_DEST]: "Funds liquidity and staking rewards, and the protocol's operating costs, in a split the contracts do not report.",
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
