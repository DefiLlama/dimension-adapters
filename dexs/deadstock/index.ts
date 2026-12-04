import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { PHYSICAL_CARD_COSTS } from "../../helpers/physicalCards";
import fetchURL from "../../utils/fetchURL";

// DeadstockStore: https://arbiscan.io/address/0x1767c7fcd3B3be0e8B9825E6bEAA6C8Cf5eF88FF
const STORE = "0x1767c7fcd3B3be0e8B9825E6bEAA6C8Cf5eF88FF";

const PURCHASE_EVENT = "event PurchaseExecuted(bytes16 indexed purchaseId, address indexed buyer, uint256 price)";
const BUYBACK_EVENT = "event BuybackExecuted(bytes16 indexed buybackId, address indexed owner, uint256 tokenId, uint256 payout)";
const REDEEM_EVENT = "event RedeemExecuted(bytes16 indexed redeemId, address indexed owner, uint256[] tokenIds, uint256 fee)";

// Card and Solana pack sales emit no Store event; the team's API reports them, and lists the
// operator-funded and internal wallets to exclude, each with the time its exclusion applies.
const API = "https://deadstock.gg/api/public-api/v1/revenue-feed";

interface ExcludedWallet {
  address: string;
  excludedFrom: number;
  excludedUntil: number | null;
}

const LABEL = {
  FiatSales: "Fiat Pack Sales",
  OnchainSales: "Onchain Pack Sales",
  Redemption: "Redemption Fees",
  Buybacks: "Pack Buyback Spends",
};

const toUsd = (value: unknown, name: string): number => {
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) throw new Error(`Deadstock API: bad ${name}: ${value}`);
  return Number(value);
};

const prefetch = async (options: FetchOptions): Promise<any> => {
  const { salesUsd } = await fetchURL(`${API}/get-offchain-sales?from=${options.startTimestamp}&to=${options.endTimestamp}`);
  const { excludedWallets } = await fetchURL(`${API}/list-excluded-wallets`);
  if (!salesUsd || !Array.isArray(excludedWallets)) throw new Error("Deadstock API: unexpected response");
  return { salesUsd, excludedWallets };
};

// A wallet is excluded for the whole (hourly) window when its exclusion period overlaps it.
const getExcludedWallets = (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const wallets: ExcludedWallet[] = options.preFetchedResults.excludedWallets;
  return new Set(wallets
    .filter((w) => w.excludedFrom < endTimestamp && (w.excludedUntil ?? Infinity) > startTimestamp)
    .map((w) => w.address.toLowerCase()));
};

const getUserLogs = async (options: FetchOptions, eventAbi: string, wallet: "buyer" | "owner", excluded: Set<string>) => {
  const logs = await options.getLogs({ target: STORE, eventAbi });
  return logs.filter((log: any) => !excluded.has(log[wallet].toLowerCase()));
};

const result = (dailyVolume: any, dailyFees: any) => ({
  dailyVolume,
  dailyFees,
  dailyUserFees: dailyFees.clone(),
  dailyRevenue: dailyFees.clone(),
  dailyProtocolRevenue: dailyFees.clone(),
});

const fetchArbitrum = async (options: FetchOptions) => {
  const usdc = ADDRESSES.arbitrum.USDC_CIRCLE;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const excluded = getExcludedWallets(options);

  const [purchases, buybacks, redemptions] = await Promise.all([
    getUserLogs(options, PURCHASE_EVENT, "buyer", excluded),
    getUserLogs(options, BUYBACK_EVENT, "owner", excluded),
    getUserLogs(options, REDEEM_EVENT, "owner", excluded),
  ]);

  for (const log of purchases) {
    dailyVolume.add(usdc, log.price);
    dailyFees.add(usdc, log.price, LABEL.OnchainSales);
  }
  for (const log of redemptions) dailyFees.add(usdc, log.fee, LABEL.Redemption);
  // Buybacks of every pack are paid here, whichever way the pack was paid for.
  for (const log of buybacks) dailyFees.subtractToken(usdc, log.payout, LABEL.Buybacks);

  return result(dailyVolume, dailyFees);
};

const fetchApiSales = (options: FetchOptions, methods: string[], label: string) => {
  const { salesUsd } = options.preFetchedResults;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  for (const method of methods) {
    const usd = toUsd(salesUsd[method], method);
    dailyVolume.addUSDValue(usd);
    dailyFees.addUSDValue(usd, label);
  }
  return result(dailyVolume, dailyFees);
};

const fetch = async (options: FetchOptions) => {
  if (options.chain === CHAIN.ARBITRUM) return fetchArbitrum(options);
  if (options.chain === CHAIN.SOLANA) return fetchApiSales(options, ["solana"], LABEL.OnchainSales);
  return fetchApiSales(options, ["stripe", "coinflow"], LABEL.FiatSales);
};

const methodology = {
  Volume: "Money paid for card packs, in the Deadstock app and on partner platforms: USDC on Arbitrum from on-chain events; card and Solana USDC payments from Deadstock's public API. Amounts are after coupon discounts. Operator-funded and internal wallets are excluded.",
  Fees: "Pack sales plus redemption fees (shipping, insurance and service), minus the USDC paid to users who sell cards back. Operator-funded and internal wallets are excluded. Free packs and packs paid with points are not sales, but buybacks of their cards are subtracted. Refunds and chargebacks are not subtracted. Marketplace trades are not counted.",
  UserFees: "What users pay for card packs and redemptions (shipping, insurance and service), minus the USDC paid to users who sell cards back. Operator-funded and internal wallets are excluded.",
  Revenue: "Pack sales plus redemption fees, minus the USDC paid to users who sell cards back, all kept by Deadstock. Payments Deadstock makes to partners are not subtracted.",
  ProtocolRevenue: "Pack sales plus redemption fees, minus the USDC paid to users who sell cards back, all kept by the Deadstock treasury. Payments Deadstock makes to partners are not subtracted.",
};

const breakdown = {
  [LABEL.FiatSales]: "Packs paid by card, from Deadstock's public API.",
  [LABEL.OnchainSales]: "Packs paid in USDC on Arbitrum, including sales through partners (Store events), and in USDC on Solana (Deadstock's public API).",
  [LABEL.Redemption]: "Shipping, insurance and service fees paid to redeem physical cards (Store events).",
  [LABEL.Buybacks]: "USDC paid to users who sell cards back (Store events); subtracted. All buybacks are paid on Arbitrum, so the Arbitrum figures also carry those of packs paid by card or on Solana.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // Buybacks can exceed sales in a window.
  allowNegativeValue: true,
  prefetch,
  fetch,
  chains: [CHAIN.ARBITRUM, CHAIN.SOLANA, CHAIN.OFF_CHAIN],
  // First Store sale.
  start: "2026-05-07",
  methodology,
  breakdownMethodology: {
    Fees: breakdown,
    UserFees: breakdown,
    Revenue: breakdown,
    ProtocolRevenue: breakdown,
  },
  unknownBreakdownMethodology: PHYSICAL_CARD_COSTS,
};

export default adapter;
