import { FetchOptions, FetchResultV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { BitReader, decodeBase64, normAddr, pageToncenterMessages, pageToncenterTxs, parseBoc, toRawAddress } from "../../helpers/ton";

// Marg DEX (marg.lol): concentrated-liquidity AMM on TON. token0 of every pool is native TON, so the
// volume is the TON side of each swap, read from the SwapEvent a pool emits as an external message.
// Contract source: https://github.com/imfromthefuture/marg (dex/v2/contracts/messages.tact)
// The team's indexer API (marg.lol/api/idx) has refused connections since 2026-11-17, the contracts are still live.
const SWAP_EVENT = "0x4d480071";

// A pool only accepts swaps from the Router that deployed it, so an event counts only when the pool
// transaction emitting it was started by one of these. Any other contract can emit the same opcode.
const ROUTERS = new Set([
  "EQBB5XdesZT29M6jlLKfZTOcZEw5Kqez6ntOedoRsbaKp0vZ", // v4
  "EQB5dkciMSABWKovdVBUs69piI2fBjyn5oqw46wbyRPe5A0H", // v3
  "EQDBEgfjO5B2K5hRGT9X1QNN5r7gCdB96xs0vXcS7aVdevpx", // v2
].map(address => normAddr(toRawAddress(address))));

const readCoins = (reader: InstanceType<typeof BitReader>): bigint => {
  const bytes = reader.readBits(4);
  return bytes ? reader.readBigUint(bytes * 8) : 0n;
};

// SwapEvent { fromUser: Address; zeroForOne: Bool; amountIn: coins; amountOut: coins; ... }
// zeroForOne = TON in (buy): amountIn is TON. Otherwise (sell) amountOut is TON.
function tonSideOfSwap(bodyBoc: string): bigint {
  const boc = parseBoc(decodeBase64(bodyBoc));
  if (boc.root[0] !== 0) throw new Error("Marg: SwapEvent root cell is not the first cell");
  const reader = new BitReader(boc.cellData, 2, 0); // skip the two cell descriptor bytes
  if (reader.readBits(32) !== Number(SWAP_EVENT)) throw new Error("Marg: not a SwapEvent body");
  if (reader.readBits(2) !== 0b10) throw new Error("Marg: SwapEvent fromUser is not an addr_std");
  reader.skip(1 + 8 + 256); // anycast flag, workchain, account hash
  const zeroForOne = reader.readBit() === 1;
  const amountIn = readCoins(reader);
  const amountOut = readCoins(reader);
  return zeroForOne ? amountIn : amountOut;
}

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const { startTimestamp, endTimestamp } = options;
  const dailyVolume = options.createBalances();

  const events = await pageToncenterMessages({ opcode: SWAP_EVENT, startTimestamp, endTimestamp });
  if (!events.length) return { dailyVolume };

  const pools = [...new Set<string>(events.map(event => normAddr(event.source)))];
  const txs = await pageToncenterTxs({ account: pools, startTimestamp, endTimestamp });
  const txByHash = new Map<string, any>(txs.map(tx => [tx.hash, tx]));

  for (const event of events) {
    const tx = txByHash.get(event.out_msg_tx_hash);
    if (!tx) throw new Error(`Marg: no pool transaction for SwapEvent ${event.hash}`);
    if (!ROUTERS.has(normAddr(tx.in_msg?.source))) continue;
    dailyVolume.addGasToken(tonSideOfSwap(event.message_content.body));
  }
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology: {
    Volume: "TON side of every swap on Marg DEX pools, read on-chain from the SwapEvent each pool emits. Only swaps routed by the Marg Routers (v2, v3, v4) count.",
  },
  adapter: {
    [CHAIN.TON]: {
      fetch,
      start: "2026-11-16",
    },
  },
};

export default adapter;
