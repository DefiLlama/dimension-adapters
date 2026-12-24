import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchURLAutoHandleRateLimit } from "../utils/fetchURL";

// The split of each coin's fees is an offchain ledger, so it is read from Perpium's API. On chain, fees arrive in the coin's
// treasury_wallet_address and the treasury share goes to the Safe 0xf7A58B05e8Ba4fDF769b5D01ee0917871210a82b.
const API = "https://perpium.xyz/api/v1/tokens";
const PERP = "0x231e303fc99f8ff35fb089c707981e3767d4e6b7"; // Perpium's own token
const COINS_PAGE = 200;
const EVENTS_PAGE = 100;

const FEES = "Coin Trading Fees";
const TO_TREASURY = "Coin Trading Fees To Treasury";
const TO_STAKERS = "Coin Trading Fees To PERP Stakers And Holders";
const TO_BUYBACKS = "Coin Trading Fees To PERP Buybacks";
const PERP_HOLDERS_LABELS: Record<string, string> = {
  staking: TO_STAKERS,
  holders: TO_STAKERS,
  liquidity: TO_BUYBACKS, // the API's "liquidity" leg is spent on buying back the coin
};
const SUPPLY_LABELS: Record<string, string> = {
  engine: "Coin Trading Fees To Coin Engines",
  creator: "Coin Trading Fees To Creators",
  liquidity: "Coin Trading Fees To Coin Buybacks",
  staking: "Coin Trading Fees To Coin Stakers And Holders",
  holders: "Coin Trading Fees To Coin Stakers And Holders",
  project_treasury: "Coin Trading Fees To Coin Treasuries",
};

const getData = async (url: string) => {
  const res = await fetchURLAutoHandleRateLimit(url);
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
          } else if (isPerp && PERP_HOLDERS_LABELS[leg]) {
            dailyRevenue.add(asset.address, amountUnits, PERP_HOLDERS_LABELS[leg]);
            dailyHoldersRevenue.add(asset.address, amountUnits, PERP_HOLDERS_LABELS[leg]);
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
  Fees: "The share of trading fees that coins launched through Perpium receive from their launchpads, counted when credited. Excludes the launchpads' own share and profits from the coins' perp positions.",
  Revenue: "The part of coin trading fees allocated to Perpium's treasury, to PERP stakers and holders, and to PERP buybacks. Excludes profits from the coins' perp positions.",
  ProtocolRevenue: "The part of coin trading fees allocated to Perpium's treasury.",
  HoldersRevenue: "The part of the PERP coin's trading fees paid to PERP stakers and holders or spent on PERP buybacks.",
  SupplySideRevenue: "The part of coin trading fees that goes back to the coins: their perp positions, creators and own treasuries, plus buybacks, stakers and holders of coins other than PERP.",
};

const breakdownMethodology = {
  Fees: { [FEES]: "Trading fees credited to the coins' wallets by the launchpads." },
  Revenue: {
    [TO_TREASURY]: "Treasury share of every coin's fees.",
    [TO_STAKERS]: "Staker and holder share of the PERP coin's fees.",
    [TO_BUYBACKS]: "Share of the PERP coin's fees spent on buying back PERP.",
  },
  ProtocolRevenue: { [TO_TREASURY]: "Treasury share of every coin's fees." },
  HoldersRevenue: {
    [TO_STAKERS]: "Staker and holder share of the PERP coin's fees.",
    [TO_BUYBACKS]: "Share of the PERP coin's fees spent on buying back PERP.",
  },
  SupplySideRevenue: {
    [SUPPLY_LABELS.engine]: "Share that funds each coin's perp position on Hyperliquid.",
    [SUPPLY_LABELS.creator]: "Share paid to the coin's creator.",
    [SUPPLY_LABELS.liquidity]: "Share spent on buying back coins other than PERP.",
    [SUPPLY_LABELS.staking]: "Share paid to stakers and holders of coins other than PERP.",
    [SUPPLY_LABELS.project_treasury]: "Share paid to a treasury chosen by the coin's creator.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-11-19",
  doublecounted: true, // the launchpads (ascend, montra) already count these fees
  methodology,
  breakdownMethodology,
};

export default adapter;
