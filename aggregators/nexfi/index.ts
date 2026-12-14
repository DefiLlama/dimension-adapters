import asyncRetry from "async-retry";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { LifiDiamonds, LIFI_API_CHAINS, fetchVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { getDefaultDexTokensBlacklisted, getDefaultDexTokensWhitelisted } from "../../helpers/lists";
import { isCoreAsset } from "../../helpers/prices";
import { httpPost } from "../../utils/fetchURL";
import { formatAddress } from "../../utils/utils";

const START = '2026-10-18' // first NexFi swap

const LifiSwapEvent = "event LiFiGenericSwapCompleted(bytes32 indexed transactionId, string integrator, string referrer, address receiver, address fromAssetId, address toAssetId, uint256 fromAmount, uint256 toAmount)"
const LIFI_INTEGRATORS = ['swap-and-bridge']

// KyberSwap MetaAggregationRouterV2, same address on every chain (verified sources in aggregators/hsr.ts).
// The newer router 0x6868d319c8c9a78f7d39dc3602c5c917315132d7 emits a different swap event and is not decoded.
const KYBER_ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'
const KYBER_SOURCE = 'nexfi'
const KyberSwappedEvent = 'event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)'
const KyberClientDataEvent = 'event ClientData(bytes clientData)'

// CoW Protocol GPv2Settlement, same address on every chain (aggregators/cowswap)
const COW_SETTLEMENT = '0x9008D19f58AAbD9eD0D60971565AA8510560ab41'
const COW_APP_CODE = 'NexFi'
const COW_UID_BATCH = 128 // by_uids returns HTTP 413 above 128 uids (aggregators/pennysia)
const COW_OUTAGE_COOLDOWN_MS = 5 * 60 * 1000
const CowTradeEvent = 'event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)'

const NATIVE = ADDRESSES.null
const toAsset = (token: string) => {
  const address = formatAddress(token)
  return address === ADDRESSES.GAS_TOKEN_2 ? NATIVE : address
}
const isMajor = (chain: string, token: string) => token === NATIVE || isCoreAsset(chain, token)

// Same token rules as aggregators/jumper-exchange
const addLifiSwaps = async (options: FetchOptions, dailyVolume: any) => {
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    topic: '0x38eee76fd911eabac79da7af16053e809be0e12c8637f156e77e1af309b99537',
    eventAbi: LifiSwapEvent,
    maxBlockRange: 10000,
  });

  const blacklistedTokens = getDefaultDexTokensBlacklisted(options.chain)
  const whitelistedTokens = await getDefaultDexTokensWhitelisted({ chain: options.chain })

  logs.forEach((log: any) => {
    if (!LIFI_INTEGRATORS.includes(log.integrator)) return;
    const fromAsset = formatAddress(log.fromAssetId)
    const toAsset = formatAddress(log.toAssetId)
    if (blacklistedTokens.includes(fromAsset) || blacklistedTokens.includes(toAsset)) return;

    if (whitelistedTokens.length === 0 || whitelistedTokens.includes(fromAsset) || whitelistedTokens.includes(toAsset)) {
      dailyVolume.add(log.toAssetId, log.toAmount, 'LI.FI');
      return;
    }

    // never value native in: LI.FI's native-in fromAmount is declared by the caller
    if (toAsset === NATIVE || isCoreAsset(options.chain, toAsset)) {
      dailyVolume.add(log.toAssetId, log.toAmount, 'LI.FI');
    } else if (fromAsset !== NATIVE && isCoreAsset(options.chain, fromAsset)) {
      dailyVolume.add(log.fromAssetId, log.fromAmount, 'LI.FI');
    }
  });
}

// KyberSwap and CoW emit the amounts actually swapped: value each swap on its native or core-asset side
const addMajorSide = (options: FetchOptions, dailyVolume: any, label: string, sellToken: string, sellAmount: any, buyToken: string, buyAmount: any) => {
  const sell = toAsset(sellToken)
  const buy = toAsset(buyToken)
  if (isMajor(options.chain, sell)) dailyVolume.add(sell, sellAmount, label)
  else if (isMajor(options.chain, buy)) dailyVolume.add(buy, buyAmount, label)
}

const isNexfiClientData = (clientData: string) => {
  try {
    return JSON.parse(Buffer.from(clientData.slice(2), 'hex').toString('utf8'))?.Source === KYBER_SOURCE;
  } catch {
    return false;
  }
}

// The router emits Swapped, then ClientData, for every swap call (aggregators/hsr.ts)
const addKyberSwaps = async (options: FetchOptions, dailyVolume: any) => {
  const clientData: any[] = await options.getLogs({ target: KYBER_ROUTER, eventAbi: KyberClientDataEvent, onlyArgs: false });
  const nexfiTags = clientData.filter((log: any) => isNexfiClientData(log.args.clientData));
  if (!nexfiTags.length) return;

  const blocks = nexfiTags.map((log: any) => Number(log.blockNumber));
  const swapped: any[] = await options.getLogs({
    target: KYBER_ROUTER, eventAbi: KyberSwappedEvent, onlyArgs: false,
    fromBlock: Math.min(...blocks), toBlock: Math.max(...blocks),
  });

  const logs = [...swapped, ...nexfiTags].sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex));
  let swap: any = null;
  for (const log of logs) {
    if (log.args.spentAmount !== undefined) {
      swap = log;
    } else if (swap?.transactionHash === log.transactionHash) {
      addMajorSide(options, dailyVolume, 'KyberSwap', swap.args.srcToken, swap.args.spentAmount, swap.args.dstToken, swap.args.returnAmount);
      swap = null;
    }
  }
}

// api.cow.fi rate-limits the server (aggregators/pennysia): retry, then fail fast for a few minutes so the hourly job does not time out
let cowOutage: { error: unknown; until: number } | undefined;
const cowOrdersByUids = async (network: string, uids: string[]): Promise<any[]> => {
  if (cowOutage && Date.now() < cowOutage.until) throw cowOutage.error;
  try {
    return await asyncRetry(async () => {
      const rows = await httpPost(`https://api.cow.fi/${network}/api/v1/orders/by_uids`, uids, { timeout: 30_000 });
      if (!Array.isArray(rows)) throw new Error('nexfi: unexpected CoW orders response');
      const failed = rows.find((row: any) => row?.error);
      if (failed) throw new Error(`nexfi: CoW order lookup failed: ${JSON.stringify(failed.error).slice(0, 200)}`);
      return rows;
    }, { retries: 4, minTimeout: 2000, maxTimeout: 15_000, factor: 2, randomize: true });
  } catch (error) {
    cowOutage = { error, until: Date.now() + COW_OUTAGE_COOLDOWN_MS };
    throw error;
  }
}

const isNexfiAppData = (fullAppData?: string) => {
  try {
    return JSON.parse(fullAppData!)?.appCode === COW_APP_CODE;
  } catch {
    return false;
  }
}

const addCowSwaps = async (options: FetchOptions, dailyVolume: any, network: string) => {
  const trades: any[] = await options.getLogs({ target: COW_SETTLEMENT, eventAbi: CowTradeEvent });
  const uids = [...new Set(trades.map((trade: any) => trade.orderUid.toLowerCase()))];
  const nexfiUids = new Set<string>();
  for (let i = 0; i < uids.length; i += COW_UID_BATCH) {
    const rows = await cowOrdersByUids(network, uids.slice(i, i + COW_UID_BATCH));
    rows.forEach((row: any) => {
      const order = row?.order ?? row;
      if (isNexfiAppData(order?.fullAppData)) nexfiUids.add(order.uid.toLowerCase());
    });
  }

  trades.forEach((trade: any) => {
    if (!nexfiUids.has(trade.orderUid.toLowerCase())) return;
    addMajorSide(options, dailyVolume, 'CoW Swap', trade.sellToken, trade.sellAmount, trade.buyToken, trade.buyAmount);
  });
}

// NexFi's routes besides LI.FI; cowNetwork is CoW's order book name (api.cow.fi/<network>).
// No Mantle: aggregators/kyberswap marks it dead since 2026-02-16, before NexFi started.
const ROUTES: Record<string, { kyber?: boolean; cowNetwork?: string }> = {
  [CHAIN.ETHEREUM]: { kyber: true, cowNetwork: 'mainnet' },
  [CHAIN.BSC]: { kyber: true, cowNetwork: 'bnb' },
  [CHAIN.ARBITRUM]: { kyber: true, cowNetwork: 'arbitrum_one' },
  [CHAIN.POLYGON]: { kyber: true, cowNetwork: 'polygon' },
  [CHAIN.OPTIMISM]: { kyber: true },
  [CHAIN.AVAX]: { kyber: true, cowNetwork: 'avalanche' },
  [CHAIN.BASE]: { kyber: true, cowNetwork: 'base' },
  [CHAIN.LINEA]: { kyber: true, cowNetwork: 'linea' },
  [CHAIN.SONIC]: { kyber: true },
  [CHAIN.BERACHAIN]: { kyber: true },
  [CHAIN.RONIN]: { kyber: true },
  [CHAIN.UNICHAIN]: { kyber: true },
  [CHAIN.HYPERLIQUID]: { kyber: true },
  [CHAIN.PLASMA]: { kyber: true, cowNetwork: 'plasma' },
  [CHAIN.MONAD]: { kyber: true },
  [CHAIN.ROBINHOOD]: { kyber: true },
  [CHAIN.XDAI]: { cowNetwork: 'xdai' },
  [CHAIN.INK]: { cowNetwork: 'ink' },
}

const later = (a: string, b: string) => (a > b ? a : b);

const chainConfig: Record<string, { start: string; deadFrom?: string; kyber?: boolean; cowNetwork?: string }> = {};
for (const [chain, { start, deadFrom }] of Object.entries(LifiDiamonds))
  chainConfig[chain] = { start: later(start, START), deadFrom, ...ROUTES[chain] };

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const { kyber, cowNetwork } = chainConfig[options.chain];

  if (LIFI_API_CHAINS.includes(options.chain as CHAIN)) {
    // LI.FI analytics API, already in USD
    dailyVolume.addUSDValue(await fetchVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, LIFI_INTEGRATORS, [], 'same-chain'), 'LI.FI');
  } else {
    await addLifiSwaps(options, dailyVolume);
  }
  if (kyber) await addKyberSwaps(options, dailyVolume);
  if (cowNetwork) await addCowSwaps(options, dailyVolume, cowNetwork);

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  doublecounted: true, // every NexFi swap is executed by LI.FI, KyberSwap or CoW Protocol, which are listed themselves
  adapter: chainConfig,
  methodology: {
    Volume: 'Value of same-chain swaps made on NexFi and routed through LI.FI, KyberSwap or CoW Swap. Swaps through Velora and Jupiter are excluded because they carry no NexFi identifier.',
  },
  breakdownMethodology: {
    Volume: {
      'LI.FI': 'Same-chain swaps routed through the LI.FI diamond with the NexFi integrator id "swap-and-bridge".',
      'KyberSwap': 'Swaps through the KyberSwap MetaAggregationRouterV2 tagged with the NexFi client source "nexfi", valued on the native or core-asset side.',
      'CoW Swap': 'CoW Protocol orders placed through NexFi (app code "NexFi"), valued on the native or core-asset side.',
    },
  },
};

export default adapter;
