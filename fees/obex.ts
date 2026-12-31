import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import fetchURL from "../utils/fetchURL";
import { DAY } from "../utils/date";
import { encodeBytes32String } from "ethers";

// Obex's ALM proxy, the same holder as its TVL listing (DefiLlama-Adapters registries/sumTokens.js)
const ALM_PROXY = '0xb6dD7ae22C9922AFEe0642f9Ac13e58633f715A2';
// Maple syrupUSDC, the only yield-bearing token the proxy holds; the USDC it holds is in transit and earns nothing
const SYRUP_USDC = '0x80ac24aA929eaF5013f6436cdA2a7ba190f5Cc0b';
const CONVERT_TO_ASSETS = 'function convertToAssets(uint256) view returns (uint256)';
// MCD_VAT in the Sky ChainLog (0xdA0Ab1e0017DEbCd72Be8599041a2aa3bA7e740F); the USDS Obex borrows from Sky is the debt of this vault
const MCD_VAT = '0x35D1b3F3D7966A1DFe207aa4514C12a259A0492B';
const ILK = 'ALLOCATOR-OBEX-A';
const VAT_ILKS_ABI = 'function ilks(bytes32) view returns (uint256 Art, uint256 rate, uint256 spot, uint256 line, uint256 dust)';
const RAY = 10n ** 27n;

const YIELD = 'syrupUSDC Yield';
const YIELD_TO_SKY = 'syrupUSDC Yield To Sky';
const YIELD_TO_OBEX = 'syrupUSDC Yield To Obex';

// one Block Analitica read per day: the 24 hourly runs of a day share it
let cached: { day: string; rows: Promise<any[]> } | undefined;

// Sky's yearly compounded rate for the vault's month (its Jug duty is 0: Sky charges it in a monthly settlement); Block Analitica stamps it on each day and carries the last settled month's rate until the next settlement
async function getSkyRate(day: string) {
  if (cached?.day !== day)
    cached = {
      day,
      rows: fetchURL(`https://info-sky.blockanalitica.com/groups/obex/ilks/${ILK}/historic/?days_ago=9999&format=json`).catch((e) => {
        // drop it so the next call refetches instead of replaying the failure
        if (cached?.day === day) cached = undefined;
        throw e;
      }),
    };
  const row = (await cached.rows).find((r: any) => r.date === day);
  if (!row || row.duty == null) throw new Error(`No Block Analitica rate for ${ILK} on ${day}`);
  return Number(row.duty);
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  // the rate is read for 1e18 syrupUSDC units, not one share (1e6): an hour's growth on one share is only ~6 USDC units
  const rateCalls = [{ target: SYRUP_USDC, params: [String(1e18)] }];
  const [rateBefore] = await options.fromApi.multiCall({ abi: CONVERT_TO_ASSETS, calls: rateCalls });
  const [rateAfter] = await options.toApi.multiCall({ abi: CONVERT_TO_ASSETS, calls: rateCalls });
  // shares and debt at the end of the hour: the hour of a deposit, withdrawal or settlement counts on the closing balance
  const [shares] = await options.toApi.multiCall({ abi: 'erc20:balanceOf', calls: [{ target: SYRUP_USDC, params: [ALM_PROXY] }] });
  const [vatIlk] = await options.toApi.multiCall({ abi: VAT_ILKS_ABI, calls: [{ target: MCD_VAT, params: [encodeBytes32String(ILK)] }] });
  const yieldUsdc = BigInt(shares) * (BigInt(rateAfter) - BigInt(rateBefore)) / 10n ** 18n;

  // the yearly compounded rate accrues per second as ln(1 + rate)
  const debt = Number(BigInt(vatIlk.Art) * BigInt(vatIlk.rate) / RAY);
  const skyInterest = debt * Math.log1p(await getSkyRate(options.dateString)) * (options.endTimestamp - options.startTimestamp) / (365 * DAY);

  dailyFees.add(ADDRESSES.ethereum.USDC, yieldUsdc, YIELD);
  dailySupplySideRevenue.add(ADDRESSES.ethereum.USDS, skyInterest, YIELD_TO_SKY);
  dailyRevenue.add(ADDRESSES.ethereum.USDC, yieldUsdc, YIELD_TO_OBEX);
  dailyRevenue.subtractToken(ADDRESSES.ethereum.USDS, skyInterest, YIELD_TO_OBEX);
  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // a default realised in the Maple pool lowers the syrupUSDC rate, and in some hours the yield is below Sky's rate; both are counted, not clamped
  allowNegativeValue: true,
  // the same yield is counted as supply side in fees/maple-finance, and the part owed to Sky as revenue in fees/makerdao (obex group)
  doublecounted: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  // first syrupUSDC deposit of the proxy, same start as the TVL listing
  start: '2025-11-18',
  methodology: {
    Fees: "Interest paid by Maple's borrowers, after Maple's fees, earned on the syrupUSDC held by Obex's ALM proxy.",
    SupplySideRevenue: "Interest Obex owes Sky on the USDS it borrows, at the rate Sky sets for Obex's vault each month (months Sky has not settled yet use the last settled rate).",
    Revenue: "Interest earned on the syrupUSDC held by Obex's ALM proxy minus the interest Obex owes Sky on the USDS it borrows; excludes the rate Sky pays Obex on its idle USDS.",
    ProtocolRevenue: "Interest earned on the syrupUSDC held by Obex's ALM proxy minus the interest Obex owes Sky on the USDS it borrows, kept by Obex; excludes the rate Sky pays Obex on its idle USDS.",
  },
  breakdownMethodology: {
    Fees: {
      [YIELD]: "Interest paid by Maple's borrowers, after Maple's fees, earned on the syrupUSDC held by Obex's ALM proxy.",
    },
    SupplySideRevenue: {
      [YIELD_TO_SKY]: "Interest Obex owes Sky on the USDS it borrows, at the rate Sky sets for Obex's vault.",
    },
    Revenue: {
      [YIELD_TO_OBEX]: "syrupUSDC interest minus the interest Obex owes Sky.",
    },
    ProtocolRevenue: {
      [YIELD_TO_OBEX]: "syrupUSDC interest minus the interest Obex owes Sky, kept by Obex.",
    },
  },
};

export default adapter;
