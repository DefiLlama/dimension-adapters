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
 * (0x26b61f5395cd6e138c47c494829aa95d7d45c68c). feeUsdc goes to that same contract.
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

/**
 * Everything that reaches NftTicketRevenue stays inside the protocol. Reading the
 * contract gives its four destinations, and none of them is a third party supplying
 * capital to the game:
 *   liquidityRecipient() - the wallet holding the protocol's own liquidity positions
 *   staking()  0x7396c304bc7ba6b169f8ac230c9e63da8b77fd15, the XTC vault that pays
 *              staking rewards in the group's own token
 *   SAFE()     0x64e74b8d3aa97aa1ed5ee05fc46fc9d7ad4518e6, the company safe
 *   GAS_TANK() 0xca425923cfec9c65764a504e4c1781e1dd8149db, which pays the game's gas
 * What players win is paid out of the 90% that funds the vault, and that 90% is never
 * counted as a fee here, so the game has no supply-side cost and revenue equals fees.
 * The contract exposes no share getter, so the split between those four destinations
 * cannot be read; revenue is therefore not split further into protocol and holders
 * revenue, rather than guessed.
 */
const METRIC = {
  TRY_FEES: "Try Fees",
  TICKET_SHARE: "Ticket Revenue Share",
  TRY_FEES_DEST: "Try Fees To Protocol",
  TICKET_SHARE_DEST: "Ticket Revenue Share To Protocol",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const tries = await options.getLogs({ target: VAULT_GAME, eventAbi: TRY_PLAYED });

  for (const { priceUsdc, feeUsdc } of tries) {
    const share = (BigInt(priceUsdc) * TICKET_REVENUE_BPS) / BPS;

    // feeUsdc is the game's own fee, stated to the player before they confirm.
    dailyFees.add(USDC, feeUsdc, METRIC.TRY_FEES);
    dailyFees.add(USDC, share, METRIC.TICKET_SHARE);

    dailyRevenue.add(USDC, feeUsdc, METRIC.TRY_FEES_DEST);
    dailyRevenue.add(USDC, share, METRIC.TICKET_SHARE_DEST);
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
    dailySupplySideRevenue: 0,
  };
};

const methodology = {
  Fees: "Everything a try pays that does not end up in the prize: the fee charged on each code tried, plus the tenth of the try price that InoVaults routes to its ticket revenue contract. The nine tenths that fund the vault are paid out to players and are not counted, and no fee is counted on claiming a prize or a reward share because the rewards contract does not report one.",
  UserFees: "Players pay both the fee and the ticket revenue share inside the price of every code they try.",
  Revenue: "The fee charged on each code tried and the tenth of the try price that leaves the vault, both of which InoVaults keeps: they reach only wallets and contracts the protocol controls, which fund its own liquidity, its staking rewards, its operating gas and its company account.",
  SupplySideRevenue: "None. Players are paid out of the nine tenths of each try price that funds the vault, and that share is never counted as a fee, so nothing is owed to a supplier out of what the game charges.",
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
    [METRIC.TRY_FEES_DEST]: "The fee on each code tried, kept by InoVaults.",
    [METRIC.TICKET_SHARE_DEST]: "The tenth of each try price that leaves the vault, kept by InoVaults.",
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
