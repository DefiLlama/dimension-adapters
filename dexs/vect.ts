import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";

// https://vect.fun/app/guide/developers
const LAUNCH_CURVE = "0x57350aAC04DcbfDa0aDCCE69808232D138f57Bd4";
const DEPLOY_BLOCK = 79257983;

const TRADE = "event TradeV1(address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 protocolFee, uint256 creatorFee, uint256 postPrice, uint256 realQuote, uint256 sold)";
const QUOTE_SELECTED = "event QuoteSelected(address indexed token, address indexed quote, address refPool, uint8 pricing, uint256 reserve)";
const GRADUATED = "event Graduated(address indexed token, address indexed pair, uint256 okbAmount, uint256 tokenAmount)";
const TAX_SOLD = "event TaxChunkSold(uint256 amount, uint256 received, uint256 holderUnits, uint256 toHolders, bool swapBack)";

const LABELS = {
  CURVE_FEES: "Bonding Curve Fees",
  TAXES: "Token Trade Taxes",
  CURVE_FEES_TO_PROTOCOL: "Bonding Curve Fees To Protocol",
  TAXES_TO_PROTOCOL: "Token Trade Taxes To Protocol",
  CURVE_FEES_TO_CREATORS: "Bonding Curve Fees To Creators",
  TAXES_TO_HOLDERS: "Token Trade Taxes To Launched Token Holders",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [trades, quoteSelections, graduations] = await Promise.all([
    options.getLogs({ target: LAUNCH_CURVE, eventAbi: TRADE }),
    options.getLogs({ target: LAUNCH_CURVE, eventAbi: QUOTE_SELECTED, fromBlock: DEPLOY_BLOCK, cacheInCloud: true }),
    options.getLogs({ target: LAUNCH_CURVE, eventAbi: GRADUATED, fromBlock: DEPLOY_BLOCK, cacheInCloud: true }),
  ]);

  const quoteByToken: Record<string, string> = {};
  quoteSelections.forEach(({ token, quote }) => { quoteByToken[token.toLowerCase()] = quote; });
  const getQuote = (token: string) => quoteByToken[token.toLowerCase()] ?? ADDRESSES.null;

  // protocolFee is the full 1% fee and already includes creatorFee
  trades.forEach(({ token, quoteAmount, protocolFee, creatorFee }) => {
    const quote = getQuote(token);
    dailyVolume.add(quote, quoteAmount);
    dailyFees.add(quote, protocolFee, LABELS.CURVE_FEES);
    dailyRevenue.add(quote, protocolFee - creatorFee, LABELS.CURVE_FEES_TO_PROTOCOL);
    dailySupplySideRevenue.add(quote, creatorFee, LABELS.CURVE_FEES_TO_CREATORS);
  });

  const graduatedTokens = graduations.map(({ token }) => token);
  const vaults = await options.api.multiCall({ target: LAUNCH_CURVE, abi: "function vaultOf(address) view returns (address)", calls: graduatedTokens });
  const taxed = graduatedTokens.map((token, i) => ({ token, vault: vaults[i] })).filter(({ vault }) => vault !== ADDRESSES.null);

  if (taxed.length) {
    const taxSales = await options.getLogs({ targets: taxed.map(({ vault }) => vault), eventAbi: TAX_SOLD, flatten: false });
    taxSales.forEach((logs: any[], i: number) => {
      const quote = getQuote(taxed[i].token);
      logs.forEach(({ received, toHolders }) => {
        dailyFees.add(quote, received, LABELS.TAXES);
        dailyRevenue.add(quote, received - toHolders, LABELS.TAXES_TO_PROTOCOL);
        dailySupplySideRevenue.add(quote, toHolders, LABELS.TAXES_TO_HOLDERS);
      });
    });
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Buys and sells on VECT bonding curves and fair launches, before graduation. Uniswap V2 trades after graduation are not included.",
  Fees: "The 1% fee on every bonding curve and fair launch trade, plus the buy/sell taxes of taxed tokens after graduation.",
  UserFees: "All fees and taxes are paid by traders.",
  Revenue: "0.7% of each bonding curve trade, plus the platform's part of the token trade taxes.",
  ProtocolRevenue: "All revenue goes to the VECT treasury.",
  SupplySideRevenue: "0.3% of each bonding curve trade goes to the token creator, and the rest of the token trade taxes goes to holders of the taxed token.",
};

const feesBreakdown = {
  [LABELS.CURVE_FEES]: "1% fee on bonding curve and fair launch trades.",
  [LABELS.TAXES]: "Buy/sell taxes of graduated taxed tokens, counted when the collected tax is sold for the quote token.",
};

const revenueBreakdown = {
  [LABELS.CURVE_FEES_TO_PROTOCOL]: "0.7% of each bonding curve and fair launch trade.",
  [LABELS.TAXES_TO_PROTOCOL]: "The platform's part of the token trade taxes (0.5% of each taxed trade).",
};

const breakdownMethodology = {
  Fees: feesBreakdown,
  UserFees: feesBreakdown,
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
  SupplySideRevenue: {
    [LABELS.CURVE_FEES_TO_CREATORS]: "0.3% of each bonding curve and fair launch trade.",
    [LABELS.TAXES_TO_HOLDERS]: "Token trade taxes paid as dividends to holders of the taxed token.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.XLAYER],
  start: "2026-12-23",
  methodology,
  breakdownMethodology,
};

export default adapter;
