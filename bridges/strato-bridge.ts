import { ethers } from "ethers";
import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getTransactionsWithRetry } from "../helpers/getTxReceipts";

// one-sided (destinationChain strato): deposits go through a DepositRouter into the custody Safe, which pays withdrawals
const SAFE = "0x8c458F866e603335ef179A63a2528F357732f5d5"; // custody Safe on every chain
const REPRESENTATION_BRIDGE = "0x991513a7FB8793FC75955821bBef488F0AA0712F"; // Ethereum only

// safeL2: the Safe emits SafeMultiSigTransaction, otherwise the executed call is decoded from the tx input
const chainConfig: Record<string, { router: string, safeL2: boolean, start: string }> = {
  [CHAIN.ETHEREUM]: { router: "0xC3be40e5EAE865D6d80EC334f009Eb1BDd107e1b", safeL2: false, start: "2025-10-31" },
  [CHAIN.BASE]: { router: "0xCCa91fB604D365391D602c6D733437425AE8447E", safeL2: true, start: "2026-02-12" },
  [CHAIN.LINEA]: { router: "0x2Af2f8EdE67C7d5f0572847eCeDE8Ed8c5F49130", safeL2: true, start: "2026-06-17" },
  [CHAIN.ROBINHOOD]: { router: "0x0dc846db6a4eC7b5a3e542F7db88049E9ADd2541", safeL2: true, start: "2026-09-01" },
  [CHAIN.HYPERLIQUID]: { router: "0x3735E7528Aa7d7b4f2f1f0C57536768fB3f68b74", safeL2: true, start: "2026-09-10" },
};

// DepositRouted has 5 arguments before router 3.0.0 and 6 since, token 0 is the gas token
const DEPOSIT_EVENTS = [
  "event DepositRouted(address indexed token, uint256 amount, address indexed sender, address indexed stratoAddress, uint96 depositId)",
  "event DepositRouted(address indexed token, uint256 amount, address indexed sender, address indexed stratoAddress, address targetStratoToken, uint96 depositId)",
  "event DepositRoutedWithAction(address indexed token, uint256 amount, address indexed sender, address indexed stratoAddress, address targetStratoToken, uint96 depositId, uint8 action, address actionToken, uint256 minFinalOut)",
];
const SAFE_MULTISIG_TX = "event SafeMultiSigTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures, bytes additionalInfo)";
const EXECUTION_SUCCESS = "event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)";
const EXECUTION_FAILURE = "event ExecutionFailure(bytes32 indexed txHash, uint256 payment)";
const REPRESENTATION_MINTED = "event RepresentationMinted(uint256 sourceChainId, address indexed sourceBridge, uint256 indexed sourceWithdrawalId, address indexed stratoToken, address representationToken, address recipient, uint256 amount, bytes32 mintId)";
const REDEMPTION_REQUESTED = "event RedemptionRequested(address indexed representationToken, uint256 amount, address indexed sender, address indexed stratoRecipient, uint96 redemptionId)";

const safeInterface = new ethers.Interface([
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) returns (bool)",
  "function multiSend(bytes transactions)",
  "function transfer(address to, uint256 amount)",
]);
const TRANSFER_SELECTOR = safeInterface.getFunction("transfer")!.selector;
const MULTISEND_SELECTOR = safeInterface.getFunction("multiSend")!.selector;

type SafeCall = { to: string, value: bigint, data: string, operation: number };
type Payout = { token: string, amount: bigint };

// MultiSend packs each call as operation (1 byte), to (20), value (32), data length (32), data
function unpackMultiSend(data: string): SafeCall[] {
  const packed = ethers.getBytes(safeInterface.decodeFunctionData("multiSend", data)[0]);
  const calls: SafeCall[] = [];
  let i = 0;
  while (i < packed.length) {
    const dataLength = Number(ethers.toBigInt(packed.slice(i + 53, i + 85)));
    calls.push({
      operation: packed[i],
      to: ethers.getAddress(ethers.hexlify(packed.slice(i + 1, i + 21))),
      value: ethers.toBigInt(packed.slice(i + 21, i + 53)),
      data: ethers.hexlify(packed.slice(i + 85, i + 85 + dataLength)),
    });
    i += 85 + dataLength;
  }
  return calls;
}

// payouts are gas-token sends and ERC20 transfers by the Safe, other calls are admin, mints or swaps
function payoutsOf(call: SafeCall): Payout[] {
  if (call.operation === 1) return call.data.startsWith(MULTISEND_SELECTOR) ? unpackMultiSend(call.data).flatMap(payoutsOf) : [];
  if (call.data === "0x") return call.value > 0n ? [{ token: ADDRESSES.null, amount: call.value }] : [];
  if (call.data.startsWith(TRANSFER_SELECTOR)) {
    const [, amount] = safeInterface.decodeFunctionData("transfer", call.data);
    return [{ token: call.to, amount }];
  }
  return [];
}

const execCallOf = (data: string): SafeCall => {
  const { to, value, data: callData, operation } = safeInterface.decodeFunctionData("execTransaction", data);
  return { to, value, data: callData, operation: Number(operation) };
};

// Safe calls executed in the window; transactions with a failed Safe execution are skipped
async function executedSafeCalls(options: FetchOptions, safeL2: boolean): Promise<SafeCall[]> {
  const failures = await options.getLogs({ target: SAFE, eventAbi: EXECUTION_FAILURE, onlyArgs: false });
  const failedTxs = new Set(failures.map((log: any) => log.transactionHash.toLowerCase()));
  const succeeded = (log: any) => !failedTxs.has(log.transactionHash.toLowerCase());

  if (safeL2) {
    const multisigs = await options.getLogs({ target: SAFE, eventAbi: SAFE_MULTISIG_TX, onlyArgs: false });
    return multisigs.filter(succeeded).map(({ args }: any) => ({ to: args.to, value: args.value, data: args.data, operation: Number(args.operation) }));
  }

  const successes = await options.getLogs({ target: SAFE, eventAbi: EXECUTION_SUCCESS, onlyArgs: false });
  const hashes = [...new Set(successes.filter(succeeded).map((log: any) => log.transactionHash.toLowerCase()))];
  const txs = await getTransactionsWithRetry(options.chain, hashes);
  return txs.flatMap((tx: any, i: number) => {
    if (!tx) throw new Error(`strato-bridge: transaction ${hashes[i]} not found on ${options.chain}`);
    if (tx.data.startsWith(MULTISEND_SELECTOR))
      return unpackMultiSend(tx.data).filter((c) => c.to.toLowerCase() === SAFE.toLowerCase()).map((c) => execCallOf(c.data));
    if (String(tx.to).toLowerCase() === SAFE.toLowerCase()) return [execCallOf(tx.data)];
    throw new Error(`strato-bridge: unknown caller ${tx.to} of the Safe in ${hashes[i]}`);
  });
}

const fetch = async (options: FetchOptions) => {
  const { router, safeL2 } = chainConfig[options.chain];
  const dailyOutgoingVolume = options.createBalances();
  const dailyIncomingVolume = options.createBalances();
  let dailyOutgoingTxCount = 0;
  let dailyIncomingTxCount = 0;

  const deposits = (await Promise.all(DEPOSIT_EVENTS.map((eventAbi) => options.getLogs({ target: router, eventAbi })))).flat();
  for (const { token, amount } of deposits) {
    dailyOutgoingVolume.add(token, amount);
    dailyOutgoingTxCount++;
  }

  for (const call of await executedSafeCalls(options, safeL2)) {
    for (const { token, amount } of payoutsOf(call)) {
      dailyIncomingVolume.add(token, amount);
      dailyIncomingTxCount++;
    }
  }

  // representation tokens are priced as the STRATO token they stand for, both use 18 decimals
  if (options.chain === CHAIN.ETHEREUM) {
    const minted = await options.getLogs({ target: REPRESENTATION_BRIDGE, eventAbi: REPRESENTATION_MINTED });
    for (const { stratoToken, amount } of minted) {
      dailyIncomingVolume.add(`${CHAIN.STRATO}:${stratoToken.toLowerCase()}`, amount, { skipChain: true });
      dailyIncomingTxCount++;
    }
    const redeemed = await options.getLogs({ target: REPRESENTATION_BRIDGE, eventAbi: REDEMPTION_REQUESTED });
    const representationTokens = [...new Set(redeemed.map((l: any) => l.representationToken.toLowerCase()))];
    const stratoTokens = await options.api.multiCall({ target: REPRESENTATION_BRIDGE, abi: "function representationToStrato(address) view returns (address)", calls: representationTokens });
    const stratoOf = Object.fromEntries(representationTokens.map((token, i) => [token, stratoTokens[i]]));
    for (const { representationToken, amount } of redeemed) {
      const stratoToken = stratoOf[representationToken.toLowerCase()];
      if (!stratoToken || stratoToken === ADDRESSES.null) throw new Error(`strato-bridge: unmapped representation token ${representationToken}`);
      dailyOutgoingVolume.add(`${CHAIN.STRATO}:${stratoToken.toLowerCase()}`, amount, { skipChain: true });
      dailyOutgoingTxCount++;
    }
  }

  return { dailyOutgoingVolume, dailyIncomingVolume, dailyOutgoingTxCount, dailyIncomingTxCount };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    OutgoingVolume: "Tokens deposited into the STRATO bridge through its DepositRouter on each chain, plus STRATO representation tokens redeemed on Ethereum to return to STRATO.",
    IncomingVolume: "Tokens and gas tokens the bridge custody Safe pays out on each chain for withdrawals from STRATO, plus STRATO representation tokens minted on Ethereum. Safe calls that are not plain transfers (swaps, approvals, bridge administration) are excluded.",
    OutgoingTxCount: "Number of DepositRouter deposits plus representation-token redemptions.",
    IncomingTxCount: "Number of Safe payouts plus representation-token mints.",
  },
};

export default adapter;
