import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI, LifiDiamonds, LifiTransfer, LIFI_UNSUPPORTED_CHAINS, MAX_TRANSFER_USD } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// INOLAH (https://inolah.com) is a self-custodial wallet whose swaps are routed through LI.FI.
// Its LI.FI integrator ids: "InoSwap.org" (first releases) and "inolah".
// They can be checked on https://li.quest/v2/analytics/transfers?integrator=InoSwap.org
const INTEGRATORS = ["inolah", "InoSwap.org"];
const START = "2026-12-11"; // first INOLAH swap: 0x7ed7c204d0066f0a6308fcf0b9e248283a17bcf56356ab5bd1dc0701f22d6160 on Cronos
const INTEGRATOR_FEES = "LI.FI Integrator Fees";
const SOLANA_NATIVE = "11111111111111111111111111111111"; // LI.FI's id for SOL

// The LI.FI analytics API is used on every chain: it carries the integrator id and INOLAH's exact share of each fee,
// and Cronos, where INOLAH started, is already routed through it (LIFI_API_CHAINS).
// One all-chain query per window, shared by the chains (li.quest is rate limited)
const windows = new Map<string, Promise<LifiTransfer[]>>();
const getTransfers = (start: number, end: number) => {
  const key = `${start}-${end}`;
  if (!windows.has(key)) {
    if (windows.size >= 24) windows.delete(windows.keys().next().value!);
    windows.set(key, fetchTransfersFromLIFIAPI(start, end, INTEGRATORS).catch((error) => {
      windows.delete(key);
      throw error;
    }));
  }
  return windows.get(key)!;
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const { chainId, id } = LifiDiamonds[options.chain];
  const lifiChainId = Number(chainId ?? (id.startsWith("0x") ? options.api.chainId : id));

  for (const { sending, receiving, substatus, feeCosts } of await getTransfers(options.startTimestamp, options.endTimestamp)) {
    // same-chain swaps only; a refunded bridge reports its source chain as receiving chain
    if (sending.chainId !== lifiChainId || receiving.chainId !== lifiChainId || substatus === "REFUNDED") continue;
    const amountUSD = Number(sending.amountUSD);
    if (amountUSD > MAX_TRANSFER_USD) continue; // corrupt amountUSD, same rule as the LI.FI listing
    dailyVolume.addUSDValue(amountUSD);

    for (const { feeSplit, token } of feeCosts ?? []) {
      if (!feeSplit || feeSplit.integratorFee === "0") continue;
      if (options.chain === CHAIN.BITCOIN) dailyFees.addCGToken("bitcoin", Number(feeSplit.integratorFee) / 1e8, INTEGRATOR_FEES);
      else dailyFees.add(token.address === SOLANA_NATIVE ? ADDRESSES.solana.SOL : token.address, feeSplit.integratorFee, INTEGRATOR_FEES);
    }
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const chainConfig: Record<string, { start: string }> = {};
for (const [chain, { start, deadFrom }] of Object.entries(LifiDiamonds))
  if (!deadFrom && !LIFI_UNSUPPORTED_CHAINS.includes(chain)) chainConfig[chain] = { start: start > START ? start : START };

const feeBreakdown = { [INTEGRATOR_FEES]: "Integrator fee INOLAH adds to swaps routed through LI.FI. LI.FI's own share is excluded." };

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  doublecounted: true, // every INOLAH swap is executed by LI.FI, which is listed itself
  adapter: chainConfig,
  methodology: {
    Volume: "USD value of same-chain swaps made in INOLAH and routed through LI.FI.",
    Fees: "Integrator fee paid by users on those swaps. LI.FI's own share is excluded.",
    UserFees: "Users pay the full integrator fee.",
    Revenue: "INOLAH keeps all integrator fees.",
    ProtocolRevenue: "INOLAH keeps all integrator fees.",
  },
  breakdownMethodology: { Fees: feeBreakdown, UserFees: feeBreakdown, Revenue: feeBreakdown, ProtocolRevenue: feeBreakdown },
};

export default adapter;
