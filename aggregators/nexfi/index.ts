import asyncRetry from "async-retry";
import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { LifiDiamonds, LIFI_API_CHAINS, fetchVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { getDefaultDexTokensBlacklisted, getDefaultDexTokensWhitelisted } from "../../helpers/lists";
import { isCoreAsset } from "../../helpers/prices";
import { nullAddress } from "../../helpers/token";
import { httpPost } from "../../utils/fetchURL";
import { formatAddress } from "../../utils/utils";

// NexFi (https://nexfiapp.com) compares routes from several providers for every same-chain swap and lets the user pick one.
// Every route that carries a NexFi identifier on-chain (or in the provider's public order book) is counted, all with the
// same token-valuation rule (the one of the LI.FI / Jumper adapters):
//  - LI.FI: integrator id "swap-and-bridge" in LiFiGenericSwapCompleted (same logic as aggregators/jumper-exchange).
//  - KyberSwap: NexFi sends source "nexfi" to route/build, the MetaAggregationRouterV2 writes it into its ClientData event
//    ({"Source":"nexfi",...}); swaps are matched like aggregators/hsr.ts and aggregators/trnch.
//  - CoW Swap: NexFi signs every order with app data appCode "NexFi"; the order uid comes from the settlement's Trade event
//    and the app data from CoW's public order book (api.cow.fi orders/by_uids), like aggregators/pennysia.
// Not counted, because nothing on-chain or in a public API names NexFi (Relay is only used for bridges, see
// bridge-aggregators/nexfi):
//  - Velora Delta: orders are signed with partnerAndFee = 512 (no partner address, no fee); the partner name "nexfi" is only
//    sent to Velora's quote API and is not stored with the order.
//  - Jupiter (Solana): NexFi runs Jupiter without a platform fee account during its free beta, so swaps carry no NexFi mark.
//  - KyberSwap swaps executed by the newer router 0x6868d319c8c9a78f7d39dc3602c5c917315132d7: it emits ClientData too, but
//    a different swap event than the MetaAggregationRouterV2 and no adapter in this repo decodes it yet.
// LI.FI routes internally through KyberSwap carry {"Source":"li.fi"} in ClientData, so nothing is counted twice here.
const START = '2026-10-18' // first NexFi swap

// LI.FI diamond event, helpers/aggregators/lifi.ts
const LifiSwapEvent = "event LiFiGenericSwapCompleted(bytes32 indexed transactionId, string integrator, string referrer, address receiver, address fromAssetId, address toAssetId, uint256 fromAmount, uint256 toAmount)"
const LIFI_INTEGRATORS = ['swap-and-bridge']

// KyberSwap MetaAggregationRouterV2, same address on every chain (see aggregators/hsr.ts for the verified source links).
// NexFi only accepts routes on this router (or the newer one above) before it lets the wallet sign.
const KYBER_ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'
const KYBER_SOURCE = 'nexfi'
const KyberSwappedEvent = 'event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)'
const KyberClientDataEvent = 'event ClientData(bytes clientData)'

// CoW Protocol GPv2Settlement, same address on every chain (aggregators/cowswap)
const COW_SETTLEMENT = '0x9008D19f58AAbD9eD0D60971565AA8510560ab41'
const COW_APP_CODE = 'NexFi'
const CowTradeEvent = 'event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)'

const NATIVE = nullAddress
const KYBER_NATIVE = ADDRESSES.GAS_TOKEN_2.toLowerCase() // 0xeeee... placeholder used by KyberSwap and CoW for the native coin
const normalizeToken = (token: string) => {
  const t = formatAddress(token)
  return t === KYBER_NATIVE ? NATIVE : t
}


// One valuation rule for every route (as aggregators/jumper-exchange and aggregators/lifi): skip blacklisted tokens,
// count the output when one side is on the chain's token list, otherwise count the output if it is the native coin or a
// core asset, else the input if it is the native coin or a core asset (so e.g. ETH -> unlisted token is not dropped).
type TokenRules = { blacklisted: string[]; whitelisted: string[] }
const addSwap = (options: FetchOptions, dailyVolume: any, rules: TokenRules, label: string,
  fromToken: string, fromAmount: any, toToken: string, toAmount: any) => {
  const fromAsset = normalizeToken(fromToken)
  const toAsset = normalizeToken(toToken)
  if (rules.blacklisted.includes(fromAsset) || rules.blacklisted.includes(toAsset)) return;

  if (rules.whitelisted.length === 0 || rules.whitelisted.includes(fromAsset) || rules.whitelisted.includes(toAsset)) {
    dailyVolume.add(toAsset, toAmount, label);
    return;
  }

  if (toAsset === NATIVE || isCoreAsset(options.chain, toAsset)) {
    dailyVolume.add(toAsset, toAmount, label);
  } else if (fromAsset === NATIVE || isCoreAsset(options.chain, fromAsset)) {
    dailyVolume.add(fromAsset, fromAmount, label);
  }
}

const addLifiSwaps = async (options: FetchOptions, dailyVolume: any, rules: TokenRules) => {
  const logs: any[] = await options.getLogs({
    target: LifiDiamonds[options.chain].id,
    topic: '0x38eee76fd911eabac79da7af16053e809be0e12c8637f156e77e1af309b99537',
    eventAbi: LifiSwapEvent,
    maxBlockRange: 10000,
  });
  logs.forEach((log: any) => {
    if (!LIFI_INTEGRATORS.includes(log.integrator)) return;
    addSwap(options, dailyVolume, rules, 'LI.FI', log.fromAssetId, log.fromAmount, log.toAssetId, log.toAmount);
  });
}

const isNexfiClientData = (clientData: string) => {
  try {
    const json = JSON.parse(Buffer.from(String(clientData).slice(2), 'hex').toString('utf8'));
    return (json?.Source ?? json?.source) === KYBER_SOURCE;
  } catch {
    return false; // ClientData of another integrator that is not JSON
  }
}

// The router emits Swapped and then ClientData for every swap call, so each NexFi ClientData belongs to the Swapped
// right before it in the same transaction (aggregators/hsr.ts)
const addKyberSwaps = async (options: FetchOptions, dailyVolume: any, rules: TokenRules) => {
  const clientData: any[] = await options.getLogs({ target: KYBER_ROUTER, eventAbi: KyberClientDataEvent, onlyArgs: false });
  const nexfiTags = clientData.filter((log: any) => isNexfiClientData(log.args.clientData));
  if (!nexfiTags.length) return;

  const blocks = nexfiTags.map((log: any) => Number(log.blockNumber));
  const swapped: any[] = await options.getLogs({
    target: KYBER_ROUTER, eventAbi: KyberSwappedEvent, onlyArgs: false,
    fromBlock: Math.min(...blocks), toBlock: Math.max(...blocks),
  });

  const nexfiTxs = new Set(nexfiTags.map((log: any) => log.transactionHash.toLowerCase()));
  const logsByTx = new Map<string, any[]>();
  for (const log of [...swapped, ...clientData]) {
    const tx = log.transactionHash.toLowerCase();
    if (!nexfiTxs.has(tx)) continue;
    if (!logsByTx.has(tx)) logsByTx.set(tx, []);
    logsByTx.get(tx)!.push(log);
  }

  for (const [tx, logs] of logsByTx) {
    logs.sort((a, b) => Number(a.logIndex) - Number(b.logIndex));
    let swap: any = null;
    for (const log of logs) {
      if (log.args.spentAmount !== undefined) {
        swap = log.args;
        continue;
      }
      if (isNexfiClientData(log.args.clientData)) {
        if (!swap) throw new Error(`nexfi: KyberSwap ClientData without a preceding Swapped in ${tx}`);
        addSwap(options, dailyVolume, rules, 'KyberSwap', swap.srcToken, swap.spentAmount, swap.dstToken, swap.returnAmount);
      }
      swap = null;
    }
  }
}

// CoW's order book: up to 128 uids per by_uids request (256 return HTTP 413, see aggregators/pennysia).
// On repeated failures later calls for the same network fail fast for a few minutes so the hourly job does not time out;
// other networks keep fetching. Failed hours are re-run.
const COW_UID_BATCH = 128;
const COW_OUTAGE_COOLDOWN_MS = 5 * 60 * 1000;
const cowOutages: Record<string, { error: unknown; until: number }> = {};

const cowOrdersByUids = async (network: string, uids: string[]): Promise<any[]> => {
  const outage = cowOutages[network];
  if (outage && Date.now() < outage.until) throw outage.error;
  try {
    return await asyncRetry(
      async () => {
        const rows = await httpPost(`https://api.cow.fi/${network}/api/v1/orders/by_uids`, uids, { timeout: 30_000 });
        if (!Array.isArray(rows)) throw new Error('nexfi: unexpected CoW orders response');
        // Unknown uids are simply left out of the response; an entry with an error object means the order could not be
        // loaded, so retry (and fail the hour if it persists) instead of silently missing a NexFi order.
        const failed = rows.find((row: any) => row?.error);
        if (failed) throw new Error(`nexfi: CoW order lookup failed: ${JSON.stringify(failed.error).slice(0, 200)}`);
        return rows;
      },
      { retries: 4, minTimeout: 2000, maxTimeout: 15_000, factor: 2, randomize: true },
    );
  } catch (error) {
    cowOutages[network] = { error, until: Date.now() + COW_OUTAGE_COOLDOWN_MS };
    throw error;
  }
}

const isNexfiAppData = (fullAppData: any) => {
  if (typeof fullAppData !== 'string') return false;
  try {
    return JSON.parse(fullAppData)?.appCode === COW_APP_CODE;
  } catch {
    return false;
  }
}

const addCowSwaps = async (options: FetchOptions, dailyVolume: any, rules: TokenRules, network: string) => {
  const trades: any[] = await options.getLogs({ target: COW_SETTLEMENT, eventAbi: CowTradeEvent, onlyArgs: false });
  if (!trades.length) return;

  const uids = [...new Set(trades.map((log: any) => String(log.args.orderUid).toLowerCase()))];
  const nexfiUids = new Set<string>();
  for (let i = 0; i < uids.length; i += COW_UID_BATCH) {
    const rows = await cowOrdersByUids(network, uids.slice(i, i + COW_UID_BATCH));
    for (const row of rows) {
      const order = row?.order ?? row;
      if (order?.uid && isNexfiAppData(order.fullAppData)) nexfiUids.add(String(order.uid).toLowerCase());
    }
  }

  for (const log of trades) {
    const t = log.args;
    if (!nexfiUids.has(String(t.orderUid).toLowerCase())) continue;
    addSwap(options, dailyVolume, rules, 'CoW Swap', t.sellToken, t.sellAmount, t.buyToken, t.buyAmount);
  }
}

// NexFi routes besides LI.FI on a chain:
//  - kyber: NexFi offers KyberSwap there (same list as NexFi's KyberSwap integration). Mantle is left out: KyberSwap no longer
//    serves it (aggregators/kyberswap marks it dead since 2026-02-16, before NexFi started).
//  - cowNetwork: NexFi offers CoW Swap there; CoW's order book network name (https://api.cow.fi/<network>/api/v1).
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

// One entry per chain LI.FI serves (which already includes every chain in ROUTES): lifecycle plus NexFi's other routes there.
// The LI.FI diamond address stays in the shared helper (LifiDiamonds[chain].id). A chain LI.FI dropped stays live while NexFi
// still offers KyberSwap or CoW Swap there.
type ChainConfig = { start: string; deadFrom?: string; kyber: boolean; cowNetwork?: string }
const chainConfig = Object.keys(LifiDiamonds).reduce((acc, chain) => {
  const kyber = !!ROUTES[chain]?.kyber;
  const cowNetwork = ROUTES[chain]?.cowNetwork;
  return {
    ...acc,
    [chain]: {
      start: later(LifiDiamonds[chain].start, START),
      deadFrom: kyber || cowNetwork ? undefined : LifiDiamonds[chain].deadFrom,
      kyber,
      cowNetwork,
    },
  }
}, {} as Record<string, ChainConfig>);

const fetch: any = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = options.createBalances();
  const lifiViaApi = LIFI_API_CHAINS.includes(options.chain as CHAIN);
  const { kyber, cowNetwork } = chainConfig[options.chain];

  if (lifiViaApi) {
    // LI.FI analytics API, already in USD
    dailyVolume.addUSDValue(await fetchVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, LIFI_INTEGRATORS, [], 'same-chain'), 'LI.FI');
    if (!kyber && !cowNetwork) return { dailyVolume } as any;
  }

  const rules: TokenRules = {
    blacklisted: getDefaultDexTokensBlacklisted(options.chain),
    whitelisted: await getDefaultDexTokensWhitelisted({ chain: options.chain }),
  };
  if (!lifiViaApi) await addLifiSwaps(options, dailyVolume, rules);
  if (kyber) await addKyberSwaps(options, dailyVolume, rules);
  if (cowNetwork) await addCowSwaps(options, dailyVolume, rules, cowNetwork);

  return { dailyVolume } as any;
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  doublecounted: true, // every NexFi swap is executed by LI.FI, KyberSwap or CoW Protocol, which are listed themselves
  adapter: chainConfig,
  methodology: {
    Volume: 'Value of same-chain swaps made on NexFi and routed through LI.FI (integrator id "swap-and-bridge"), KyberSwap (client source "nexfi" in the router ClientData event) or CoW Swap (orders with app code "NexFi"), valued on the same token side as the LI.FI adapter. Velora and Jupiter swaps are excluded because they carry no NexFi identifier.',
  },
  breakdownMethodology: {
    Volume: {
      'LI.FI': 'Same-chain swaps routed through the LI.FI diamond with the NexFi integrator id "swap-and-bridge".',
      'KyberSwap': 'Swaps routed through the KyberSwap MetaAggregationRouterV2 with the NexFi client source "nexfi".',
      'CoW Swap': 'CoW Protocol orders signed through NexFi (app code "NexFi"), settled by the GPv2Settlement contract.',
    },
  },
};

export default adapter;
