import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { addTokensReceived } from "../helpers/token";

// yield is paid weekly: 90% vests into NaraUSD+, 10% goes to the Insurance Fund, there is no mint, redeem or protocol fee
const NARAUSD_PLUS = "0x1aa23CDFC941f6b54251C72012A9Bfa4bF5394D6";
const COLLATERAL_SAFE = "0xaB05c0DB9D26e96A9dcEDCAFCA23341316F6fe6F";
const INSURANCE_FUND = "0x0c56a5471b7a0505f38c0308d932cb18a1d04163";

const ONE_SHARE = 10n ** 18n;
// NaraUSD is minted and redeemed 1:1 against USDC
const NARAUSD_TO_USDC = 10n ** 12n;

const LABELS = {
  STAKER_YIELD: "Assets Yields To NaraUSD+ Stakers",
  INSURANCE_SHARE: "Insurance Fund Share Of Yield",
  INSURANCE_SHARE_TO_FUND: "Insurance Fund Share Of Yield To Insurance Fund",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const convertToAssets = { target: NARAUSD_PLUS, abi: "function convertToAssets(uint256) view returns (uint256)", params: [ONE_SHARE.toString()] };
  const [rateBefore, rateAfter, shares, insuranceShare] = await Promise.all([
    options.fromApi.call(convertToAssets),
    options.toApi.call(convertToAssets),
    options.fromApi.call({ target: NARAUSD_PLUS, abi: "erc20:totalSupply" }),
    addTokensReceived({ options, target: INSURANCE_FUND, fromAddressFilter: COLLATERAL_SAFE, tokens: [ADDRESSES.ethereum.USDC, ADDRESSES.ethereum.USDT] }),
  ]);

  const stakerYield = (BigInt(rateAfter) - BigInt(rateBefore)) * BigInt(shares) / ONE_SHARE;
  dailyFees.add(ADDRESSES.ethereum.USDC, stakerYield / NARAUSD_TO_USDC, METRIC.ASSETS_YIELDS);
  dailySupplySideRevenue.add(ADDRESSES.ethereum.USDC, stakerYield / NARAUSD_TO_USDC, LABELS.STAKER_YIELD);

  dailyFees.addBalances(insuranceShare, LABELS.INSURANCE_SHARE);
  dailySupplySideRevenue.addBalances(insuranceShare, LABELS.INSURANCE_SHARE_TO_FUND);

  return {
    dailyFees,
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Yield from Nara's payment-financing and reserve portfolio: the growth of the NaraUSD+ exchange rate on the staked supply, plus the 10% share of yield paid into the Insurance Fund.",
  Revenue: "Nara charges no management, performance, mint or redeem fee, so it keeps none of the yield.",
  ProtocolRevenue: "Nara charges no management, performance, mint or redeem fee, so no yield goes to the protocol.",
  SupplySideRevenue: "All yield: 90% vests to NaraUSD+ stakers through the exchange rate and 10% goes to the Insurance Fund, the first-loss buffer for holders.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Portfolio yield vested into the NaraUSD+ exchange rate, valued 1:1 in USDC.",
    [LABELS.INSURANCE_SHARE]: "10% share of gross portfolio yield sent in USDC or USDT from the collateral Safe to the Insurance Fund.",
  },
  SupplySideRevenue: {
    [LABELS.STAKER_YIELD]: "Portfolio yield earned by NaraUSD+ stakers through the rising exchange rate.",
    [LABELS.INSURANCE_SHARE_TO_FUND]: "10% share of gross portfolio yield held in the Insurance Fund as the holders' first-loss buffer.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-04-30",
  // credit losses burned from NaraUSD+ are negative yield
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
