// Solana helpers on top of `sdk.chains.svm`. The RPC transport (endpoint from `SOLANA_RPC`,
// per-chain rate limiting, retries) and the codecs (base58, I80F48, PDA derivation, SPL
// layouts) live in the sdk; this file only keeps the adapter-facing signatures stable.
import * as sdk from "@defillama/sdk";
import "./env"; // copies the repo's default endpoints (SOLANA_RPC, ...) into process.env for the sdk

const svm = sdk.chains.svm

// Flat SOL transfers (lamports) that swaps made outside trading bots send to bot fee wallets whatever the trade size, e.g. tx
// 4Uf8f5szgbVoRTKv4QsrpziyGXwDMbXEvy3mgUeDt8TKVdUYSYqAJFntWNsNp12K7Vd3XoacuS143X5VhNR8hY8d: a fee-wallet receipt of only these is no bot trade or fee.
export const SOLANA_FLAT_TRANSFER_LAMPORTS = '1, 1000, 101000'

// UI amount (already divided by decimals) of an SPL mint's total supply.
export async function getTokenSupply(token: string): Promise<number> {
  const { uiAmount } = await svm.getTokenSupply({ token })
  return uiAmount
}

// UI amount of `token` held by `account`, summed over all of its token accounts.
export async function getTokenBalance(token: string, account: string): Promise<number> {
  const accounts = await svm.getTokenAccountsByOwner({ owner: account, mint: token })
  return accounts.reduce((total, i) => total + i.uiAmount, 0)
}

// Raw JSON-RPC call against the configured Solana endpoint; returns `result`.
export async function solanaRpc(method: string, params: any[] = []): Promise<any> {
  return svm.call({ method, params })
}

async function getSlotTime(slot: number): Promise<number> {
  for (let s = slot; s < slot + 50; s++) {
    const time = await solanaRpc("getBlockTime", [s]);
    if (time != null) return time; // skipped slots have no block time, use the next produced one
  }
  throw new Error(`no Solana block time around slot ${slot}`);
}

// Slot whose block time is within 30s of `timestamp`. Secant search from the latest finalized slot, measuring the
// slot rate between the last two points (it drifts from the nominal 400ms).
export async function getSlotAtTimestamp(timestamp: number): Promise<number> {
  const latest: number = await solanaRpc("getSlot", [{ commitment: "finalized" }]);
  let prev = { slot: latest - 100_000, time: await getSlotTime(latest - 100_000) };
  let curr = { slot: latest, time: await getSlotTime(latest) };
  if (timestamp >= curr.time) return latest;
  for (let i = 0; i < 10; i++) {
    const diff = timestamp - curr.time;
    if (Math.abs(diff) <= 30) return curr.slot;
    const secondsPerSlot = (curr.time - prev.time) / (curr.slot - prev.slot) || 0.4;
    const slot = Math.min(latest, curr.slot + Math.round(diff / secondsPerSlot));
    prev = curr;
    curr = { slot, time: await getSlotTime(slot) };
  }
  throw new Error(`could not resolve a Solana slot for ${timestamp}`);
}

// rpc
export const getProgramAccounts = svm.getProgramAccounts
export const getAccounts = svm.getAccounts
export const getMultipleAccounts = svm.getAccounts
export const getAccountInfo = svm.getAccountInfo
export const getAccountBuffer = svm.getAccountBuffer
export const getAccountBuffers = svm.getAccountBuffers
export const getSignaturesForAddress = svm.getSignaturesForAddress
export const getTransaction = svm.getTransaction

// codecs
export const extractPubkey = svm.extractPubkey
export const readI80F48 = svm.readI80F48
export const i80f48ToNumber = svm.i80f48ToNumber
export const readBigUInt64LE = svm.readBigUInt64LE
export const base58Encode = svm.base58Encode
export const base58Decode = svm.base58Decode
export const isValidPublicKey = svm.isValidPublicKey
export const findProgramAddress = svm.findProgramAddress
export const createProgramAddress = svm.createProgramAddress
export const getAssociatedTokenAddress = svm.getAssociatedTokenAddress
export const decodeMintAccount = svm.decodeMintAccount
export const decodeTokenAccount = svm.decodeTokenAccount
export const decodeStakePool = svm.decodeStakePool

export type { AccountInfo, ProgramAccount, SignatureInfo, TokenSupply } from "@defillama/sdk/build/chains/svm"
