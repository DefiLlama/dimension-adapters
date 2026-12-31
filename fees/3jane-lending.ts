import { FetchOptions, FetchV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import CoreAssets from "../helpers/coreAssets.json";

// https://docs.3jane.xyz/developers/addresses
const MorphoCredit = '0xde6e08ac208088cc62812ba30608d852c6b0ecbc'
const MarketId = '0xc2c3e4b656f4b82649c8adbe82b3284c85cc7dc57c6dc8df6ca3dad7d2740d75' // the only market, it lends waEthUSDC
const WaEthUSDC = '0xd4fa2d31b7968e448877f69a96de69f5de8cd23e'
const PaymentToken = CoreAssets.ethereum.USDC
const RateShares = BigInt(1e18)

const AccrueInterestEvent = 'event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)'
const PremiumAccruedEvent = 'event PremiumAccrued(bytes32 indexed id, address indexed borrower, uint256 premiumAmount, uint256 feeAmount)'
const MarketAbi = 'function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee, uint128 totalMarkdownAmount)'
const ConvertToAssetsAbi = 'function convertToAssets(uint256 shares) view returns (uint256)'

const fetch: FetchV2 = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const AccrueInterestEvents = await options.getLogs({
    target: MorphoCredit,
    eventAbi: AccrueInterestEvent,
  })
  const PremiumAccruedEvents = await options.getLogs({
    target: MorphoCredit,
    eventAbi: PremiumAccruedEvent,
  })

  // The price API has no waEthUSDC price on some days (2025-08-30), so its amounts are converted to USDC with its own on-chain rate
  const rateBefore = BigInt(await options.fromApi.call({ target: WaEthUSDC, abi: ConvertToAssetsAbi, params: [RateShares.toString()] }))
  const rateAfter = BigInt(await options.toApi.call({ target: WaEthUSDC, abi: ConvertToAssetsAbi, params: [RateShares.toString()] }))
  const toUsdc = (amount: bigint) => amount * rateAfter / RateShares

  for (const event of AccrueInterestEvents) {
    const interest = toUsdc(BigInt(event.interest))
    dailyFees.add(PaymentToken, interest, METRIC.BORROW_INTEREST);
    dailySupplySideRevenue.add(PaymentToken, interest, METRIC.BORROW_INTEREST);
  }
  for (const event of PremiumAccruedEvents) {
    const premium = toUsdc(BigInt(event.premiumAmount))
    const protocolFee = toUsdc(BigInt(event.feeAmount))
    dailyFees.add(PaymentToken, premium, 'Borrow Premium');
    dailySupplySideRevenue.add(PaymentToken, premium - protocolFee, 'Borrow Premium');
    dailyRevenue.add(PaymentToken, protocolFee, 'Borrow Premium');
  }

  // Borrowers owe waEthUSDC, so its growth in USDC is interest too; AccrueInterest only has the rate on top of it
  const { totalBorrowAssets } = await options.fromApi.call({ target: MorphoCredit, abi: MarketAbi, params: [MarketId] })
  const debtGrowth = BigInt(totalBorrowAssets) * (rateAfter - rateBefore) / RateShares
  dailyFees.add(PaymentToken, debtGrowth, 'Aave Base Rate Interest');
  dailySupplySideRevenue.add(PaymentToken, debtGrowth, 'Aave Base Rate Interest To Lenders');

  return {
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const info = {
  methodology: {
    Fees: "Interest, premium and late-payment penalties that build up on loans from the 3Jane lending market, excluding USDC sent directly to the USD3 vault and the Aave yield on USDC that is not lent out.",
    SupplySideRevenue: "Interest, premium and penalties that go to the lenders, who hold USD3 and sUSD3.",
    Revenue: "3Jane's share of the borrow premium and late-payment penalties.",
    ProtocolRevenue: "3Jane's share of the borrow premium and late-payment penalties.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: 'Interest charged on loans on top of the Aave base rate.',
      'Aave Base Rate Interest': 'Interest equal to the Aave USDC supply rate, which borrowers owe because their debt is counted in waEthUSDC.',
      'Borrow Premium': 'Risk premium and late-payment penalties charged to borrowers.',
    },
    Revenue: {
      'Borrow Premium': 'Part of the borrow premium and late-payment penalties kept by 3Jane.',
    },
    SupplySideRevenue: {
      [METRIC.BORROW_INTEREST]: 'All interest charged on top of the Aave base rate goes to the lenders.',
      'Aave Base Rate Interest To Lenders': 'All interest equal to the Aave USDC supply rate goes to the lenders.',
      'Borrow Premium': 'Premium and penalties that go to the lenders, after the 3Jane share.',
    },
    ProtocolRevenue: {
      'Borrow Premium': 'Part of the borrow premium and late-payment penalties kept by 3Jane.',
    },
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology: info.methodology,
  breakdownMethodology: info.breakdownMethodology,
  fetch: fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2025-08-26", 
};

export default adapter;
