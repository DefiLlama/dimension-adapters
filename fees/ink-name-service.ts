import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { nullAddress } from "../helpers/token";

// https://inknameservice.xyz/docs/developers
const registry = "0x1b6e1b7d7c88010Cb15b6900f0B8c97FC12D1D65";
const marketplace = "0xeFD875bB09a8b0d0aF770dFB5859AC0ce4F76775";
// Marketplace currency enum, in order (ETH, WETH, USDC, USDG).
const currencies = [nullAddress, ADDRESSES.ink.WETH, ADDRESSES.ink.USDC, "0xe343167631d89B6Ffc58B88d6b7fB0228795491D"];

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const registrations = await options.getLogs({
    target: registry,
    eventAbi: "event RegistrationPaid(uint256 indexed tokenId, address indexed referrer, address indexed parentOwner, uint256 deployerAmount, uint256 parentAmount, uint256 referralAmount)",
  });
  for (const { deployerAmount, parentAmount, referralAmount } of registrations) {
    dailyFees.add(nullAddress, deployerAmount + parentAmount + referralAmount, "Registration Fees");
    dailyRevenue.add(nullAddress, deployerAmount, "Registration Fees to INS");
    dailySupplySideRevenue.add(nullAddress, parentAmount, "Parent Name Earnings");
    dailySupplySideRevenue.add(nullAddress, referralAmount, "Referral Rewards");
  }

  const settlement = "uint256 indexed tokenId, address indexed seller, address indexed buyer, uint256 amount, uint256 platformFee, address royaltyRecipient, uint256 royalty";
  for (const eventAbi of [
    `event Sale(${settlement}, uint256 offerId, uint256 rootId)`,
    `event TokenSale(${settlement}, uint256 rootId, uint8 currency)`,
    `event CurrencyOfferFilled(${settlement}, uint256 offerId, uint256 rootId, uint8 currency)`,
  ]) {
    const sales = await options.getLogs({ target: marketplace, eventAbi });
    for (const sale of sales) {
      // Sale covers native listings and WETH offers. Other settlements carry the currency explicitly.
      const currency = sale.currency ?? (sale.offerId === 0n ? 0 : 1);
      const token = currencies[Number(currency)];
      if (!token) throw new Error(`Unknown INS currency: ${currency}`);
      dailyFees.add(token, sale.platformFee + sale.royalty, "Marketplace Fees");
      dailyRevenue.add(token, sale.platformFee, "Marketplace Fees to INS");
      dailySupplySideRevenue.add(token, sale.royalty, "Collection Royalties");
    }
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const retained = {
  "Registration Fees to INS": "The share of registration payments allocated to INS.",
  "Marketplace Fees to INS": "Platform fees on completed INS listings and offers.",
};

const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.INK],
  start: "2026-12-15",
  pullHourly: true,
  fetch,
  methodology: {
    Fees: "One-time .ink name and subdomain registration payments after discounts, plus platform fees and collection royalties on INS marketplace sales.",
    Revenue: "INS receives its registration share and the 2% marketplace platform fee.",
    ProtocolRevenue: "INS retains registration proceeds after parent and referral payouts, plus the 2% fee on INS marketplace sales.",
    SupplySideRevenue: "Parent name owners and referrers earn registration shares. Collection owners can also earn royalties on subdomain resales.",
  },
  breakdownMethodology: {
    Fees: {
      "Registration Fees": "ETH allocated to INS, parent name owners and referrers at registration, excluding overpayment refunds.",
      "Marketplace Fees": "Platform fees and royalties deducted from sales on the INS marketplace, excluding seller proceeds.",
    },
    Revenue: retained,
    ProtocolRevenue: retained,
    SupplySideRevenue: {
      "Parent Name Earnings": "Subdomain registration proceeds allocated to parent name owners.",
      "Referral Rewards": "Registration proceeds allocated to referrers.",
      "Collection Royalties": "Royalties allocated to collection owners on subdomain sales.",
    },
  },
};

export default adapter;
