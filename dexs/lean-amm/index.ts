import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { metrics } from "../../helpers/leanAmm";
import fetchURL from "../../utils/fetchURL";

const API = "https://lean-amm-api-production.up.railway.app";

async function fetch(options: FetchOptions) {
  const {startTimestamp:start,endTimestamp:end}=options;
  const data=await fetchURL(API+"/volume?start="+start+"&end="+end);
  if (!data || data.start!==start || data.end!==end || !Number.isSafeInteger(data.indexedThrough) ||
      data.indexedThrough<end || !data.volume || !data.fees) throw Error("Lean AMM v1: incomplete history");

  const dailyVolume=options.createBalances(), dailyFees=options.createBalances();
  const dailySupplySideRevenue=options.createBalances(), dailyRevenue=options.createBalances();
  const add=(balance:typeof dailyFees,mint:string,value:bigint,metric?:METRIC)=>{
    if(value<0n) throw Error("Lean AMM: negative flow");
    if(value>0n) balance.add(mint,value.toString(),metric);
  };
  for (const [mint,n] of Object.entries(data.volume)) add(dailyVolume,mint,BigInt(n as string));
  for (const [mint,n] of Object.entries(data.fees)) {
    add(dailyFees,mint,BigInt(n as string),METRIC.SWAP_FEES);
    add(dailySupplySideRevenue,mint,BigInt(n as string),METRIC.LP_FEES);
  }
  const {swaps,launches}=await metrics(start,end);
  for (const {mint,amount,feeMint,fee,protocol} of swaps) {
    add(dailyVolume,mint,amount);
    add(dailyFees,feeMint,fee,METRIC.SWAP_FEES);
    add(dailySupplySideRevenue,feeMint,fee-protocol,METRIC.LP_FEES);
    add(dailyRevenue,feeMint,protocol,METRIC.SWAP_FEES);
  }
  for (const {mint,fee} of launches) {
    add(dailyFees,mint,fee,METRIC.PROTOCOL_FEES);
    add(dailyRevenue,mint,fee,METRIC.PROTOCOL_FEES);
  }
  return {dailyVolume,dailyFees,dailyUserFees:dailyFees,dailySupplySideRevenue,
    dailyRevenue,dailyProtocolRevenue:dailyRevenue,dailyHoldersRevenue:0};
}

const fees={
  [METRIC.SWAP_FEES]:"Trader fees on v1 and v2 swaps, excluding token transfer taxes.",
  [METRIC.PROTOCOL_FEES]:"Fair Launch settlement fee on accepted SOL or USDC.",
};
const revenue={
  [METRIC.SWAP_FEES]:"Protocol share accrued at execution on v2, included in the swap fee.",
  [METRIC.PROTOCOL_FEES]:"5% of accepted Fair Launch proceeds when the sale finalizes.",
};
const adapter:SimpleAdapter={
  version:2, pullHourly:true, fetch, chains:[CHAIN.SOLANA],start:"2026-11-30",
  methodology:{
    Volume:"Gross input of each Lean AMM v1 or v2 swap leg, including routed calls. Excludes fundraising and third-party swap legs.",
    Fees:"Pool swap charges and the 5% Fair Launch settlement charge. Refunded contributions incur no fee.",
    UserFees:"Swap fees and successful launch fees.",
    SupplySideRevenue:"All v1 swap fees and the v2 LP portion including compounded fees.",
    Revenue:"V2 protocol share plus successful Fair Launch fees, accrued once at settlement.",
    ProtocolRevenue:"Protocol revenue includes treasury and buyback allocations. Fee withdrawals are excluded to avoid counting accrual twice.",
    HoldersRevenue:"No direct distribution is inferred from funding a buyback wallet.",
  },
  breakdownMethodology:{Fees:fees,UserFees:fees,Revenue:revenue,ProtocolRevenue:revenue,
    SupplySideRevenue:{[METRIC.LP_FEES]:"V1 and v2 fees accruing to LPs."}},
};
export default adapter;
