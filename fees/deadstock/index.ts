import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { PHYSICAL_CARD_COSTS } from "../../helpers/physicalCards";
import { getProvider } from "@defillama/sdk";
import fetchURL from "../../utils/fetchURL";

// DeadstockStore, the contract that takes on-chain pack payments and pays buybacks:
// https://arbiscan.io/address/0x1767c7fcd3B3be0e8B9825E6bEAA6C8Cf5eF88FF
const STORE = "0x1767c7fcd3B3be0e8B9825E6bEAA6C8Cf5eF88FF";

const PURCHASE_EVENT = "event PurchaseExecuted(bytes16 indexed purchaseId, address indexed buyer, uint256 price)";
const BUYBACK_EVENT = "event BuybackExecuted(bytes16 indexed buybackId, address indexed owner, uint256 tokenId, uint256 payout)";
const REDEEM_EVENT = "event RedeemExecuted(bytes16 indexed redeemId, address indexed owner, uint256[] tokenIds, uint256 fee)";

// Pack sales paid by card or by USDC on Solana emit no Store event. They come from
// the project's public API, per window. The API also lists the operator-funded and
// internal wallets to leave out: it leaves them out of its own sales totals, and
// this adapter applies the same list to the Store events.
// Solana payments can be checked on chain: USDC to the vault
// https://solscan.io/account/jsWnXbUhWxxNxMaxSovRtAWQCyBHAFBNMcrAT1spXK4
// with the memo "deadstock:purchase:<purchaseId>".
const API = "https://deadstock.gg/api/public-api/v1/revenue-feed";

const LABEL = {
  FiatSales: "Fiat Pack Sales",
  OnchainSales: "Onchain Pack Sales",
  Redemption: "Redemption Fees",
  Buybacks: "Pack Buyback Spends",
};

interface ExcludedWallet {
  address: string;
  excludedFrom: number; // first excluded second
  excludedUntil: number | null; // first second that counts again
}

interface Feed {
  salesUsd: { stripe: string; coinflow: string; solana: string };
  excludedWallets: ExcludedWallet[];
}

const toUsd = (value: unknown, name: string): number => {
  // A missing or malformed total must not be stored as zero.
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) throw new Error(`Deadstock API: bad ${name}: ${value}`);
  return Number(value);
};

// Read once per window and shared by the three chains. A failed read fails the
// window, so it is never counted without the sales or without the exclusions.
const prefetch = async (options: FetchOptions): Promise<Feed> => {
  const { salesUsd } = await fetchURL(`${API}/get-offchain-sales?from=${options.startTimestamp}&to=${options.endTimestamp}`);
  const { excludedWallets } = await fetchURL(`${API}/list-excluded-wallets`);
  if (!salesUsd || !Array.isArray(excludedWallets)) throw new Error("Deadstock API: unexpected response");
  return { salesUsd, excludedWallets };
};

// Drops the logs of excluded wallets, judged by block time. Block times are read
// only when an exclusion starts or ends inside the window.
const withoutExcluded = async (options: FetchOptions, eventAbi: string, wallet: "buyer" | "owner", excluded: ExcludedWallet[]) => {
  const logs: any[] = await options.getLogs({ target: STORE, eventAbi, onlyArgs: false });
  const { startTimestamp: from, endTimestamp: to } = options;
  const blockTimes = new Map<number, number>();
  const timeOf = async (blockNumber: number) => {
    if (!blockTimes.has(blockNumber)) {
      const block = await getProvider(options.chain).getBlock(blockNumber);
      if (!block) throw new Error(`Deadstock: block ${blockNumber} not found`);
      blockTimes.set(blockNumber, Number(block.timestamp));
    }
    return blockTimes.get(blockNumber)!;
  };

  const kept: any[] = [];
  for (const log of logs) {
    const address = log.args[wallet].toLowerCase();
    let isExcluded = false;
    for (const entry of excluded) {
      if (entry.address.toLowerCase() !== address) continue;
      const until = entry.excludedUntil ?? Number.MAX_SAFE_INTEGER;
      if (entry.excludedFrom >= to || until <= from) continue;
      if (entry.excludedFrom <= from && until >= to) {
        isExcluded = true;
        break;
      }
      const time = await timeOf(Number(log.blockNumber));
      if (time >= entry.excludedFrom && time < until) {
        isExcluded = true;
        break;
      }
    }
    if (!isExcluded) kept.push(log.args);
  }
  return kept;
};

const result = (dailyVolume: any, dailyFees: any) => ({
  dailyVolume,
  dailyFees,
  dailyUserFees: dailyFees.clone(),
  dailyRevenue: dailyFees.clone(),
  dailyProtocolRevenue: dailyFees.clone(),
});

const fetchArbitrum = async (options: FetchOptions) => {
  const { excludedWallets } = options.preFetchedResults as Feed;
  const usdc = ADDRESSES.arbitrum.USDC_CIRCLE;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const purchases = await withoutExcluded(options, PURCHASE_EVENT, "buyer", excludedWallets);
  const buybacks = await withoutExcluded(options, BUYBACK_EVENT, "owner", excludedWallets);
  const redemptions = await withoutExcluded(options, REDEEM_EVENT, "owner", excludedWallets);

  for (const log of purchases) {
    dailyVolume.add(usdc, log.price);
    dailyFees.add(usdc, log.price, LABEL.OnchainSales);
  }
  for (const log of redemptions) dailyFees.add(usdc, log.fee, LABEL.Redemption);
  // Buybacks of every pack are paid here, whichever way the pack was paid for.
  for (const log of buybacks) dailyFees.subtractToken(usdc, log.payout, LABEL.Buybacks);

  return result(dailyVolume, dailyFees);
};

const fetchFromApi = async (options: FetchOptions, methods: (keyof Feed["salesUsd"])[], label: string) => {
  const { salesUsd } = options.preFetchedResults as Feed;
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
  if (options.chain === CHAIN.SOLANA) return fetchFromApi(options, ["solana"], LABEL.OnchainSales);
  return fetchFromApi(options, ["stripe", "coinflow"], LABEL.FiatSales);
};

const methodology = {
  Volume: "Money paid for card packs, in the Deadstock app and on partner platforms: USDC on Arbitrum from on-chain events; card and Solana USDC payments from Deadstock's public API. Amounts are after coupon discounts. Operator-funded and internal wallets are excluded.",
  Fees: "Pack sales plus redemption fees (shipping, insurance and service), minus the USDC paid to users who sell cards back. Operator-funded and internal wallets are excluded. Free packs and packs paid with points are not sales, but buybacks of their cards are subtracted. Refunds and chargebacks are not subtracted. Marketplace trades are not counted.",
  Revenue: "Equal to Fees. Payments Deadstock makes to partners are not subtracted.",
  UserFees: "Same as Fees.",
  ProtocolRevenue: "Same as Revenue.",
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
  // The first Store sale was on this date.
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
