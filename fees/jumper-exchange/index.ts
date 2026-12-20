import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { fetchTransfersFromLIFIAPI, LifiDiamonds, LifiFeeCollectors, LifiTransfer } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import { DefaultDexTokensBlacklisted } from "../../helpers/lists";
import { JumperFeeStart, JumperIntegrators } from "../lifi/feeSources";

const SwapFee = 'Swap Fees';
const BridgeFee = 'Bridge Fees';

// LI.FI API 'LIFI Fixed Fee' leg, equal to FeesForwarded per tx on EVM. Fee wallets: solana 34FKjAdVcTax2DHqV2XnbXa9J3zmyKcFuFKWbcmgxjgm,
// bitcoin bc1qn2cstnjlvhxf60j3ujeyq0h0rqc7kklap8j94g, sui 0x90efcc7705e4b7753d79ae6c7430b9cb91c40ff281bc259c82f537f60be268a6
const ApiFeeName = 'LIFI Fixed Fee';

const getDeadFrom = (chain: string) => LifiFeeCollectors[chain]?.deadFrom ?? LifiDiamonds[chain].deadFrom;
// chains that stopped before Jumper's first fee are left out
const FeeChains = Object.keys(LifiDiamonds).filter((chain) => {
  const deadFrom = getDeadFrom(chain);
  return !deadFrom || deadFrom > JumperFeeStart;
});

// The diamond's events carry a blank integrator since 2026-12-16, so Jumper's transfers come from the LI.FI API.
// One all-chain query per window, shared by both listings (li.quest: 100 req/min).
const jumperTransfers = new Map<string, Promise<LifiTransfer[]>>();
const getJumperTransfers = (start: number, end: number): Promise<LifiTransfer[]> => {
  const key = `${start}-${end}`;
  if (!jumperTransfers.has(key)) {
    if (jumperTransfers.size >= 24) jumperTransfers.delete(jumperTransfers.keys().next().value!);
    jumperTransfers.set(key, fetchTransfersFromLIFIAPI(start, end, [...JumperIntegrators]).catch((error) => {
      jumperTransfers.delete(key);
      throw error;
    }));
  }
  return jumperTransfers.get(key)!;
};

const fetch = (category: 'swap' | 'bridge') => async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const blacklist = new Set((DefaultDexTokensBlacklisted[options.chain] ?? []).map((token) => token.toLowerCase()));
  const label = category === 'bridge' ? BridgeFee : SwapFee;
  const chainId = Number(LifiDiamonds[options.chain].chainId ?? LifiDiamonds[options.chain].id);

  for (const transfer of await getJumperTransfers(options.startTimestamp, options.endTimestamp)) {
    if (transfer.sending.chainId !== chainId) continue;
    // refunded bridges report the source chain as receiving chain
    const kind = transfer.receiving.chainId === chainId && transfer.substatus !== 'REFUNDED' ? 'swap' : 'bridge';
    if (kind !== category) continue;
    for (const fee of transfer.feeCosts ?? []) {
      let token = fee.token.address;
      if (fee.name !== ApiFeeName || blacklist.has(token.toLowerCase())) continue;
      // API native-asset ids
      if (options.chain === CHAIN.BITCOIN) {
        dailyFees.addCGToken('bitcoin', Number(fee.amount) / 1e8, label);
        continue;
      }
      if (options.chain === CHAIN.SOLANA && token === '11111111111111111111111111111111') token = ADDRESSES.solana.SOL;
      if (options.chain === CHAIN.SUI && /^0x0*2::sui::SUI$/.test(token)) token = ADDRESSES.sui.SUI;
      dailyFees.add(token, fee.amount, label);
    }
  }

  return { dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
};

export const createJumperFeeAdapter = (category: 'swap' | 'bridge'): SimpleAdapter => {
  const label = category === 'bridge' ? BridgeFee : SwapFee;
  const product = category === 'bridge' ? 'bridges' : 'swaps';
  return {
  version: 2,
  pullHourly: true,
  fetch: fetch(category),
  // chains launched after JumperFeeStart (Arc) start at their own fee collector start
  adapter: Object.fromEntries(FeeChains.map((chain) => {
    const chainStart = LifiFeeCollectors[chain]?.start;
    return [chain, { start: chainStart && chainStart > JumperFeeStart ? chainStart : JumperFeeStart, deadFrom: getDeadFrom(chain) }];
  })),
  methodology: {
    Fees: `Jumper platform fees (0-5 bps depending on the assets) paid by users on ${product}.`,
    Revenue: 'All platform fees are kept by Jumper.',
    ProtocolRevenue: 'All platform fees are kept by Jumper.',
  },
  breakdownMethodology: {
    Fees: {
      [label]: `Jumper platform fees on ${product}.`,
    },
    Revenue: {
      [label]: `Jumper platform fees on ${product}.`,
    },
    ProtocolRevenue: {
      [label]: `Jumper platform fees on ${product}.`,
    },
  },
  };
};

export default createJumperFeeAdapter('swap');
