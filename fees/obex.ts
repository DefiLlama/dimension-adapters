import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// Obex's ALM proxy, the same holder as its TVL listing (DefiLlama-Adapters registries/sumTokens.js)
const ALM_PROXY = '0xb6dD7ae22C9922AFEe0642f9Ac13e58633f715A2';
// Maple syrupUSDC, the only yield-bearing token the proxy holds; the USDC it holds is in transit and earns nothing
const SYRUP_USDC = '0x80ac24aA929eaF5013f6436cdA2a7ba190f5Cc0b';
const CONVERT_TO_ASSETS = 'function convertToAssets(uint256) view returns (uint256)';
const LABEL = 'syrupUSDC Yield';

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  // the rate is read for 1e18 syrupUSDC units, not one share (1e6): an hour's growth on one share is only ~6 USDC units
  const rateCalls = [{ target: SYRUP_USDC, params: [String(1e18)] }];
  const [rateBefore] = await options.fromApi.multiCall({ abi: CONVERT_TO_ASSETS, calls: rateCalls });
  const [rateAfter] = await options.toApi.multiCall({ abi: CONVERT_TO_ASSETS, calls: rateCalls });
  // shares at the end of the hour: the hour of a deposit or withdrawal counts on the closing balance
  const [shares] = await options.toApi.multiCall({ abi: 'erc20:balanceOf', calls: [{ target: SYRUP_USDC, params: [ALM_PROXY] }] });
  const yieldUsdc = BigInt(shares) * (BigInt(rateAfter) - BigInt(rateBefore)) / 10n ** 18n;
  dailyFees.add(ADDRESSES.ethereum.USDC, yieldUsdc, LABEL);
  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // gross fees only: the interest Obex pays Sky on its USDS debt (in fees/makerdao) is not split out
  skipBreakdownValidation: true,
  // a default realised in the Maple pool lowers the syrupUSDC rate; that loss is counted, not clamped
  allowNegativeValue: true,
  // the same yield is counted as supply side in fees/maple-finance
  doublecounted: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  // first syrupUSDC deposit of the proxy, same start as the TVL listing
  start: '2025-11-18',
  methodology: {
    Fees: "Interest paid by Maple's borrowers, after Maple's fees, earned on the syrupUSDC held by Obex's ALM proxy. The interest Obex pays Sky on the USDS it borrows, and the part Obex keeps, are not split out.",
  },
  breakdownMethodology: {
    Fees: {
      [LABEL]: "Interest paid by Maple's borrowers, after Maple's fees, earned on the syrupUSDC held by Obex's ALM proxy.",
    },
  },
};

export default adapter;
