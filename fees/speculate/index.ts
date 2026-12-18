// Speculate (https://www.speculate.today) - card pack gacha and daily spin on Elysium.
//
// Players hold their own USDC on Elysium. A pack or a paid spin is bought with a Permit2 transfer
// of USDC from the player to the treasury (card payments settle in USDC on Base instead). The
// treasury pays players back in USDC when they sell a pulled card back, on refunds and as cash
// rewards; the spin prize wallet pays spin cash prizes.
//
// Fees follow the card buyback pattern (fees/AGENTS.md, "Buybacks and the TCG pattern"): payouts to
// players are subtracted from fees directly, under the sales label, so no negative row is emitted.
//
// The cards come from Beezie claw machines on Solana: the custody wallet pays Beezie for every pack
// and Beezie pays custody when a card is swapped back. That net is the cost of the cards and is
// reported as supply side revenue, so Revenue is what the house keeps after it.
//
// Everything is read from USDC transfers of the wallets below; the contracts emit no priced
// purchase event, so any USDC a non-house address sends to a house wallet counts as a sale.
// Team funding is not counted, and neither are float moves between the house's own wallets through
// Relay, with one exception: a sell-back can be paid straight from the Solana custody wallet through
// Relay (when the treasury is short). On Solana that is indistinguishable from custody sending float
// back to the treasury, so every custody -> Relay transfer is subtracted as a payout on Solana, and
// what Relay's solver delivers to a house wallet on Elysium is added back there. Relay delivers
// about a minute after the deposit: a float move that straddles an hour boundary lowers one hour
// and raises the next by the same amount. The sum over both is exact.

import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSolanaReceived } from "../../helpers/token";

// Relay (https://relay.link) addresses, matched to Relay request records of the house's own bridges
const RELAY_SOLVER = "0xf70da97812cb96acdf810712aa562db8dfa3dbef"; // EVM solver: pays out bridged funds
const RELAY_SOLANA_VAULT = "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ"; // Solana deposit vault
// Counterparties of a house wallet that are not players
const NOT_PLAYERS = [
  "0xe0257b399dbc92a8a41dc386cdc536077651504c", // team funding wallet
  "0x4cd00e387622c35bddb9b4c962c136462338bc31", // Relay deposit receiver (EVM)
  "0x0729e2a4716d9f7dd17858d5d504426d228697f7", // Relay same-chain swap entry on Elysium
  "0x9ec63822d4bbadd0f52af2d796189596e03009dd", // house mirror NFT minter / exit relayer
];

// Speculate's own wallets
const chainConfig: Record<string, { start: string; usdc: string; wallets: string[] }> = {
  [CHAIN.ELYSIUM]: {
    start: "2026-11-08",
    usdc: ADDRESSES.elysium.USDC,
    wallets: [
      "0xf0e97ad8501d6ccc063693a1c4c98fd2bb50a691", // treasury: receives pay-ins, pays sell-backs, refunds and rewards
      "0x1833c9e2b557bb839cbfb85b0f7874517c2952f4", // pays daily spin cash prizes
    ],
  },
  [CHAIN.BASE]: {
    start: "2026-11-29",
    usdc: ADDRESSES.base.USDC,
    wallets: ["0x960193d44f85bcf8da57386a989df6c8a9793035"], // receives card payments
  },
  [CHAIN.SOLANA]: {
    start: "2026-11-08",
    usdc: ADDRESSES.solana.USDC,
    wallets: ["72e4YKH5WWpGu9rzxn6LcjctifKWhNosXGjYETDZuuX7"], // custody: buys the packs from Beezie and holds the cards
  },
};

// Beezie (https://beezie.com) wallets custody pays for claw plays and is paid from on swaps:
// the first until 2026-11-16, the second since 2026-11-17
const BEEZIE = ["HxC3wwuMLgb44g8H2g2hYDDNdrWxtyuFiT9TNqUwHR82", "5JBxgSMDiuzFviPvmhScxo8FbJgTkWS6PDy77qsDNmeQ"];

const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"; // keccak256("Transfer(address,address,uint256)")
const pad = (a: string) => "0x" + a.slice(2).padStart(64, "0");

const SALES = "Pack And Spin Sales";
const CARDS = "Card Purchases From Beezie";

const fetchEvm = async (options: FetchOptions) => {
  const { usdc, wallets } = chainConfig[options.chain];
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const skip = new Set([...wallets, ...NOT_PLAYERS]);

  const [received, sent] = await Promise.all([
    Promise.all(wallets.map((w) => options.getLogs({ target: usdc, eventAbi: TRANSFER, topics: [TRANSFER_TOPIC, null as any, pad(w)] }))),
    Promise.all(wallets.map((w) => options.getLogs({ target: usdc, eventAbi: TRANSFER, topics: [TRANSFER_TOPIC, pad(w)] }))),
  ]);

  for (const log of received.flat()) {
    const from = String(log.from).toLowerCase();
    if (skip.has(from)) continue;
    // from Relay's solver: custody float, already subtracted on Solana as a payout, so added back; not a sale
    if (from !== RELAY_SOLVER) dailyVolume.add(usdc, log.value);
    dailyFees.add(usdc, log.value, SALES);
  }
  for (const log of sent.flat()) {
    const to = String(log.to).toLowerCase();
    if (skip.has(to) || to === RELAY_SOLVER) continue;
    dailyFees.subtractToken(usdc, log.value, SALES); // payout to a player
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const fetchSolana = async (options: FetchOptions) => {
  const { usdc, wallets: [custody] } = chainConfig[options.chain];
  const query = { options, mints: [usdc] };
  const [paid, credited, bridged] = await Promise.all([
    getSolanaReceived({ ...query, targets: BEEZIE, fromAddress: custody }),
    getSolanaReceived({ ...query, target: custody, fromAddresses: BEEZIE }),
    getSolanaReceived({ ...query, target: RELAY_SOLANA_VAULT, fromAddress: custody }),
  ]);

  // no sales on Solana: only sell-backs bridged to players, so fees here are zero or negative
  const dailyFees = options.createBalances();
  dailyFees.subtract(bridged, SALES);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addBalances(paid, CARDS);
  dailySupplySideRevenue.subtract(credited, CARDS);

  const dailyRevenue = dailyFees.clone();
  dailyRevenue.subtract(paid, SALES);
  dailyRevenue.addBalances(credited, SALES);

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const fetch = (options: FetchOptions) => (options.chain === CHAIN.SOLANA ? fetchSolana : fetchEvm)(options);

const salesNet =
  "USDC sent by players to the treasury on Elysium for card packs and paid spins (and shipping fees on claimed cards) and card payments settled in USDC on Base, net of USDC paid back to players: card sell-backs, refunds, spin cash prizes and cash rewards from the treasury and the spin prize wallet, and sell-backs bridged from the Solana custody wallet through Relay.";
const salesNetOfCards = salesNet + " Revenue also nets the USDC paid to Beezie for the cards (see SupplySideRevenue).";

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // payouts and card costs can exceed sales in a window, and Solana carries only deductions
  allowNegativeValue: true,
  dependencies: [Dependencies.ALLIUM],
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: "USDC players send to the house wallets for card packs and paid spins.",
    Fees: "Volume net of all USDC paid back to players (card sell-backs, refunds, spin cash prizes, cash rewards).",
    UserFees: "USDC players pay for card packs, paid spins and card payments, net of USDC paid back to them (card sell-backs, refunds, spin cash prizes, cash rewards).",
    SupplySideRevenue: "What the card supplier keeps: USDC paid to Beezie for packs, net of USDC Beezie pays back on swapped cards.",
    Revenue: "Fees less the net cost of the cards. Gas, bridge fees and rewards paid in HYPE are not deducted.",
    ProtocolRevenue: "Player payments net of payouts and of the net cost of cards bought from Beezie, kept by the Speculate treasury.",
  },
  breakdownMethodology: {
    Fees: { [SALES]: salesNet },
    UserFees: { [SALES]: salesNet },
    SupplySideRevenue: {
      [CARDS]: "USDC the Solana custody wallet pays Beezie for the packs it opens, net of USDC Beezie pays custody when a card is swapped back.",
    },
    Revenue: { [SALES]: salesNetOfCards },
    ProtocolRevenue: { [SALES]: salesNetOfCards },
  },
};

export default adapter;
