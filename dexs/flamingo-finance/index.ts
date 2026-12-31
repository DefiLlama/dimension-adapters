import { PromisePool } from "@supercharge/promise-pool";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { postURL } from "../../utils/fetchURL";

const RPC = 'https://n3seed1.ngd.network:10332';

// FlamingoBroker, every Flamingo swap and limit order executes through it. Its fee collector is the FLOCKS contract
// https://flamingo-1.gitbook.io/user-guide/flamingo-flocks
const BROKER = '0xec268e9c642b7d09d10fe658bcb1cc63c0895d4d';

const FUSD = '0x1005d400bcc2a56b7352f09e273be3f9933a5fb1';

const CORE_TOKENS: Record<string, { cgId: string, decimals: number }> = {
  '0x48c40d4666f93408be1bef038b6722404d9a4c2a': { cgId: 'neo', decimals: 8 }, // bNEO
  '0xd2a4cff31913016155e38e474a2c06d08be276cf': { cgId: 'gas', decimals: 8 },
  '0x68b938cc42b6a2d54fb9040f5facf4290ebb8c5f': { cgId: 'tether', decimals: 6 },
  '0xd3a41b53888a733b549f5d4146e7a98d3285fa21': { cgId: 'ethereum', decimals: 18 },
  '0x4548a3bcb3c2b5ce42bf0559b1cf2f1ec97a51d0': { cgId: 'bitcoin', decimals: 8 },
};

const callRpc = async (method: string, params: any[]) => {
  const { result, error } = await postURL(RPC, { jsonrpc: '2.0', id: 1, method, params });
  if (error) throw new Error(`Neo RPC ${method} failed: ${error.message}`);
  return result;
};

const mapInPool = async <T, R>(items: T[], process: (item: T) => Promise<R>) => {
  const { results } = await PromisePool.withConcurrency(5)
    .for(items)
    .handleError(async (error) => { throw error; })
    .process(process);
  return results as R[];
};

// Neo RPC returns script hashes as base64, little endian
const decodeHash = (base64: string) => '0x' + Buffer.from(base64, 'base64').reverse().toString('hex');

const getPairToken = async (method: string, pairId: string) => {
  const { stack } = await callRpc('invokefunction', [BROKER, method, [{ type: 'Integer', value: pairId }]]);
  return decodeHash(stack[0].value);
};

const getOrders = async ({ fromTimestamp, toTimestamp }: FetchOptions) => {
  const { sent, received } = await callRpc('getnep17transfers', [BROKER, fromTimestamp * 1000, toTimestamp * 1000 - 1]);
  const txHashes: string[] = [...new Set<string>([...sent, ...received].map((transfer: any) => transfer.txhash))];
  const txLogs = await mapInPool(txHashes, (txHash) => callRpc('getapplicationlog', [txHash]));

  return txLogs
    .flatMap((log) => log.executions)
    .filter((execution) => execution.vmstate === 'HALT')
    .flatMap((execution) => execution.notifications)
    .filter((event) => event.contract === BROKER && event.eventname === 'OrderUpserted')
    .map(({ state }) => {
      const field = (index: number) => state.value[index].value;
      const baseAmount = Number(field(8)) + Number(field(10)); // filled in AMM + filled in order book
      const quoteAmount = Number(field(9)) + Number(field(11));
      const isBuy = field(12);
      return { pairId: field(1), baseAmount, quoteAmount, netOutput: isBuy ? baseAmount : quoteAmount, fee: Number(field(22)) };
    })
    .filter((order) => order.netOutput > 0);
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();

  const orders = await getOrders(options);
  const pairIds = [...new Set(orders.map((order) => order.pairId))];
  const pairs = Object.fromEntries(await mapInPool(pairIds, async (pairId) =>
    [pairId, { base: await getPairToken('getBaseToken', pairId), quote: await getPairToken('getQuoteToken', pairId) }]
  ));

  const trades = orders.map(({ pairId, baseAmount, quoteAmount, netOutput, fee }) => {
    const { base, quote } = pairs[pairId];
    const amounts: Record<string, number> = { [base]: baseAmount, [quote]: quoteAmount };
    return { amounts, coreToken: [base, quote].find((token) => CORE_TOKENS[token]), feeRate: fee / (netOutput + fee) };
  });

  // FUSD has no price feed, so value it by the largest FUSD trade against a core token in the same window
  const [fusdReference] = trades
    .filter(({ amounts, coreToken }) => coreToken && amounts[FUSD])
    .sort((a, b) => b.amounts[FUSD] - a.amounts[FUSD]);

  for (const { amounts, coreToken, feeRate } of trades) {
    const token = coreToken ?? (amounts[FUSD] && fusdReference?.coreToken);
    if (!token) continue;
    const amount = coreToken ? amounts[token] : amounts[FUSD] * fusdReference.amounts[token] / fusdReference.amounts[FUSD];
    const { cgId, decimals } = CORE_TOKENS[token];
    dailyVolume.addCGToken(cgId, amount / 10 ** decimals);
    dailyFees.addCGToken(cgId, amount * feeRate / 10 ** decimals, METRIC.SWAP_FEES);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: dailyFees,
    dailyHoldersRevenue: dailyFees,
    dailySupplySideRevenue: 0,
  };
};

const methodology = {
  Volume: 'Swaps and limit orders filled through the Flamingo broker contract, counted once on the taker side. FUSD trades are valued by the FUSD rate against NEO, GAS, USDT, ETH or BTC in the same window.',
  Fees: 'Trading fee charged by the broker contract on each filled order (0.15% of the output).',
  UserFees: 'Trading fee paid by traders on each filled order.',
  Revenue: 'All trading fees go to the FLOCKS contract.',
  HoldersRevenue: 'All trading fees go to FLOCKS holders, as dividends and token buybacks and burns.',
  SupplySideRevenue: 'Liquidity pools charge no swap fee, so liquidity providers receive no share of trading fees.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: 'Trading fee charged by the broker contract on each filled order (0.15% of the output).',
  },
  UserFees: {
    [METRIC.SWAP_FEES]: 'Trading fee paid by traders on each filled order.',
  },
  Revenue: {
    [METRIC.SWAP_FEES]: 'Trading fees sent to the FLOCKS contract.',
  },
  HoldersRevenue: {
    [METRIC.SWAP_FEES]: 'Trading fees that fund FLOCKS dividends and token buybacks and burns.',
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.NEO],
  start: '2025-08-18',
  methodology,
  breakdownMethodology,
};

export default adapter;
