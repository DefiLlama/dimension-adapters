import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getTransactionsWithRetry, getTxReceiptsWithRetry } from "../../helpers/getTxReceipts";

// TRNCH (https://www.trnch.fun) is a memecoin card game on Robinhood Chain and Elysium whose swap screen routes
// trades through LI.FI, KyberSwap, 0x, Uniswap, SushiSwap, 1inch (Robinhood Chain) and LI.FI, KyberSwap, 0x,
// Nordstern (Elysium). Every swap is executed by the router's own contract, so this listing is double counted
// with those routers' listings.

// Robinhood Chain contracts
// LI.FI diamond: helpers/aggregators/lifi.ts (LifiDiamonds), lifinance/contracts deployments
export const LIFI_DIAMOND = '0xB477751B76CF82d00a686A1232f5fCD772414Af3';
// KyberSwap MetaAggregationRouterV2, `to` of TRNCH swaps, e.g. 0x59d5c8341924f1a2f988b6b86f29dae534ffbaec8407e6aa44ae32209c9f4134
export const KYBER_ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5';
// 0x AllowanceHolder (Cancun), returned as allowance target by the 0x Swap API on Robinhood Chain
export const ZEROX_ALLOWANCE_HOLDER = '0x0000000000001fF3684f28c67538d4D072C22734';
// Uniswap Universal Router, returned by the Uniswap Trading API on Robinhood Chain
export const UNISWAP_UNIVERSAL_ROUTER = '0x8876789976dEcBfCbBbe364623C63652db8C0904';
// Uniswap Universal Router returned by the Uniswap Trading API since 2026-10-25, e.g. 0x99275bef793fb2453f573008e5d818f6127f7b22ec0402cb2c95bbf5ae5695b6
export const UNISWAP_UNIVERSAL_ROUTER_2 = '0x204FAca1764B154221e35c0d20aBb3c525710498';
// SushiSwap RedSnwapper, `to` of TRNCH swaps routed through the Sushi swap API, e.g. 0x2373b2fe98ff375e266b38c77abc4f517e964494da073d382cd6196fe41ffd4c
export const SUSHI_ROUTER = '0x8E6fD69A77e88ee20Ba4B4fBd59DfCDA3EC0E98A';
// 1inch router returned by the 1inch Classic Swap API on Robinhood Chain, e.g. 0xc7993ba0ced5ca1f5265c5327768253b2af96397ae4e1b952eb59a4b701d3b44
export const ONEINCH_ROUTER = '0x5A705DE8982235a7fa45bB83dCaCf03a211389C7';
// TRNCH treasury Safe (SafeL2 v1.5.0): the fee recipient TRNCH passes to every router
export const TRNCH_TREASURY_SAFE = '0xe1F2aBa69cfD0C6973d037426D4391FE64b2Fc2e';

// Elysium (chain 99901) contracts. TRNCH's fee recipient there is a plain wallet (no code), not the Safe.
// TRNCH fee recipient on Elysium (EOA, eth_getCode = 0x); paid by every router below, e.g. 0x479cd39cddf00f48da9115b7f627fa67028abf201478b94325afef04eda59275
export const ELYSIUM_FEE_RECIPIENT = '0x02429E2B658522585b325cf8c006db089075ACCC';
// LI.FI diamond on Elysium (lifinance/contracts deployments/elysium.json), `to` of 0xc5d219795158972757ab837aa0cbf212eeb4ef69adedacba2314b900f3cf005c
export const ELYSIUM_LIFI_DIAMOND = '0x24e6da91aa4a8fee2447f542c92e006243bd6dc5';
// KyberSwap MetaAggregationRouterV2 on Elysium (same address as Robinhood Chain), `to` of 0x479cd39cddf00f48da9115b7f627fa67028abf201478b94325afef04eda59275
export const ELYSIUM_KYBER_ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5';
// 0x AllowanceHolder on Elysium (same address as Robinhood Chain), `to` of 0x6c3b781511854a1537b002e4371d6f8e02ce6f0a6c6d363ba8673ec3a57b9ca8
export const ELYSIUM_ZEROX_ALLOWANCE_HOLDER = '0x0000000000001fF3684f28c67538d4D072C22734';
// Nordstern Guard on Elysium (docs.nordstern.finance/contracts), `to` of 0x83625495b74fbd8ed5de677b4e10d39f4aeec68c649c8cb5107449fb3e4c0ff9
export const ELYSIUM_NORDSTERN_GUARD = '0x6af335771d1ddf7dd1501ecc89e978455fe5c6dd';
// integrator id TRNCH sends to LI.FI on Elysium (a second integrator, so the Robinhood Chain one is untouched)
export const TRNCH_INTEGRATOR_ELYSIUM = 'trnch-elysium';
// first TRNCH swap on Elysium, KyberSwap 0x479cd39c... mined 2026-11-11 12:43 UTC (block 4734424)
export const TRNCH_START_ELYSIUM = '2026-11-11';

// integrator id TRNCH sends to LI.FI, and `source` it sends to KyberSwap (written to ClientData)
export const TRNCH_INTEGRATOR = 'trnch';
// first TRNCH-tagged swap on-chain: 2026-09-22 (UTC), none on 2026-09-21
export const TRNCH_START = '2026-09-22';

const NULL_ADDRESS = ADDRESSES.null;
const KYBER_NATIVE = ADDRESSES.GAS_TOKEN_2;

export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const LifiSwapEvent = 'event LiFiGenericSwapCompleted(bytes32 indexed transactionId, string integrator, string referrer, address receiver, address fromAssetId, address toAssetId, uint256 fromAmount, uint256 toAmount)';
const KyberSwappedEvent = 'event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)';
const KyberClientDataEvent = 'event ClientData(bytes clientData)';
const TransferEvent = 'event Transfer(address indexed from, address indexed to, uint256 value)';
const SafeReceivedEvent = 'event SafeReceived(address indexed sender, uint256 value)';

// Routers whose swaps carry no TRNCH id on-chain: a swap is attributed to TRNCH when the transaction sent to
// the router pays a fee to the TRNCH treasury Safe in the same transaction.
export type FeeRouter = 'kyberswap' | '0x' | 'uniswap' | 'sushiswap' | '1inch' | 'nordstern';
export const FEE_ROUTERS: Record<string, FeeRouter> = {
  [KYBER_ROUTER.toLowerCase()]: 'kyberswap',
  [ZEROX_ALLOWANCE_HOLDER.toLowerCase()]: '0x',
  [UNISWAP_UNIVERSAL_ROUTER.toLowerCase()]: 'uniswap',
  [UNISWAP_UNIVERSAL_ROUTER_2.toLowerCase()]: 'uniswap',
  [SUSHI_ROUTER.toLowerCase()]: 'sushiswap',
  [ONEINCH_ROUTER.toLowerCase()]: '1inch',
};

export const padAddress = (address: string) => '0x' + address.slice(2).toLowerCase().padStart(64, '0');
export const normalizeToken = (token: string) => {
  const t = String(token).toLowerCase();
  return t === KYBER_NATIVE ? NULL_ADDRESS : t;
};
const sameAddress = (a: any, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const logIndexOf = (log: any) => Number(log.logIndex ?? log.index ?? -1);
const isTrnchTag = (value: any, tag: string = TRNCH_INTEGRATOR) => typeof value === 'string' && value.trim().toLowerCase() === tag;

export type RouterFeePayment = { hash: string; router: FeeRouter; from: string; value: bigint; fees: { token: string; amount: bigint }[] };

// Fees paid to the treasury Safe inside transactions sent to KyberSwap, 0x or Uniswap.
// ERC-20: Transfer to the Safe (any token, so no target list; the public RPC caps address-less queries at
// 30k blocks). ETH: SafeReceived, emitted by the Safe on every native transfer it receives.
// Payments to the Safe from any other transaction (LI.FI fee claims, own-wallet transfers) are ignored here.
// 0x, Uniswap, SushiSwap and 1inch take the integrator fee out of the swap and a router contract (0x Settler,
// Universal Router, Sushi's fee wrapper, 1inch router) pays it, so on those routers a payment made by the transaction sender's own wallet is not a fee and is ignored
// (KyberSwap pulls an input-side fee straight from the trader, and its swaps are identified by ClientData).
// feeTokens: when set, only fees paid in these tokens count (a fee in an arbitrary token proves nothing: anyone can mint one)
// excludedSenders: TRNCH's own wallets, whose test swaps are not volume
export type FeeConfig = { recipient: string; routers: Record<string, FeeRouter>; nativeViaSafe: boolean; maxBlockRange: number; feeTokens?: string[]; excludedSenders?: string[] };
const ROBINHOOD_FEES: FeeConfig = { recipient: TRNCH_TREASURY_SAFE, routers: FEE_ROUTERS, nativeViaSafe: true, maxBlockRange: 30000 };

// Elysium: the recipient is a plain wallet, so a native (HYPE) fee leaves no log and only ERC-20 fees are visible.
// Only the routers whose fee is paid by a router contract through an ERC-20 Transfer are listed (Nordstern, 0x);
// KyberSwap is read from its Fee event and LI.FI from its integrator id.
const ELYSIUM_FEE_ROUTERS: Record<string, FeeRouter> = {
  [ELYSIUM_NORDSTERN_GUARD.toLowerCase()]: 'nordstern',
  [ELYSIUM_ZEROX_ALLOWANCE_HOLDER.toLowerCase()]: '0x',
};
// WHYPE and USDC: elysium.kinetiq.xyz/docs/contract-addresses
export const ELYSIUM_WHYPE = '0xba876237b0f021a6c6d852d6c26e107997cc5e81';
export const ELYSIUM_USDC = '0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65';
// TRNCH admin wallet (test swaps), e.g. 0xca3296ce...d8c5
export const TRNCH_ADMIN_WALLET = '0x0fac91ec7a90c94804f0e814a300d6f2a90e8d4c';
const ELYSIUM_FEES: FeeConfig = { recipient: ELYSIUM_FEE_RECIPIENT, routers: ELYSIUM_FEE_ROUTERS, nativeViaSafe: false, maxBlockRange: 100000, feeTokens: [ELYSIUM_WHYPE, ELYSIUM_USDC], excludedSenders: [TRNCH_ADMIN_WALLET] };

export async function getRouterFeePayments(options: FetchOptions, config: FeeConfig = ROBINHOOD_FEES): Promise<RouterFeePayment[]> {
  const [tokenIn, ethIn] = await Promise.all([
    // With a fee token list, only those token contracts are queried; otherwise every Transfer to the recipient
    config.feeTokens
      ? options.getLogs({ targets: config.feeTokens, eventAbi: TransferEvent, topics: [TRANSFER_TOPIC, null, padAddress(config.recipient)], entireLog: true, maxBlockRange: config.maxBlockRange, allowParseFailure: true, flatten: true })
      : options.getLogs({ noTarget: true, eventAbi: TransferEvent, topics: [TRANSFER_TOPIC, null, padAddress(config.recipient)], entireLog: true, maxBlockRange: config.maxBlockRange, allowParseFailure: true }),
    config.nativeViaSafe ? options.getLogs({ target: config.recipient, eventAbi: SafeReceivedEvent, entireLog: true }) : Promise.resolve([] as any[]),
  ]);
  const byTx = new Map<string, { token: string; amount: bigint; payer: string }[]>();
  const push = (hash: string, token: string, amount: any, payer: string) => {
    const key = String(hash).toLowerCase();
    const list = byTx.get(key) ?? [];
    list.push({ token: normalizeToken(token), amount: BigInt(amount), payer: String(payer).toLowerCase() });
    byTx.set(key, list);
  };
  for (const log of tokenIn) {
    // ERC-721 Transfers (tokenId indexed, 4 topics) share topic0 and do not decode, e.g. the ERC-8004 AgentIdentity
    // NFT 0x8004a169 sent to the Safe in 0x2f93878779401d584d432a71f2e2c7a1e44254cde6ba6322922745df90cc778b
    if (!log.args) continue;
    push(log.transactionHash, log.address, log.args.value, log.args.from);
  }
  for (const log of ethIn) push(log.transactionHash, NULL_ADDRESS, log.args.value, log.args.sender);
  if (!byTx.size) return [];

  const hashes = [...byTx.keys()];
  const txs = await getTransactionsWithRetry(options.chain, hashes);
  const payments: RouterFeePayment[] = [];
  hashes.forEach((hash, i) => {
    const tx: any = txs[i];
    if (!tx) throw new Error(`trnch: transaction ${hash} not found`);
    const router = tx.to ? config.routers[tx.to.toLowerCase()] : undefined;
    if (!router) return;
    const from = tx.from.toLowerCase();
    if (config.excludedSenders?.includes(from)) return;
    const allowed = config.feeTokens?.map((t) => t.toLowerCase());
    const fees = byTx.get(hash)!.filter((fee) => (router === 'kyberswap' || fee.payer !== from) && (!allowed || allowed.includes(fee.token.toLowerCase()))).map(({ token, amount }) => ({ token, amount }));
    if (fees.length) payments.push({ hash, router, from, value: BigInt(tx.value ?? 0), fees });
  });
  return payments;
}

const ROUTER_LABELS: Record<FeeRouter, string> = { kyberswap: 'KyberSwap', '0x': '0x', uniswap: 'Uniswap', sushiswap: 'SushiSwap', '1inch': '1inch', nordstern: 'Nordstern' };

// Volume of swaps that pay the fee, counted on the swap input only: the ETH value of the transaction, or else the
// first ERC-20 transfer out of the trader's wallet (AllowanceHolder / Permit2 / Guard pull), never a transfer to the recipient
async function addFeeSwapVolume(options: FetchOptions, dailyVolume: any, config: FeeConfig) {
  const feeSwaps = (await getRouterFeePayments(options, config)).filter((p) => p.router !== 'kyberswap');
  if (!feeSwaps.length) return;
  const receipts = await getTxReceiptsWithRetry(options.chain, feeSwaps.map((p) => p.hash));
  feeSwaps.forEach((payment, i) => {
    const receipt: any = receipts[i];
    if (!receipt) throw new Error(`trnch: receipt ${payment.hash} not found`);
    if (Number(receipt.status) !== 1) return;
    const label = ROUTER_LABELS[payment.router];
    if (payment.value > 0n) {
      dailyVolume.add(NULL_ADDRESS, payment.value, label);
      return;
    }
    const input = [...receipt.logs].sort((a, b) => logIndexOf(a) - logIndexOf(b)).find((log: any) =>
      log.topics[0] === TRANSFER_TOPIC && log.topics.length === 3 && String(log.data).length === 66 && BigInt(log.data) > 0n
      && sameAddress('0x' + log.topics[1].slice(26), payment.from)
      && !sameAddress('0x' + log.topics[2].slice(26), config.recipient));
    if (input) dailyVolume.add(normalizeToken(input.address), BigInt(input.data), label);
  });
}

const fetchRobinhood = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  // LI.FI: same-chain swaps tagged with the TRNCH integrator id, counted on the input leg
  const lifiSwaps = await options.getLogs({ target: LIFI_DIAMOND, eventAbi: LifiSwapEvent, maxBlockRange: 100000 });
  for (const log of lifiSwaps) {
    if (isTrnchTag(log.integrator)) dailyVolume.add(normalizeToken(log.fromAssetId), log.fromAmount, 'LI.FI');
  }

  // KyberSwap: the router emits Swapped, then ClientData with the JSON the integrator sent ({"Source":"trnch",...})
  const [kyberSwapped, kyberClientData] = await Promise.all([
    options.getLogs({ target: KYBER_ROUTER, eventAbi: KyberSwappedEvent, entireLog: true, maxBlockRange: 100000 }),
    options.getLogs({ target: KYBER_ROUTER, eventAbi: KyberClientDataEvent, entireLog: true, maxBlockRange: 100000 }),
  ]);
  const kyberByTx = new Map<string, any[]>();
  for (const log of [...kyberSwapped, ...kyberClientData]) {
    const key = String(log.transactionHash).toLowerCase();
    kyberByTx.set(key, [...(kyberByTx.get(key) ?? []), log]);
  }
  for (const logs of kyberByTx.values()) {
    logs.sort((a, b) => logIndexOf(a) - logIndexOf(b));
    let pending: any = null;
    for (const log of logs) {
      if (log.args.spentAmount !== undefined) {
        pending = log.args;
        continue;
      }
      if (!pending) continue;
      let source: any;
      try {
        const json = JSON.parse(Buffer.from(String(log.args.clientData).slice(2), 'hex').toString('utf8'));
        source = json.Source ?? json.source;
      } catch {
        continue; // ClientData of another integrator that is not JSON
      }
      if (!isTrnchTag(source)) continue;
      dailyVolume.add(normalizeToken(pending.srcToken), pending.spentAmount, 'KyberSwap');
      pending = null;
    }
  }

  // 0x, Uniswap, SushiSwap and 1inch: swaps that pay the TRNCH fee (KyberSwap fee payments are skipped there:
  // those swaps are already counted from ClientData)
  await addFeeSwapVolume(options, dailyVolume, ROBINHOOD_FEES);

  return { dailyVolume };
};


const KyberFeeEvent = 'event Fee(address token, uint256 totalAmount, uint256 totalFee, address[] recipients, uint256[] amounts, bool isBps)';

// Elysium: only swaps that pay the TRNCH fee on chain are counted. Bridges are excluded (LI.FI bridge calls do not emit
// LiFiGenericSwapCompleted) and so is Relay (its app fee is credited off chain and never reaches the TRNCH wallet).
const fetchElysium = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  // LI.FI: same-chain swaps tagged with the Elysium integrator id, counted on the input leg
  // TRNCH's own test wallet is excluded: the sender is read from each tagged transaction
  const lifiSwaps = (await options.getLogs({ target: ELYSIUM_LIFI_DIAMOND, eventAbi: LifiSwapEvent, entireLog: true, maxBlockRange: 50000 }))
    .filter((log: any) => isTrnchTag(log.args.integrator, TRNCH_INTEGRATOR_ELYSIUM));
  if (lifiSwaps.length) {
    const lifiTxs = await getTransactionsWithRetry(options.chain, lifiSwaps.map((log: any) => log.transactionHash));
    lifiSwaps.forEach((log: any, i: number) => {
      const tx: any = lifiTxs[i];
      if (!tx) throw new Error(`trnch: transaction ${log.transactionHash} not found`);
      if (sameAddress(tx.from, TRNCH_ADMIN_WALLET)) return;
      dailyVolume.add(normalizeToken(log.args.fromAssetId), log.args.fromAmount, 'LI.FI');
    });
  }

  // KyberSwap: the router emits Fee(recipients, amounts) next to Swapped; a swap counts when TRNCH's wallet is a fee recipient
  const [kyberFees, kyberSwapped] = await Promise.all([
    options.getLogs({ target: ELYSIUM_KYBER_ROUTER, eventAbi: KyberFeeEvent, entireLog: true, maxBlockRange: 50000 }),
    options.getLogs({ target: ELYSIUM_KYBER_ROUTER, eventAbi: KyberSwappedEvent, entireLog: true, maxBlockRange: 50000 }),
  ]);
  const paid = new Set<string>();
  for (const log of kyberFees) {
    if ((log.args.recipients as string[]).some((r) => sameAddress(r, ELYSIUM_FEE_RECIPIENT))) paid.add(String(log.transactionHash).toLowerCase());
  }
  for (const log of kyberSwapped) {
    if (sameAddress(String(log.args.sender), TRNCH_ADMIN_WALLET)) continue;
    if (paid.has(String(log.transactionHash).toLowerCase())) dailyVolume.add(normalizeToken(log.args.srcToken), log.args.spentAmount, 'KyberSwap');
  }

  // Nordstern and 0x: swaps whose router contract pays an ERC-20 fee to the TRNCH wallet in the same transaction
  await addFeeSwapVolume(options, dailyVolume, ELYSIUM_FEES);

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // every TRNCH swap is executed by LI.FI, KyberSwap, 0x, Uniswap, SushiSwap, 1inch or Nordstern contracts, already listed
  adapter: {
    [CHAIN.ROBINHOOD]: { fetch: fetchRobinhood, start: TRNCH_START },
    [CHAIN.ELYSIUM]: { fetch: fetchElysium, start: TRNCH_START_ELYSIUM },
  },
  methodology: {
    Volume: 'Volume of swaps made on TRNCH (website, Bot API and MCP server for AI agents) and routed through LI.FI, KyberSwap, 0x, Uniswap, SushiSwap or 1inch on Robinhood Chain, and through LI.FI, KyberSwap, 0x or Nordstern on Elysium, counted on the token the trader sells. LI.FI swaps are identified by the TRNCH integrator id in LiFiGenericSwapCompleted, KyberSwap swaps by the TRNCH source in the router ClientData event, 0x, Uniswap, SushiSwap and 1inch swaps by the TRNCH integrator fee paid to the TRNCH treasury Safe in the same transaction. On Elysium, LI.FI swaps are identified by the trnch-elysium integrator id, KyberSwap swaps by a Fee event naming the TRNCH fee wallet, and 0x and Nordstern swaps by an ERC-20 fee paid to the TRNCH fee wallet in the same transaction. Bridges and Relay routes are excluded.',
  },
  breakdownMethodology: {
    Volume: {
      'LI.FI': 'Swaps routed through the LI.FI diamond with the TRNCH integrator id.',
      'KyberSwap': 'Swaps routed through the KyberSwap MetaAggregationRouterV2 with the TRNCH client source.',
      '0x': 'Swaps routed through the 0x AllowanceHolder that pay the TRNCH integrator fee.',
      'Uniswap': 'Swaps routed through the Uniswap Universal Routers that pay the TRNCH integrator fee.',
      'SushiSwap': 'Swaps routed through the SushiSwap RedSnwapper that pay the TRNCH integrator fee.',
      '1inch': 'Swaps routed through the 1inch router that pay the TRNCH integrator fee.',
      'Nordstern': 'Swaps routed through the Nordstern Guard on Elysium that pay the TRNCH fee.',
    },
  },
};

export default adapter;
