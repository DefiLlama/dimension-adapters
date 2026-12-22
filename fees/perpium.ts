import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// Perpium (https://perpium.xyz) launches coins on third-party launchpads on Elysium. Each coin's share of its trading fees
// is paid to the coin's own wallet and split by a rule set at launch. That split is an offchain ledger with no contract
// emitting it, so it is read from Perpium's public API: one `fee_allocated` event per credit, in the fee asset, by leg.
const API = "https://perpium.xyz/api/v1/tokens";
const PERP = "0x231e303fc99f8ff35fb089c707981e3767d4e6b7"; // Perpium's own token
const COINS_PAGE = 200;
const EVENTS_PAGE = 100;

const FEES = "Coin Trading Fees";
const TO_TREASURY = "Coin Trading Fees To Treasury";
const TO_STAKERS = "Coin Trading Fees To PERP Stakers And Holders";
// Every other leg goes to the coin it came from, not to Perpium.
const SUPPLY_LABELS: Record<string, string> = {
  engine: "Coin Trading Fees To Coin Engines",
  creator: "Coin Trading Fees To Creators",
  liquidity: "Coin Trading Fees To Coin Liquidity",
  staking: "Coin Trading Fees To Coin Stakers And Holders",
  holders: "Coin Trading Fees To Coin Stakers And Holders",
  project_treasury: "Coin Trading Fees To Coin Treasuries",
};

const getData = async (url: string) => {
  const res = await httpGet(url);
  if (!res?.ok) throw new Error(`Perpium: unexpected response from ${url}`);
  return res.data;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const tokens: any[] = [];
  for (let offset = 0; ; offset += COINS_PAGE) {
    const page = (await getData(`${API}?limit=${COINS_PAGE}&offset=${offset}`)).tokens;
    tokens.push(...page);
    if (page.length < COINS_PAGE) break;
  }
  if (!tokens.length) throw new Error("Perpium: no coins returned");

  for (const { id, token_address } of tokens) {
    const isPerp = token_address?.toLowerCase() === PERP;
    // Newest first: page until the window's start is passed.
    for (let offset = 0; ; offset += EVENTS_PAGE) {
      const { events } = await getData(`${API}/${id}/events?kind=fee_allocated&limit=${EVENTS_PAGE}&offset=${offset}`);
      for (const { at, asset, legs } of events) {
        const time = Date.parse(at) / 1000;
        if (time < options.startTimestamp || time >= options.endTimestamp) continue;
        for (const [leg, { amountUnits }] of Object.entries<any>(legs)) {
          if (amountUnits === "0") continue;
          dailyFees.add(asset.address, amountUnits, FEES);
          if (leg === "treasury" || leg === "operations") {
            dailyRevenue.add(asset.address, amountUnits, TO_TREASURY);
            dailyProtocolRevenue.add(asset.address, amountUnits, TO_TREASURY);
          } else if (isPerp && (leg === "staking" || leg === "holders")) {
            dailyRevenue.add(asset.address, amountUnits, TO_STAKERS);
            dailyHoldersRevenue.add(asset.address, amountUnits, TO_STAKERS);
          } else {
            if (!SUPPLY_LABELS[leg]) throw new Error(`Perpium: unknown fee leg ${leg}`);
            dailySupplySideRevenue.add(asset.address, amountUnits, SUPPLY_LABELS[leg]);
          }
        }
      }
      if (!events.length || Date.parse(events[events.length - 1].at) / 1000 < options.startTimestamp) break;
    }
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "The share of trading fees that coins launched through Perpium receive from their launchpads, counted when credited. The launchpads' own share is not included.",
  Revenue: "The part of those fees allocated to Perpium's treasury, and to stakers and holders of PERP.",
  ProtocolRevenue: "The part allocated to Perpium's treasury.",
  HoldersRevenue: "The part of the PERP coin's fees allocated to PERP stakers and holders.",
  SupplySideRevenue: "The part that goes back to each coin: its perp position (engine), creator, liquidity, stakers, holders and own treasury.",
};

const breakdownMethodology = {
  Fees: { [FEES]: "Trading fees credited to the coins' wallets by the launchpads." },
  Revenue: {
    [TO_TREASURY]: "Treasury share of every coin's fees.",
    [TO_STAKERS]: "Staker and holder share of the PERP coin's fees.",
  },
  ProtocolRevenue: { [TO_TREASURY]: "Treasury share of every coin's fees." },
  HoldersRevenue: { [TO_STAKERS]: "Staker and holder share of the PERP coin's fees." },
  SupplySideRevenue: {
    [SUPPLY_LABELS.engine]: "Share that funds each coin's perp position on Hyperliquid and its buybacks.",
    [SUPPLY_LABELS.creator]: "Share paid to the coin's creator.",
    [SUPPLY_LABELS.liquidity]: "Share set aside for the coin's liquidity.",
    [SUPPLY_LABELS.staking]: "Share paid to stakers and holders of coins other than PERP.",
    [SUPPLY_LABELS.project_treasury]: "Share paid to a treasury chosen by the coin's creator.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // the API is rate limited and each run reads every coin's feed
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-11-19",
  methodology,
  breakdownMethodology,
};

export default adapter;
