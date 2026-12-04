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

// Card and Solana pack sales emit no Store event; the team's API reports them.
const OFFCHAIN_SALES_API = "https://deadstock.gg/api/public-api/v1/revenue-feed/get-offchain-sales";

// Operator-funded and internal wallets, all excluded since 2026-05-07; source: https://deadstock.gg/api/public-api/v1/revenue-feed/list-excluded-wallets
const EXCLUDED_WALLETS = new Set([
  "0xB455306463f79D6b9e6c29780974C42dDd2e83D1",
  "0xA9BE0A4b57EeB2b47115177A6F8E9A20b04f6A58",
  "0x68F8B84f05170b294a0058E0d852872eaCE6098A",
  "0xb82d505420DA4D3Ab3b69Caece3cbF4bDAdAcb63",
  "0x75be7aDBE0bB7B08Cac28ed5D9865350c0D667cd",
  "0xDcaF840cC79eE0787C470A527c5B3885069b6cd5",
  "0xD33340232E023455A42FfA7aA76ddb29E3262011",
  "0x3D378C9FCa6312a8DbDa6232C32da00222bc5aC7",
  "0x760109c285f9Db14417F8831926DB3E75cA070C2",
  "0x04fb8AfC76697bF8F81bb3784d0057188e6dd3aA",
  "0x33E3D08563F3ce8F8389e06B53255C5B625B3C4e",
  "0xed4e44769f0Cd1135A1bc08b8E897229e1cd46fA",
  "0x10D200b6994452cC8E631ECF6a95cf344827a96B",
  "0x6eA55802d15F64369140cbd81C4599E931cd6F94",
  "0xE9fecBBcd3bbdf752FF7bca5bA4416Aac447825d",
  "0x5299cD309FC32880589De517dAF4753d3C98c9b4",
  "0xA9eD3aCbBa6AD432A6f8B1105FA24f87A27dfeD5",
  "0x94F503854534D4fb65df63fCC50AC3994aEE38f9",
  "0x37a94b77c7AcEBF9a32c7433a593939535640FFA",
  "0x4E0F4D80C5a6b6825c9c6D1195a833Bb9c9Badde",
  "0x60cDD2012ee12471970b94e713c1353A152aDdAA",
  "0x953ae0DA4066F32A7eA43406FE95797A0a58458e",
  "0x9c56B9468211d11663d1E32aF0F85FCa101D65E0",
  "0xFd466e2FBCd4100f8a263F9F4C260ADc8ABa43Ec",
  "0xA0c41DdAA8d9c40b752b4a74a2856d6c52438B36",
].map((address) => address.toLowerCase()));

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

const prefetch = async (options: FetchOptions) => {
  const { salesUsd } = await fetchURL(`${OFFCHAIN_SALES_API}?from=${options.startTimestamp}&to=${options.endTimestamp}`);
  if (!salesUsd) throw new Error("Deadstock API: missing salesUsd");
  return salesUsd;
};

const getUserLogs = async (options: FetchOptions, eventAbi: string, wallet: "buyer" | "owner") => {
  const logs = await options.getLogs({ target: STORE, eventAbi });
  return logs.filter((log: any) => !EXCLUDED_WALLETS.has(log[wallet].toLowerCase()));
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

  const [purchases, buybacks, redemptions] = await Promise.all([
    getUserLogs(options, PURCHASE_EVENT, "buyer"),
    getUserLogs(options, BUYBACK_EVENT, "owner"),
    getUserLogs(options, REDEEM_EVENT, "owner"),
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
  const salesUsd = options.preFetchedResults;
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
