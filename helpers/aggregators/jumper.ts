import { FetchOptions } from "../../adapters/types";
import { addTokensReceived } from "../token";
import { fetchTransfersFromLIFIAPI, LifiDiamonds } from "./lifi";

// Wallets supplied by the Jumper team. Each one only collects Jumper's fees.
export const JUMPER_FEE_WALLETS = {
  lifi: '0x26ab8f21e4c179627d96a34f799002177224f4d1', // fees charged through LI.FI on EVM chains
  direct: '0xfeb7cda5629ad2ef4e55725e18385e625879fd74', // fees paid by providers Jumper integrates directly
  perps: '0x767c98a730e584bcaa9e2f1bd6d125880cd1b8f4', // perps fees, withdrawn from the venues
};

// Receives the fees collected by the LI.FI fee wallet
export const JUMPER_TREASURY = '0x69a3136b94daa2dd4a76c5c1560e0d95dc9022ba';

// Jumper swaps and bridges the collected fees back to the same wallet through LI.FI: these are the transactions of those
// transfers, on both ends. A bridge can land in a later window than it was sent in, hence the one-day lookback.
const sweepTxs = new Map<string, Promise<Set<string>>>();
export const getJumperSweepTxs = (wallet: string, start: number, end: number): Promise<Set<string>> => {
  const key = `${wallet}-${start}-${end}`;
  if (!sweepTxs.has(key)) {
    if (sweepTxs.size >= 24) sweepTxs.delete(sweepTxs.keys().next().value!);
    sweepTxs.set(key, fetchTransfersFromLIFIAPI(start - 24 * 3600, end, [], undefined, wallet)
      .then((transfers) => new Set(transfers.flatMap((transfer) => [transfer.sending.txHash, transfer.receiving.txHash])
        .filter((hash) => hash !== undefined).map((hash) => hash.toLowerCase())))
      .catch((error) => {
        sweepTxs.delete(key);
        throw error;
      }));
  }
  return sweepTxs.get(key)!;
};

// ERC20s received by a Jumper fee wallet, without transfers between Jumper's own wallets. The LI.FI diamond only pays
// these wallets the output of their own swaps.
export const getJumperWalletFees = async (options: FetchOptions, wallet: string, isFee: (from: string) => boolean = () => true) => {
  const sweeps = await getJumperSweepTxs(wallet, options.startTimestamp, options.endTimestamp);
  const notFees = [...Object.values(JUMPER_FEE_WALLETS), LifiDiamonds[options.chain].id.toLowerCase()];
  return addTokensReceived({
    options,
    target: wallet,
    logFilter: (log) => !notFees.includes(log.from) && isFee(log.from) && !sweeps.has(String(log.transactionHash).toLowerCase()),
  });
};
