import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { fetchTransfersFromLIFIAPI, LifiDiamonds, LifiFeeCollectors, LifiTransfer } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import { DefaultDexTokensBlacklisted } from "../../helpers/lists";
import { addTokensReceived, nullAddress } from "../../helpers/token";
import { JumperFeeStart, JumperIntegrators } from "../lifi/feeSources";

const SwapFee = 'Swap Fees';
const BridgeFee = 'Bridge Fees';
const DirectFee = 'Direct Integration Fees';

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

// Providers Jumper integrates directly (not through LI.FI) pay its fee to this wallet, so these fees are not in the LI.FI
// API. LI.FI fees go to another wallet, 0x26AB8F21E4C179627D96a34f799002177224F4d1, and stay counted from the API above.
const DirectFeeWallet = '0xfEb7CDa5629Ad2EF4E55725E18385e625879Fd74';
const DirectFeeStart = '2026-12-01';
// Arbitrum is left out: it is where the collected fees are swept to
const DirectFeeChains: string[] = [CHAIN.BASE, CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.ROBINHOOD, CHAIN.HYPERLIQUID, CHAIN.AVAX, CHAIN.POLYGON];
// Relay pays its app fees (https://api.relay.link/app-fees/<wallet>/claims) from its solver: listed under bridges, every
// other provider under swaps
const RelaySolver = '0xf70da97812cb96acdf810712aa562db8dfa3dbef';

// Jumper swaps and bridges the collected fees back to the same wallet. Those transfers all go through LI.FI, so their
// transactions are left out. A bridge can land in a later window than it was sent in, hence the one-day lookback.
const sweepTxs = new Map<string, Promise<Set<string>>>();
const getSweepTxs = (start: number, end: number): Promise<Set<string>> => {
  const key = `${start}-${end}`;
  if (!sweepTxs.has(key)) {
    if (sweepTxs.size >= 24) sweepTxs.delete(sweepTxs.keys().next().value!);
    sweepTxs.set(key, fetchTransfersFromLIFIAPI(start - 24 * 3600, end, [], undefined, DirectFeeWallet)
      .then((transfers) => new Set(transfers.flatMap((transfer) => [transfer.sending.txHash, transfer.receiving.txHash])
        .filter((hash) => hash !== undefined).map((hash) => hash.toLowerCase())))
      .catch((error) => {
        sweepTxs.delete(key);
        throw error;
      }));
  }
  return sweepTxs.get(key)!;
};

const getDirectFees = async (options: FetchOptions, category: 'swap' | 'bridge') => {
  const sweeps = await getSweepTxs(options.startTimestamp, options.endTimestamp);
  // the diamond only pays this wallet its own swaps, and mints are CCTP bridges
  const notFees = [nullAddress, LifiDiamonds[options.chain].id.toLowerCase()];
  return addTokensReceived({
    options,
    target: DirectFeeWallet,
    logFilter: (log) => !notFees.includes(log.from) && (log.from === RelaySolver) === (category === 'bridge')
      && !sweeps.has(String(log.transactionHash).toLowerCase()),
  });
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

  if (DirectFeeChains.includes(options.chain) && options.dateString >= DirectFeeStart)
    dailyFees.add(await getDirectFees(options, category), DirectFee);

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
    Fees: `Jumper platform fees (0-5 bps depending on the assets) paid by users on ${product}, and the fees providers integrated directly by Jumper pay to its fee wallet.`,
    Revenue: 'All fees are kept by Jumper.',
    ProtocolRevenue: 'All fees are kept by Jumper.',
  },
  breakdownMethodology: {
    Fees: {
      [label]: `Jumper platform fees on ${product}.`,
      [DirectFee]: `Fees on ${product} from providers Jumper integrates directly, counted when they reach Jumper's fee wallet, without Jumper's own transfers between chains.`,
    },
    Revenue: {
      [label]: `Jumper platform fees on ${product}.`,
      [DirectFee]: `Fees on ${product} from providers Jumper integrates directly, counted when they reach Jumper's fee wallet, without Jumper's own transfers between chains.`,
    },
    ProtocolRevenue: {
      [label]: `Jumper platform fees on ${product}.`,
      [DirectFee]: `Fees on ${product} from providers Jumper integrates directly, counted when they reach Jumper's fee wallet, without Jumper's own transfers between chains.`,
    },
  },
  };
};

export default createJumperFeeAdapter('swap');
