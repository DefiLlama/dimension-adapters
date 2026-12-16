// Speculate (https://www.speculate.today) - card pack gacha and daily spin on Elysium.
//
// Players hold their own USDC on Elysium. A pack or a paid spin is bought with a Permit2 transfer
// of USDC from the player to the treasury (card payments settle in USDC on Base instead). The
// treasury pays players back in USDC when they sell a pulled card back, on refunds and as cash
// rewards; the spin prize wallet pays spin cash prizes.
//
// The cards come from Beezie claw machines on Solana: the custody wallet pays Beezie for every pack
// and Beezie pays custody when a card is swapped back. That net is the cost of the cards and is
// reported as supply side revenue, so Revenue is what the house keeps after it.
//
// Everything is read from USDC transfers of the wallets below. Team funding is not counted, and
// neither are float moves between the house's own wallets through Relay, with one exception: a
// sell-back can be paid straight from the Solana custody wallet through Relay (when the treasury is
// short). On Solana that is indistinguishable from custody sending float back to the treasury, so
// every custody -> Relay transfer is subtracted as a payout on Solana, and what Relay's solver
// delivers to a house wallet on Elysium is added back there.

import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSolanaReceived } from "../../helpers/token";

const RELAY_SOLVER = "0xf70da97812cb96acdf810712aa562db8dfa3dbef";
// Counterparties of a house wallet that are not players
const NOT_PLAYERS = [
  "0xe0257b399dbc92a8a41dc386cdc536077651504c", // team funding wallet
  "0x4cd00e387622c35bddb9b4c962c136462338bc31", // Relay deposit receiver
  "0x0729e2a4716d9f7dd17858d5d504426d228697f7", // Relay same-chain swap entry
  "0x9ec63822d4bbadd0f52af2d796189596e03009dd", // mirror minter / exit relayer
];

const evmConfig: Record<string, { usdc: string; wallets: string[]; start: string }> = {
  [CHAIN.ELYSIUM]: {
    usdc: "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65",
    wallets: [
      "0xf0e97ad8501d6ccc063693a1c4c98fd2bb50a691", // treasury
      "0x1833c9e2b557bb839cbfb85b0f7874517c2952f4", // spin cash prizes
    ],
    start: "2026-11-08",
  },
  [CHAIN.BASE]: {
    usdc: ADDRESSES.base.USDC,
    wallets: ["0x960193d44f85bcf8da57386a989df6c8a9793035"], // card payments
    start: "2026-11-29",
  },
};

const SOLANA_USDC = ADDRESSES.solana.USDC;
const CUSTODY = "72e4YKH5WWpGu9rzxn6LcjctifKWhNosXGjYETDZuuX7";
const BEEZIE = ["HxC3wwuMLgb44g8H2g2hYDDNdrWxtyuFiT9TNqUwHR82", "5JBxgSMDiuzFviPvmhScxo8FbJgTkWS6PDy77qsDNmeQ"];
const RELAY_SOLANA_VAULT = "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ";

const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (a: string) => "0x" + a.slice(2).padStart(64, "0");

const SALES = "Pack And Spin Sales";
const PAYOUTS = "Payouts To Players";
const BRIDGED = "Payouts Bridged From Solana";
const CARDS = "Card Purchases From Beezie";

const fetchEvm = async (options: FetchOptions) => {
  const { usdc, wallets } = evmConfig[options.chain];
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
    // custody -> Relay was subtracted on Solana; the part that lands in a house wallet was no payout
    if (from === RELAY_SOLVER) {
      dailyFees.add(usdc, log.value, BRIDGED);
      continue;
    }
    dailyVolume.add(usdc, log.value);
    dailyFees.add(usdc, log.value, SALES);
  }
  for (const log of sent.flat()) {
    const to = String(log.to).toLowerCase();
    if (skip.has(to) || to === RELAY_SOLVER) continue;
    dailyFees.subtractToken(usdc, log.value, PAYOUTS);
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const fetchSolana = async (options: FetchOptions) => {
  const usdc = { options, mints: [SOLANA_USDC] };
  const [paid, credited, bridged] = await Promise.all([
    getSolanaReceived({ ...usdc, targets: BEEZIE, fromAddress: CUSTODY }),
    getSolanaReceived({ ...usdc, target: CUSTODY, fromAddresses: BEEZIE }),
    getSolanaReceived({ ...usdc, target: RELAY_SOLANA_VAULT, fromAddress: CUSTODY }),
  ]);

  const dailyFees = options.createBalances();
  dailyFees.subtract(bridged, PAYOUTS);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addBalances(paid, CARDS);
  dailySupplySideRevenue.subtract(credited, CARDS);

  const dailyRevenue = dailyFees.clone();
  dailyRevenue.subtract(paid, CARDS);
  dailyRevenue.addBalances(credited, CARDS);

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const feesBreakdown = {
  [SALES]: "USDC players send to the treasury on Elysium to buy card packs and paid spins (and shipping fees on claimed cards), plus card payments settled in USDC on Base.",
  [PAYOUTS]: "USDC the treasury and the spin prize wallet send to players: card sell-backs, refunds, spin cash prizes and cash rewards; subtracted. On Solana: USDC the custody wallet sends to Relay, which is a sell-back bridged to the player or float returning to the treasury.",
  [BRIDGED]: "USDC Relay's solver delivers to a house wallet on Elysium: float that left Solana custody and was subtracted there as a payout, added back.",
};
const cardsBreakdown = {
  [CARDS]: "USDC the Solana custody wallet pays Beezie for the packs it opens, net of USDC Beezie pays custody when a card is swapped back.",
};
const revenueBreakdown = { ...feesBreakdown, [CARDS]: cardsBreakdown[CARDS] + " Subtracted." };

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // payouts and card costs can exceed sales in a window
  dependencies: [Dependencies.ALLIUM],
  adapter: {
    [CHAIN.ELYSIUM]: { fetch: fetchEvm, start: evmConfig[CHAIN.ELYSIUM].start },
    [CHAIN.BASE]: { fetch: fetchEvm, start: evmConfig[CHAIN.BASE].start },
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: "2026-11-08" },
  },
  methodology: {
    Volume: "USDC players spend on card packs and paid spins.",
    Fees: "Volume net of all USDC paid back to players (card sell-backs, refunds, spin cash prizes, cash rewards).",
    UserFees: "Same as Fees: what players pay net of what they are paid back.",
    SupplySideRevenue: "What the card supplier keeps: USDC paid to Beezie for packs, net of USDC Beezie pays back on swapped cards.",
    Revenue: "Fees less the net cost of the cards. Gas, bridge fees and rewards paid in HYPE are not deducted.",
    ProtocolRevenue: "All revenue goes to the Speculate treasury.",
  },
  breakdownMethodology: {
    Fees: feesBreakdown,
    UserFees: feesBreakdown,
    SupplySideRevenue: cardsBreakdown,
    Revenue: revenueBreakdown,
    ProtocolRevenue: revenueBreakdown,
  },
};

export default adapter;
