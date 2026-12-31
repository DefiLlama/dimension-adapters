import { FetchOptions } from "../../adapters/types";
import { FEE_WALLET } from "./relay";
import { addToken, rank } from "./router";

// Swaps Scrooge sends straight to KyberSwap's router rather than through ScroogeRouter: the KyberSwap route on Robinhood
// Chain, and KyberSwap's route on Elysium. Scrooge asks KyberSwap's API with its client id, which the router writes into
// its ClientData event ({"Source":"scrooge",...}) right after the swap's Swapped event, as in aggregators/hsr, e.g.
// https://robinhoodchain.blockscout.com/tx/0x1420ef36f43d7f2ee9c9fc54fc13db605d7751d1b01c9d0d8fd1b77cd0d3d3e4 (Robinhood Chain)
// https://elysium.kinetiq.xyz/tx/0x0e18e4974f282869b12bb36aaebf18747e0fabf359ace77c29d8e10fec7e2460 (Elysium)
// Left out, as they are not trades made here: KyberSwap swaps that ScroogeRouter makes itself, already counted from its
// own events, and the fee wallet's swaps of the fees it collects.
// MetaAggregationRouterV2, event ABIs from the verified source (the same address on both chains):
// https://github.com/KyberNetwork/ks-dex-aggregation-router-v2-sc/blob/954cba76592896132c54900cc7cf82242615d1bb/src/MetaAggregationRouterV2.sol
const KYBER_ROUTER = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
const SCROOGE_SOURCE = "scrooge";
const SwappedEvent = "event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)";
const ClientDataEvent = "event ClientData(bytes clientData)";
// Elysium's node returns at most 10,000 logs a call, and KyberSwap's router logged up to ~3,500 ClientData events per
// 50,000 blocks there on 2026-11-10 (~1,250 on Robinhood Chain on its busiest days), so a day is read 25,000 blocks a call.
const MAX_BLOCK_RANGE = 25000;

// Other integrators' client data is theirs to format; what does not parse is simply not Scrooge's.
const isScrooge = (clientData: string) => {
  try {
    return JSON.parse(Buffer.from(String(clientData).slice(2), "hex").toString("utf8"))?.Source === SCROOGE_SOURCE;
  } catch {
    return false;
  }
};

// router: ScroogeRouter on this chain (chainConfig in ./index.ts), whose own KyberSwap swaps are left out here.
export const addKyberSwaps = async (options: FetchOptions, dailyVolume: any, router: string) => {
  const clientData = await options.getLogs({ target: KYBER_ROUTER, eventAbi: ClientDataEvent, onlyArgs: false, maxBlockRange: MAX_BLOCK_RANGE });
  const tags = clientData.filter((log: any) => isScrooge(log.args.clientData));
  if (!tags.length) return;

  const blocks = tags.map((log: any) => Number(log.blockNumber));
  const swapped = await options.getLogs({
    target: KYBER_ROUTER, eventAbi: SwappedEvent, onlyArgs: false, maxBlockRange: MAX_BLOCK_RANGE,
    fromBlock: Math.min(...blocks), toBlock: Math.max(...blocks),
  });

  const tagged = new Set(tags.map((log: any) => log.transactionHash.toLowerCase()));
  const logsByTx = new Map<string, any[]>();
  for (const log of [...swapped, ...clientData]) {
    const tx = log.transactionHash.toLowerCase();
    if (!tagged.has(tx)) continue;
    if (!logsByTx.has(tx)) logsByTx.set(tx, []);
    logsByTx.get(tx)!.push(log);
  }

  const notTrades = new Set([router, FEE_WALLET].map((address) => address.toLowerCase()));
  for (const [tx, logs] of logsByTx) {
    logs.sort((a, b) => Number(a.logIndex) - Number(b.logIndex));
    let swap: any = null;
    for (const log of logs) {
      if (log.args.spentAmount !== undefined) {
        swap = log.args;
        continue;
      }
      if (!isScrooge(log.args.clientData)) {
        swap = null;
        continue;
      }
      if (!swap) throw new Error(`scrooge: KyberSwap ClientData without a preceding Swapped in ${tx}`);
      if (!notTrades.has(swap.sender.toLowerCase())) {
        // One side of each swap, as for ScroogeRouter's: the input, unless only the output is valued.
        if (rank(swap.srcToken, options.chain) >= rank(swap.dstToken, options.chain)) addToken(dailyVolume, swap.srcToken, BigInt(swap.spentAmount));
        else addToken(dailyVolume, swap.dstToken, BigInt(swap.returnAmount));
      }
      swap = null;
    }
  }
};
