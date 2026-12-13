import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getTransactionsWithRetry, getTxReceiptsWithRetry } from "../../helpers/getTxReceipts";

// TRNCH (https://www.trnch.fun) is a memecoin card game on Robinhood Chain and Elysium whose swap screen routes trades
// through LI.FI, KyberSwap, 0x, Uniswap, SushiSwap, 1inch and Nordstern. Every swap is executed by the router's own
// contract, so this listing is double counted with those routers' listings.

// Robinhood Chain contracts
// LI.FI diamond: helpers/aggregators/lifi.ts (LifiDiamonds), lifinance/contracts deployments
export const LIFI_DIAMOND = '0xB477751B76CF82d00a686A1232f5fCD772414Af3';
// KyberSwap MetaAggregationRouterV2, `to` of TRNCH swaps, e.g. 0x59d5c8341924f1a2f988b6b86f29dae534ffbaec8407e6aa44ae32209c9f4134
// (same address on Elysium, e.g. 0x479cd39cddf00f48da9115b7f627fa67028abf201478b94325afef04eda59275)
export const KYBER_ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5';
// 0x AllowanceHolder (Cancun), returned as allowance target by the 0x Swap API on Robinhood Chain
// (same address on Elysium, e.g. 0x6c3b781511854a1537b002e4371d6f8e02ce6f0a6c6d363ba8673ec3a57b9ca8)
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

// Elysium contracts
// LI.FI diamond: lifinance/contracts deployments/elysium.json
const ELYSIUM_LIFI_DIAMOND = '0x24E6dA91AA4A8FEe2447F542c92E006243bd6Dc5';
// Nordstern Guard (docs.nordstern.finance/contracts), `to` of 0x83625495b74fbd8ed5de677b4e10d39f4aeec68c649c8cb5107449fb3e4c0ff9
const NORDSTERN_GUARD = '0x6af335771d1ddf7dd1501ecc89e978455fe5c6dd';
// TRNCH fee wallet (no code), paid in every TRNCH swap on Elysium, e.g. 0x479cd39cddf00f48da9115b7f627fa67028abf201478b94325afef04eda59275
const ELYSIUM_FEE_WALLET = '0x02429E2B658522585b325cf8c006db089075ACCC';

// integrator id TRNCH sends to LI.FI on Robinhood Chain, and `source` it sends to KyberSwap on both chains (written to ClientData)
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
// the router pays a fee to the TRNCH fee recipient in the same transaction.
export type FeeRouter = 'kyberswap' | '0x' | 'uniswap' | 'sushiswap' | '1inch' | 'nordstern';
export const FEE_ROUTERS: Record<string, FeeRouter> = {
  [KYBER_ROUTER.toLowerCase()]: 'kyberswap',
  [ZEROX_ALLOWANCE_HOLDER.toLowerCase()]: '0x',
  [UNISWAP_UNIVERSAL_ROUTER.toLowerCase()]: 'uniswap',
  [UNISWAP_UNIVERSAL_ROUTER_2.toLowerCase()]: 'uniswap',
  [SUSHI_ROUTER.toLowerCase()]: 'sushiswap',
  [ONEINCH_ROUTER.toLowerCase()]: '1inch',
};

// recipientIsSafe: the Safe emits SafeReceived for native fees; the Elysium fee wallet receives them without a log,
// so KyberSwap fees there are read from the router's Fee event (fees/trnch) and KyberSwap is left out of feeRouters
type ChainConfig = { start: string; lifiDiamond: string; lifiIntegrator: string; feeRecipient: string; recipientIsSafe: boolean; feeRouters: Record<string, FeeRouter> };
export const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.ROBINHOOD]: { start: TRNCH_START, lifiDiamond: LIFI_DIAMOND, lifiIntegrator: TRNCH_INTEGRATOR, feeRecipient: TRNCH_TREASURY_SAFE, recipientIsSafe: true, feeRouters: FEE_ROUTERS },
  // first TRNCH swap on Elysium: 0x479cd39c... on 2026-11-11 12:43 UTC
  [CHAIN.ELYSIUM]: {
    start: '2026-11-11', lifiDiamond: ELYSIUM_LIFI_DIAMOND, lifiIntegrator: 'trnch-elysium', feeRecipient: ELYSIUM_FEE_WALLET, recipientIsSafe: false,
    feeRouters: { [ZEROX_ALLOWANCE_HOLDER.toLowerCase()]: '0x', [NORDSTERN_GUARD.toLowerCase()]: 'nordstern' },
  },
};

export const padAddress = (address: string) => '0x' + address.slice(2).toLowerCase().padStart(64, '0');
export const normalizeToken = (token: string) => {
  const t = String(token).toLowerCase();
  return t === KYBER_NATIVE ? NULL_ADDRESS : t;
};
const sameAddress = (a: any, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const logIndexOf = (log: any) => Number(log.logIndex ?? log.index ?? -1);
const isTrnchTag = (value: any, tag = TRNCH_INTEGRATOR) => typeof value === 'string' && value.trim().toLowerCase() === tag;

export type RouterFeePayment = { hash: string; router: FeeRouter; from: string; value: bigint; fees: { token: string; amount: bigint }[] };

// Fees paid to the chain's TRNCH fee recipient inside transactions sent to one of its feeRouters.
// ERC-20: Transfer to the recipient (any token, so no target list; the public RPC caps address-less queries at
// 30k blocks). ETH: SafeReceived, emitted by the Safe on every native transfer it receives (Robinhood Chain only).
// Payments to the recipient from any other transaction (LI.FI fee claims, own-wallet transfers) are ignored here.
// 0x, Uniswap, SushiSwap and 1inch take the integrator fee out of the swap and a router contract (0x Settler,
// Universal Router, Sushi's fee wrapper, 1inch router) pays it, so on those routers a payment made by the transaction sender's own wallet is not a fee and is ignored
// (KyberSwap pulls an input-side fee straight from the trader, and its swaps are identified by ClientData).
export async function getRouterFeePayments(options: FetchOptions): Promise<RouterFeePayment[]> {
  const { feeRecipient, recipientIsSafe, feeRouters } = chainConfig[options.chain];
  const [tokenIn, ethIn] = await Promise.all([
    options.getLogs({ noTarget: true, eventAbi: TransferEvent, topics: [TRANSFER_TOPIC, null, padAddress(feeRecipient)], entireLog: true, maxBlockRange: 30000, allowParseFailure: true }),
    recipientIsSafe ? options.getLogs({ target: feeRecipient, eventAbi: SafeReceivedEvent, entireLog: true }) : [],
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
    const router = tx.to ? feeRouters[tx.to.toLowerCase()] : undefined;
    if (!router) return;
    const from = tx.from.toLowerCase();
    const fees = byTx.get(hash)!.filter((fee) => router === 'kyberswap' || fee.payer !== from).map(({ token, amount }) => ({ token, amount }));
    if (fees.length) payments.push({ hash, router, from, value: BigInt(tx.value ?? 0), fees });
  });
  return payments;
}

const ROUTER_LABELS: Record<FeeRouter, string> = { kyberswap: 'KyberSwap', '0x': '0x', uniswap: 'Uniswap', sushiswap: 'SushiSwap', '1inch': '1inch', nordstern: 'Nordstern' };

const fetch = async (options: FetchOptions) => {
  const { lifiDiamond, lifiIntegrator, feeRecipient } = chainConfig[options.chain];
  const dailyVolume = options.createBalances();

  // LI.FI: same-chain swaps tagged with the TRNCH integrator id, counted on the input leg
  const lifiSwaps = await options.getLogs({ target: lifiDiamond, eventAbi: LifiSwapEvent, maxBlockRange: 100000 });
  for (const log of lifiSwaps) {
    if (isTrnchTag(log.integrator, lifiIntegrator)) dailyVolume.add(normalizeToken(log.fromAssetId), log.fromAmount, 'LI.FI');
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

  // 0x, Uniswap, SushiSwap, 1inch and Nordstern: swaps that pay the TRNCH fee, counted on the swap input only: the native
  // value of the transaction, or else the first ERC-20 transfer out of the trader's wallet (AllowanceHolder / Permit2 /
  // Guard pull), never a transfer to the fee recipient
  // (KyberSwap fee payments are skipped here: those swaps are already counted from ClientData)
  const feeSwaps = (await getRouterFeePayments(options)).filter((p) => p.router !== 'kyberswap');
  if (feeSwaps.length) {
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
        && !sameAddress('0x' + log.topics[2].slice(26), feeRecipient));
      if (input) dailyVolume.add(normalizeToken(input.address), BigInt(input.data), label);
    });
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  doublecounted: true, // every TRNCH swap is executed by LI.FI, KyberSwap, 0x, Uniswap, SushiSwap, 1inch or Nordstern contracts, already listed
  adapter: chainConfig,
  methodology: {
    Volume: 'Volume of swaps made on TRNCH (website, Bot API and MCP server for AI agents) and routed through LI.FI, KyberSwap, 0x, Uniswap, SushiSwap or 1inch on Robinhood Chain and through LI.FI, KyberSwap, 0x or Nordstern on Elysium, counted on the token the trader sells. LI.FI swaps are identified by the TRNCH integrator id in LiFiGenericSwapCompleted (trnch on Robinhood Chain, trnch-elysium on Elysium), KyberSwap swaps by the TRNCH source in the router ClientData event, 0x, Uniswap, SushiSwap, 1inch and Nordstern swaps by the TRNCH integrator fee paid to the TRNCH treasury Safe (Robinhood Chain) or TRNCH fee wallet (Elysium) in the same transaction. Bridges and Relay routes are excluded.',
  },
  breakdownMethodology: {
    Volume: {
      'LI.FI': 'Swaps routed through the LI.FI diamond with the TRNCH integrator id.',
      'KyberSwap': 'Swaps routed through the KyberSwap MetaAggregationRouterV2 with the TRNCH client source.',
      '0x': 'Swaps routed through the 0x AllowanceHolder that pay the TRNCH integrator fee.',
      'Uniswap': 'Swaps routed through the Uniswap Universal Routers that pay the TRNCH integrator fee.',
      'SushiSwap': 'Swaps routed through the SushiSwap RedSnwapper that pay the TRNCH integrator fee.',
      '1inch': 'Swaps routed through the 1inch router that pay the TRNCH integrator fee.',
      'Nordstern': 'Swaps routed through the Nordstern Guard on Elysium that pay the TRNCH integrator fee.',
    },
  },
};

export default adapter;
