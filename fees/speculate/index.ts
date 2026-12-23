import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getSolanaReceived } from "../../helpers/token";

// Relay addresses, matched to Relay request records of the house's own bridges
const RELAY_SOLVER = "0xf70da97812cb96acdf810712aa562db8dfa3dbef"; // EVM solver: pays out bridged funds
const RELAY_SOLANA_VAULT = "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ"; // Solana deposit vault
const NOT_PLAYERS = [
  "0xe0257b399dbc92a8a41dc386cdc536077651504c", // team funding wallet
  "0x4cd00e387622c35bddb9b4c962c136462338bc31", // Relay deposit receiver (EVM)
  "0x0729e2a4716d9f7dd17858d5d504426d228697f7", // Relay same-chain swap entry on Elysium
  "0x9ec63822d4bbadd0f52af2d796189596e03009dd", // house mirror NFT minter / exit relayer
];

export const chainConfig: Record<string, { start: string; usdc: string; wallets: string[] }> = {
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

// Beezie claw pool wallets (also in dexs/beezie.ts)
const BEEZIE = ["HxC3wwuMLgb44g8H2g2hYDDNdrWxtyuFiT9TNqUwHR82", "5JBxgSMDiuzFviPvmhScxo8FbJgTkWS6PDy77qsDNmeQ"];

const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (a: string) => "0x" + a.slice(2).padStart(64, "0");

const SALES = "Pack And Spin Sales";
const PAYOUTS = "Player Payouts";
const CARDS = "Card Purchases From Beezie";

export const fetchEvm = async (options: FetchOptions) => {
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
    if (from === RELAY_SOLVER) {
      // offsets the custody -> Relay deposit subtracted on Solana
      dailyFees.add(usdc, log.value, PAYOUTS);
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
  const { usdc, wallets: [custody] } = chainConfig[options.chain];
  const query = { options, mints: [usdc] };
  const [paidToBeezie, paidByBeezie, sentToRelay] = await Promise.all([
    getSolanaReceived({ ...query, targets: BEEZIE, fromAddress: custody }),
    getSolanaReceived({ ...query, target: custody, fromAddresses: BEEZIE }),
    getSolanaReceived({ ...query, target: RELAY_SOLANA_VAULT, fromAddress: custody }),
  ]);

  const dailyFees = options.createBalances();
  dailyFees.subtract(sentToRelay, PAYOUTS);

  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addBalances(paidToBeezie, CARDS);
  dailySupplySideRevenue.subtract(paidByBeezie, CARDS);

  const dailyRevenue = dailyFees.clone();
  dailyRevenue.subtract(paidToBeezie, CARDS);
  dailyRevenue.addBalances(paidByBeezie, CARDS);

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const fetch = (options: FetchOptions) => (options.chain === CHAIN.SOLANA ? fetchSolana : fetchEvm)(options);

const SALES_NET =
  "USDC players pay for card packs, paid spins and shipping on claimed cards, net of USDC paid back to them as card sell-backs, refunds, spin cash prizes, cash rewards and referral commissions. Team funding and the house's own transfers between its wallets are excluded.";
const SALES_NET_OF_CARDS =
  "USDC players pay for card packs, paid spins and shipping on claimed cards, net of USDC paid back to them (card sell-backs, refunds, spin cash prizes, cash rewards, referral commissions) and of the net USDC paid to Beezie for the cards. Gas, bridge fees and rewards paid in HYPE are not deducted.";
const CARDS_NET =
  "USDC paid to Beezie for the card packs the house opens on Solana, net of USDC Beezie pays back when a card is swapped.";

const SALES_TEXT =
  "USDC players pay for card packs, paid spins and shipping on claimed cards, on Elysium and through card payments settled in USDC on Base.";
const PAYOUTS_TEXT =
  "USDC paid back to players as card sell-backs, refunds, spin cash prizes, cash rewards and referral commissions, including sell-backs paid from the Solana custody wallet through Relay (subtracted).";
const salesAndPayouts = { [SALES]: SALES_TEXT, [PAYOUTS]: PAYOUTS_TEXT };
const salesPayoutsAndCards = { ...salesAndPayouts, [CARDS]: `${CARDS_NET} Subtracted.` };

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // payouts and card costs can exceed sales in a window, and Solana carries only deductions
  allowNegativeValue: true,
  doublecounted: true, // packs are Beezie claw plays, already in Beezie's volume
  dependencies: [Dependencies.ALLIUM],
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: "USDC players pay for card packs, paid spins and shipping on claimed cards, on Elysium and through card payments settled in USDC on Base.",
    Fees: SALES_NET,
    UserFees: SALES_NET,
    SupplySideRevenue: CARDS_NET,
    Revenue: SALES_NET_OF_CARDS,
    ProtocolRevenue: `${SALES_NET_OF_CARDS} All of it is kept by the Speculate treasury.`,
  },
  breakdownMethodology: {
    Fees: salesAndPayouts,
    UserFees: salesAndPayouts,
    SupplySideRevenue: { [CARDS]: CARDS_NET },
    Revenue: salesPayoutsAndCards,
    ProtocolRevenue: salesPayoutsAndCards,
  },
};

export default adapter;
