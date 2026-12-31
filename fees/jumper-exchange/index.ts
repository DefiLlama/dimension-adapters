import { Balances } from "@defillama/sdk";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { getJumperSweepTxs, getJumperWalletFees, JUMPER_FEE_WALLETS, JUMPER_TREASURY } from "../../helpers/aggregators/jumper";
import { fetchTransfersFromLIFIAPI, LifiDiamonds, LifiFeeCollectors, LifiTransfer } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import { DefaultDexTokensBlacklisted } from "../../helpers/lists";
import { addTokensReceived, getETHReceived, nullAddress } from "../../helpers/token";
import { JumperFeeStart, JumperIntegrators } from "../lifi/feeSources";

const SwapFee = 'Swap Fees';
const BridgeFee = 'Bridge Fees';
const DirectFee = 'Direct Integration Fees';

// LI.FI API 'LIFI Fixed Fee' leg, equal to FeesForwarded per tx on EVM. Fee wallets: solana 34FKjAdVcTax2DHqV2XnbXa9J3zmyKcFuFKWbcmgxjgm,
// bitcoin bc1qn2cstnjlvhxf60j3ujeyq0h0rqc7kklap8j94g, sui 0x90efcc7705e4b7753d79ae6c7430b9cb91c40ff281bc259c82f537f60be268a6
const ApiFeeName = 'LIFI Fixed Fee';

// refunded bridges report the source chain as receiving chain
const getCategory = (transfer: LifiTransfer) =>
  transfer.receiving.chainId === transfer.sending.chainId && transfer.substatus !== 'REFUNDED' ? 'swap' : 'bridge';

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

// Since this day, LI.FI fees on EVM chains are what the LI.FI fee wallet pays to Jumper's treasury: USDC on Arbitrum, where
// the fees of every EVM chain are swept to. Fees on other chains go to other wallets and still come from the LI.FI API.
const PayoutStart = '2026-12-01';
const NonEvmChains: string[] = [CHAIN.BITCOIN, CHAIN.SOLANA, CHAIN.SUI, CHAIN.TRON];

// A payout mixes swap and bridge fees: it is split like the EVM fees charged in the 24 hours before the window's end
const getPayoutShare = async (end: number, category: 'swap' | 'bridge') => {
  const nonEvmIds = NonEvmChains.map((chain) => Number(LifiDiamonds[chain].chainId ?? LifiDiamonds[chain].id));
  const usd = { swap: 0, bridge: 0 };
  for (const transfer of await getJumperTransfers(end - 24 * 3600, end)) {
    if (nonEvmIds.includes(transfer.sending.chainId)) continue;
    for (const fee of transfer.feeCosts ?? []) if (fee.name === ApiFeeName) usd[getCategory(transfer)] += Number(fee.amountUSD) || 0;
  }
  if (!(usd.swap + usd.bridge > 0)) throw new Error('Jumper: no LI.FI fees to split the treasury payout by');
  return usd[category] / (usd.swap + usd.bridge);
};

const addPayouts = async (options: FetchOptions, category: 'swap' | 'bridge', dailyFees: Balances) => {
  const payouts = await addTokensReceived({ options, target: JUMPER_TREASURY, fromAddressFilter: JUMPER_FEE_WALLETS.lifi, token: ADDRESSES.arbitrum.USDC_CIRCLE });
  if (!Object.keys(payouts.getBalances()).length) return;
  dailyFees.add(payouts.clone(await getPayoutShare(options.endTimestamp, category)), category === 'bridge' ? BridgeFee : SwapFee);
};

// Providers Jumper integrates directly (not through LI.FI) pay its fee to the direct fee wallet, so these fees are not in
// the LI.FI API.
const DirectFeeStart = '2026-12-01';
const DirectFeeChains: string[] = [CHAIN.BASE, CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.ROBINHOOD, CHAIN.HYPERLIQUID, CHAIN.AVAX, CHAIN.POLYGON];
// Arbitrum is where the collected fees are swept to as USDC, so only native tokens are counted there
const DirectNativeFeeChains: string[] = [...DirectFeeChains, CHAIN.ARBITRUM];
// Relay pays its app fees (https://api.relay.link/app-fees/<wallet>/claims) from its solver, in USDC: listed under
// bridges, every other provider under swaps
const RelaySolver = '0xf70da97812cb96acdf810712aa562db8dfa3dbef';

const addDirectFees = async (options: FetchOptions, category: 'swap' | 'bridge', dailyFees: Balances) => {
  if (options.dateString < DirectFeeStart) return;
  const wallet = JUMPER_FEE_WALLETS.direct;
  if (DirectFeeChains.includes(options.chain)) {
    // mints are CCTP bridges of already collected fees
    dailyFees.add(await getJumperWalletFees(options, wallet, (from) => from !== nullAddress && (from === RelaySolver) === (category === 'bridge')), DirectFee);
  }
  if (category === 'swap' && DirectNativeFeeChains.includes(options.chain)) {
    const sweeps = await getJumperSweepTxs(wallet, options.startTimestamp, options.endTimestamp);
    dailyFees.add(await getETHReceived({
      options,
      target: wallet,
      notFromSenders: [...Object.values(JUMPER_FEE_WALLETS), LifiDiamonds[options.chain].id],
      notTxFromSenders: Object.values(JUMPER_FEE_WALLETS),
      notInTxs: [...sweeps].filter((hash) => /^0x[0-9a-f]{64}$/.test(hash)),
    }), DirectFee);
  }
};

const fetch = (category: 'swap' | 'bridge') => async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const blacklist = new Set((DefaultDexTokensBlacklisted[options.chain] ?? []).map((token) => token.toLowerCase()));
  const label = category === 'bridge' ? BridgeFee : SwapFee;
  const chainId = Number(LifiDiamonds[options.chain].chainId ?? LifiDiamonds[options.chain].id);

  const isPayout = options.dateString >= PayoutStart && !NonEvmChains.includes(options.chain);
  if (isPayout && options.chain === CHAIN.ARBITRUM) await addPayouts(options, category, dailyFees);

  for (const transfer of isPayout ? [] : await getJumperTransfers(options.startTimestamp, options.endTimestamp)) {
    if (transfer.sending.chainId !== chainId) continue;
    if (getCategory(transfer) !== category) continue;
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

  await addDirectFees(options, category, dailyFees);

  return { dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
};

export const createJumperFeeAdapter = (category: 'swap' | 'bridge'): SimpleAdapter => {
  const label = category === 'bridge' ? BridgeFee : SwapFee;
  const product = category === 'bridge' ? 'bridges' : 'swaps';
  return {
  version: 2,
  pullHourly: true,
  dependencies: category === 'swap' ? [Dependencies.ALLIUM] : [],
  fetch: fetch(category),
  // chains launched after JumperFeeStart (Arc) start at their own fee collector start
  adapter: Object.fromEntries(FeeChains.map((chain) => {
    const chainStart = LifiFeeCollectors[chain]?.start;
    return [chain, { start: chainStart && chainStart > JumperFeeStart ? chainStart : JumperFeeStart, deadFrom: getDeadFrom(chain) }];
  })),
  methodology: {
    Fees: `Jumper platform fees (0-5 bps depending on the assets) paid by users on ${product}, and the fees providers integrated directly by Jumper pay to its fee wallet. Since 2026-12-01 platform fees on EVM chains are counted when Jumper's LI.FI fee wallet pays them to its treasury on Arbitrum, split between swaps and bridges like the fees charged in the previous 24 hours.`,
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
