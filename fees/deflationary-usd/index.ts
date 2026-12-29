import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getSignaturesForAddress } from "../../helpers/solana";
import { httpGet } from "../../utils/fetchURL";

// Burn program treasury HDwArc1qjz8AQt6J2fDcqoBc3MCxWh5whGYusnBxr3di
// DUSD Markets protocol reserve 6Q9SKi1f6zsHecDj7ewUjoGbac2v59jL6hWm6oWJAFaJ, operations 9Zav53VJYPw6GRGGAo3n8cWpAdnHpB7zh91pFkGmfjUa
// DUSD Markets launch burn wallet FmWYd7ZuZt45WcyGz2nWT2Frc8ohaPLygXVd8LqNfaQv
const BURN_PROGRAM = "6gEeY5c75itbSwtBVszzqnvvAi2vNScMf6fN5YETvAWm";
const DUSD = "B8RHrVBxSjBGKqAbn1tXo6CWjvt5jFkkqjbCZtuDpump";
const SOL = ADDRESSES.solana.SOL;
const API = "https://dusd.fun/api";
// dusd.fun is behind Cloudflare bot protection that answers 403 to non-browser User-Agents
const HEADERS = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" };

const LAUNCH_FEES = "Launch Fees";
const CREATOR_FEES_TO_BURNS = "Creator Fees To DUSD Burns";
const TRADING_FEES_TO_BURNS = "Trading Fees To DUSD Burns";
const TRADING_FEES_TO_PROTOCOL = "Trading Fees To DUSD Markets";
const TRADING_FEES_TO_CREATORS = "Trading Fees To Creators";
const TRADING_FEES_TO_MARKET_BOOST = "Trading Fees To Market Boost";
const TRADING_FEES_TO_METEORA = "Trading Fees To Meteora";
const LAUNCH_FEES_TO_BURNS = "Launch Fees To DUSD Burns";
const LAUNCH_FEES_TO_PROTOCOL = "Launch Fees To DUSD Markets";

// BigInt throws when the API leaves out an amount, which balances.add would silently skip
const sumAmounts = (amounts: string[]) => amounts.reduce((total, amount) => total + BigInt(amount), 0n);

const hasUnindexedBurn = async (latestIndexedTimestamp: number, dayEnd: number) => {
  const transactions = await getSignaturesForAddress({ address: BURN_PROGRAM, limit: 1000 });
  return transactions.some(({ err, blockTime }) => !err && blockTime! < dayEnd && !(blockTime! <= latestIndexedTimestamp));
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const dayEnd = options.startOfDay + 86400;
  const isRequestedDay = (row: any) => row.day === options.dateString;

  // latestIndexedTimestamp is the time of the last burn, so on quiet days the chain shows whether any burn is missing
  const burnsData = await httpGet(`${API}/burns/protocol/daily`, { headers: HEADERS });
  if (!(burnsData.latestIndexedTimestamp >= dayEnd) && await hasUnindexedBurn(burnsData.latestIndexedTimestamp, dayEnd))
    throw new Error(`dusd.fun has not indexed all DUSD burns of ${options.dateString} yet`);

  const burns = burnsData.days.find(isRequestedDay);
  if (burns) {
    dailyFees.add(DUSD, sumAmounts([burns.burnedRaw]), METRIC.CREATOR_FEES);
    dailyRevenue.add(DUSD, burns.burnedRaw, CREATOR_FEES_TO_BURNS);
    dailyHoldersRevenue.add(DUSD, burns.burnedRaw, CREATOR_FEES_TO_BURNS);
  }

  const marketsData = await httpGet(`${API}/launchpad/fees/daily`, { headers: HEADERS });
  if (!(marketsData.latestIndexedTimestamp >= dayEnd))
    throw new Error(`dusd.fun has no DUSD Markets trades after ${options.dateString} yet`);

  const markets = marketsData.days.find(isRequestedDay);
  if (markets) {
    const { creatorAllocationRaw, marketBoostAllocatedRaw, meteoraFeeRaw, protocolFeeRaw, directBurnAllocatedRaw } = markets;
    const tradingFees = sumAmounts([creatorAllocationRaw, marketBoostAllocatedRaw, meteoraFeeRaw, protocolFeeRaw, directBurnAllocatedRaw]);
    dailyFees.add(DUSD, tradingFees, METRIC.TRADING_FEES);
    dailySupplySideRevenue.add(DUSD, creatorAllocationRaw, TRADING_FEES_TO_CREATORS);
    dailySupplySideRevenue.add(DUSD, marketBoostAllocatedRaw, TRADING_FEES_TO_MARKET_BOOST);
    dailySupplySideRevenue.add(DUSD, meteoraFeeRaw, TRADING_FEES_TO_METEORA);
    dailyRevenue.add(DUSD, protocolFeeRaw, TRADING_FEES_TO_PROTOCOL);
    dailyProtocolRevenue.add(DUSD, protocolFeeRaw, TRADING_FEES_TO_PROTOCOL);
    dailyRevenue.add(DUSD, directBurnAllocatedRaw, TRADING_FEES_TO_BURNS);
    dailyHoldersRevenue.add(DUSD, directBurnAllocatedRaw, TRADING_FEES_TO_BURNS);

    const { launchOpsLamports, launchBurnLamports } = markets;
    dailyFees.add(SOL, sumAmounts([launchOpsLamports, launchBurnLamports]), LAUNCH_FEES);
    dailyRevenue.add(SOL, launchOpsLamports, LAUNCH_FEES_TO_PROTOCOL);
    dailyProtocolRevenue.add(SOL, launchOpsLamports, LAUNCH_FEES_TO_PROTOCOL);
    dailyRevenue.add(SOL, launchBurnLamports, LAUNCH_FEES_TO_BURNS);
    dailyHoldersRevenue.add(SOL, launchBurnLamports, LAUNCH_FEES_TO_BURNS);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "1% fee paid by traders on DUSD Markets, 0.05 SOL paid by creators for each token launch, and the Pump creator fees paid by DUSD traders, counted since October 15, 2026 when they are used to buy and burn DUSD.",
  UserFees: "1% fee paid by traders on DUSD Markets, 0.05 SOL paid by creators for each token launch, and the Pump creator fees paid by DUSD traders.",
  Revenue: "10% of DUSD Markets trading fees (20% until October 30, 2026, half of it for DUSD burns), all token launch fees, and all Pump creator fees used to buy and burn DUSD.",
  ProtocolRevenue: "10% of DUSD Markets trading fees and 0.01 SOL of each token launch fee, kept by DUSD Markets. Excludes the referral rebates Meteora pays to DUSD Markets.",
  HoldersRevenue: "Pump creator fees used to buy and burn DUSD, 0.04 SOL of each token launch fee set aside for DUSD burns, and 10% of DUSD Markets trading fees until October 30, 2026.",
  SupplySideRevenue: "60% of DUSD Markets trading fees go to token creators or buybacks of their tokens (50% until October 30, 2026), 10% to weekly buybacks of a launched token, and 20% to Meteora, whose pools the markets run on.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "1% fee paid by traders on DUSD Markets, before and after a token graduates.",
    [LAUNCH_FEES]: "0.05 SOL paid by creators for each token launched on DUSD Markets.",
    [METRIC.CREATOR_FEES]: "Pump creator fees paid by DUSD traders, valued as the DUSD they bought and burned.",
  },
  UserFees: {
    [METRIC.TRADING_FEES]: "1% fee paid by traders on DUSD Markets, before and after a token graduates.",
    [LAUNCH_FEES]: "0.05 SOL paid by creators for each token launched on DUSD Markets.",
    [METRIC.CREATOR_FEES]: "Pump creator fees paid by DUSD traders, valued as the DUSD they bought and burned.",
  },
  Revenue: {
    [TRADING_FEES_TO_PROTOCOL]: "10% of trading fees, kept by DUSD Markets.",
    [TRADING_FEES_TO_BURNS]: "10% of trading fees used to buy and burn DUSD until October 30, 2026.",
    [LAUNCH_FEES_TO_PROTOCOL]: "0.01 SOL of each launch fee, kept by DUSD Markets for operations.",
    [LAUNCH_FEES_TO_BURNS]: "0.04 SOL of each launch fee, set aside to buy and burn DUSD.",
    [CREATOR_FEES_TO_BURNS]: "Pump creator fees on DUSD trades, all used to buy and burn DUSD.",
  },
  ProtocolRevenue: {
    [TRADING_FEES_TO_PROTOCOL]: "10% of trading fees, sent to the DUSD Markets reserve.",
    [LAUNCH_FEES_TO_PROTOCOL]: "0.01 SOL of each launch fee, sent to the DUSD Markets operations wallet.",
  },
  HoldersRevenue: {
    [CREATOR_FEES_TO_BURNS]: "DUSD bought with Pump creator fees and permanently burned.",
    [LAUNCH_FEES_TO_BURNS]: "0.04 SOL of each launch fee, sent to a wallet that buys and burns DUSD.",
    [TRADING_FEES_TO_BURNS]: "10% of trading fees burned as DUSD until October 30, 2026.",
  },
  SupplySideRevenue: {
    [TRADING_FEES_TO_CREATORS]: "60% of trading fees (50% until October 30, 2026), paid to token creators or used to buy back and burn their tokens, as each creator chose at launch.",
    [TRADING_FEES_TO_MARKET_BOOST]: "10% of trading fees, pooled to buy back and burn one launched token each week.",
    [TRADING_FEES_TO_METEORA]: "20% of trading fees, charged by Meteora. Includes the referral rebates it pays back to DUSD Markets.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-09-02",
  doublecounted: true, // PumpSwap counts the creator fees, Meteora DBC and DAMM v2 count the trading fees
  methodology,
  breakdownMethodology,
};

export default adapter;
