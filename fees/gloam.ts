import { Balances } from "@defillama/sdk";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getStarknetBlockRange, getStarknetEvents, STARKNET_TRANSFER_SELECTOR } from "../helpers/starknet";
import { getSolanaReceived } from "../helpers/token";
import { getTransactionsWithRetry } from "../helpers/getTxReceipts";

// Gloam's original vault (ShieldPoolPayments). Robinhood Chain, Tempo, Base and Ethereum share one
// address; Elysium and BNB Chain share another (the same deployer at the same nonce).
// Source: https://github.com/gloamtrade/gloam/blob/main/contracts/src/ShieldPoolCore.sol
// Deploy txs: Robinhood Chain 0x585d7310a3b2c29d024ea1dd80ab6b58730df933c470f3ec928fa035d05917bd,
// Tempo 0x2a04959f8980c49506305c72ec68bed261af02d49b8701cad0aeb9c500f4814b
const POOL = "0x39e28cde55cab798874746ac52cb4b5cc99a0194";
const ELYSIUM_POOL = "0x89d3042390204f57b8b4f8949d3c2203e4002164";

// On 8-9 December 2026 every chain moved to a post-quantum vault: the same ShieldPoolPayments code, checking
// hash-based proofs, with the same 0.5% cash-out fee to the same treasury. The original vault keeps the notes
// made before the move until their owner moves them across (GloamVaultMigrate, which pays the original vault's
// cash-out fee on the way out) or cashes out, so fees are read from both.
// Addresses and deploy blocks: https://github.com/gloamtrade/gloam/blob/main/contracts/deployments/pq-plan.json
const PQ_VAULTS: Record<string, string> = {
  [CHAIN.ROBINHOOD]: "0xc62c2485f9cd4485f506be5f8a897645e7cf387e", // deploy block 133321069
  [CHAIN.TEMPO]: "0x9d32c9412d7766d303f33f8188b786d0ab2d1a09", // deploy block 52937341
  [CHAIN.BASE]: "0xecba273cbece6b3b26d8f5c95c52a9685fab45c6", // deploy block 67978015
  [CHAIN.ETHEREUM]: "0x0754b84232f18f6718cf4b7fc6463863a7dae51d", // deploy block 26589843
  [CHAIN.ELYSIUM]: "0x10c4b04c78c9d4713877f36f0ded13ac61f487e1", // deploy block 20559329
  [CHAIN.BSC]: "0x0fc0f7748907300c7f518ae6d5da4d501b5888a2", // deploy block 138264905
};

// Gloam names (GloamNames) on Robinhood Chain: an @name for a Gloam address, paid for each year in
// $GLOAM, which the contract sends to the Gloam treasury in the same transaction. One registry serves
// every chain. Source: https://github.com/gloamtrade/gloam/blob/main/contracts/src/GloamNames.sol
// Deploy tx 0xfb36dd019d816de8d55c2881ad2266bb9804e9af6ef69b9bbdf18e88f5227918 (block 119798738)
const NAMES = "0x62c435ce6886fa91e3b0e91500c6dc9219723457";
const NAME_REGISTRATION = "Name registration fees";
const NAME_RENEWAL = "Name renewal fees";

// Starknet relay: takes a fixed USDC fee (0.25 now) on each move it sends for a user and receives
// no other USDC. Live terms: https://www.gloam.trade/api/starknet/relay
const STARKNET_RELAY = "0x4599d3c3b2563458752733b983e57d3df55decfbc66f33d432ca8f5db3ae4ec";
const RELAY_FEES = "Relay fees";

// Solana: Gloam runs on Helius Privacy Rings, whose pool takes no fee, so a cash out in Gloam is two withdrawals:
// the amount less 0.5% to where it goes, then the 0.5% to Gloam's Solana treasury, a wallet set aside for the
// fee (https://github.com/gloamtrade/gloam/blob/main/app/src/lib/solanaRings/cashOutFee.ts).
// The fee began on 4 December 2026, but the only inflows before 8 December were the treasury's own test round
// trip through the pool on 7 December (a cash out to itself and the fee on its own cash out), which are not user
// fees, so Solana is counted from 8 December.
const SOLANA_TREASURY = "HzBmGsdh5WkKDg2ZAgn6yW9pyXR3qbUHNLL2Jb1F1gA8";
const SOLANA_ZEC = "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS"; // the ZEC mint Gloam lists on Privacy Rings
const SOLANA_ASSETS = [ADDRESSES.solana.SOL, ADDRESSES.solana.USDC, ADDRESSES.solana.USDT, SOLANA_ZEC];

// Cloak on Elysium: Gloam gives Cloak half of the vaults' cash-out fee on each withdrawal Cloak makes from them, in
// the asset the fee was taken in, paid monthly off-chain (agreed 10 December 2026, owed from Elysium block 6038202,
// where Cloak v2 went live next to Gloam's vault). A withdrawal is Cloak's when Cloak's keeper sent it or it called
// one of Cloak's contracts. Nothing else is shared. Cloak's own adapter (fees/cloak) does not count this share.
// Contracts: https://github.com/cloakonelysium-beep/Cloak/blob/main/deployments/elysium-mainnet-gloam.json and
// elysium-mainnet-drops.json; keeper: https://github.com/cloakonelysium-beep/Cloak/blob/main/docs/WALLETS.md
const CLOAK_KEEPER = "0x4039f9dd5198108e417a6e568d53b4a8fd0f5442";
const CLOAK_CONTRACTS = new Set([
  "0x13de29b8801fcaba9d476c68869a4286cf3203b3", // router
  "0xa0aed21d694809ade5b001d413c826ca63247818", // launchSwapV4
  "0xabc13cb154e5c708600d54622bc37fb4ec14b16a", // batcherV4
  "0xe2a8af9c67e63b7be92c3d1cc308496ba5c8ef9e", // receive
  "0x03344099637832bb26922dca9178675244271758", // bids
  "0xdcd44b68626d5b9c6cff317e2f41992481997d91", // fundsGate
  "0x849097aa6081aa9977ceaf30b6d1cd8467b01726", // launchVault
  "0x5ab0ecc7cc6654cf1bfc7247cfeee1ab2887046d", // ecosystemVault
  "0x01bbba502e4a9bef60f261cf04d8d04e48f2fb12", // launchFactory
  "0x6b10a7c9873a99d69a68456bfc34b204b85c0ca3", // dropFactory
  "0x6c3e17b589c5514b8db61d6533231612f5b012d7", // spotBook
  "0xa995207204e79459caed54f26580ed3676b0d7d9", // escrowDropFactory
]);
const CLOAK_SHARE_FROM_BLOCK = 6038202;
const CLOAK_SHARE = "Cloak partner share of cash-out fees";

// $GLOAM on Robinhood Chain, priced through its CoinGecko id (https://www.coingecko.com/en/coins/gloam).
const GLOAM = "0xdcd885f5c60b3ad49f6d58718696417314e8724d";

// unshield() keeps withdrawFeeBps (50 bps = 0.5% now, capped at 1% in the contract) of every
// cash-out in the pool as feesOwed[asset] and emits WithdrawFee. collectFees() later sends it to the
// fee recipient, so fees are counted when they are charged, not when they are collected.
const abis = {
  withdrawFee: "event WithdrawFee(bytes32 indexed nullifier, address indexed asset, uint256 fee)",
  nameRegistered:
    "event NameRegistered(bytes32 indexed node, string name, address indexed holder, bytes32 keyX, bytes32 keyY, uint64 expires, uint256 paid)",
  nameRenewed: "event NameRenewed(bytes32 indexed node, uint64 expires, uint256 paid)",
};

// the original vault first, then the post-quantum vault
const chainConfig: Record<string, { start: string; vaults: string[] }> = {
  [CHAIN.ROBINHOOD]: { start: "2026-10-21", vaults: [POOL, PQ_VAULTS[CHAIN.ROBINHOOD]] }, // deploy block 94194599
  [CHAIN.TEMPO]: { start: "2026-10-21", vaults: [POOL, PQ_VAULTS[CHAIN.TEMPO]] }, // deploy block 45172561
  [CHAIN.BASE]: { start: "2026-10-26", vaults: [POOL, PQ_VAULTS[CHAIN.BASE]] }, // deploy block 53109632
  [CHAIN.ETHEREUM]: { start: "2026-10-26", vaults: [POOL, PQ_VAULTS[CHAIN.ETHEREUM]] }, // deploy block 26276183
  [CHAIN.ELYSIUM]: { start: "2026-11-09", vaults: [ELYSIUM_POOL, PQ_VAULTS[CHAIN.ELYSIUM]] }, // deploy block 3248495
  [CHAIN.BSC]: { start: "2026-11-19", vaults: [ELYSIUM_POOL, PQ_VAULTS[CHAIN.BSC]] }, // deploy block 134431196
};

const allFeesToProtocol = (dailyFees: Balances) => ({
  dailyFees,
  dailyUserFees: dailyFees,
  dailyRevenue: dailyFees,
  dailyProtocolRevenue: dailyFees,
});

// the window's Elysium withdrawals that are Cloak's (by transaction hash)
async function cloakWithdrawals(options: FetchOptions, logs: any[]): Promise<Set<string>> {
  const hashes = [...new Set(logs.filter((l) => l.blockNumber >= CLOAK_SHARE_FROM_BLOCK).map((l) => l.transactionHash.toLowerCase()))];
  const cloak = new Set<string>();
  if (!hashes.length) return cloak;
  const txs = await getTransactionsWithRetry(options.chain, hashes);
  txs.forEach((tx, i) => {
    // an unread transaction would put Cloak's half in Gloam's revenue, so fail the window instead
    if (!tx) throw new Error(`gloam: could not read Elysium transaction ${hashes[i]}`);
    if (tx.from?.toLowerCase() === CLOAK_KEEPER || CLOAK_CONTRACTS.has((tx.to ?? "").toLowerCase())) cloak.add(hashes[i]);
  });
  return cloak;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const add = (balances: Balances, asset: string, amount: bigint, label: string) => {
    if (asset.toLowerCase() === GLOAM) balances.addCGToken("gloam", Number(amount) / 1e18, label);
    else balances.add(asset, amount, label);
  };

  const logs = await options.getLogs({ targets: chainConfig[options.chain].vaults, eventAbi: abis.withdrawFee, onlyArgs: false });
  const cloak = options.chain === CHAIN.ELYSIUM ? await cloakWithdrawals(options, logs) : new Set<string>();
  for (const log of logs) {
    const asset: string = log.args.asset;
    const fee = BigInt(log.args.fee);
    const toCloak = cloak.has(log.transactionHash.toLowerCase()) ? fee / 2n : 0n;
    add(dailyFees, asset, fee, METRIC.DEPOSIT_WITHDRAW_FEES);
    add(dailyRevenue, asset, fee - toCloak, METRIC.DEPOSIT_WITHDRAW_FEES);
    if (toCloak > 0n) add(dailySupplySideRevenue, asset, toCloak, CLOAK_SHARE);
  }

  if (options.chain === CHAIN.ROBINHOOD) {
    const [registered, renewed] = await Promise.all([
      options.getLogs({ target: NAMES, eventAbi: abis.nameRegistered }),
      options.getLogs({ target: NAMES, eventAbi: abis.nameRenewed }),
    ]);
    for (const log of registered) {
      dailyFees.addCGToken("gloam", Number(log.paid) / 1e18, NAME_REGISTRATION);
      dailyRevenue.addCGToken("gloam", Number(log.paid) / 1e18, NAME_REGISTRATION);
    }
    for (const log of renewed) {
      dailyFees.addCGToken("gloam", Number(log.paid) / 1e18, NAME_RENEWAL);
      dailyRevenue.addCGToken("gloam", Number(log.paid) / 1e18, NAME_RENEWAL);
    }
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const fetchStarknetRelayFees = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  const transfersToRelay = await getStarknetEvents({
    fromBlock,
    toBlock,
    keys: [[STARKNET_TRANSFER_SELECTOR], [], [STARKNET_RELAY]],
    address: ADDRESSES.starknet.USDC_CIRCLE,
  });
  for (const { data } of transfersToRelay) {
    const amount = BigInt(data[0]) + (BigInt(data[1]) << 128n);
    dailyFees.add(ADDRESSES.starknet.USDC_CIRCLE, amount, RELAY_FEES);
  }
  return allFeesToProtocol(dailyFees);
};

const fetchSolanaCashOutFees = async (options: FetchOptions) => {
  const received = await getSolanaReceived({
    options,
    target: SOLANA_TREASURY,
    mints: SOLANA_ASSETS,
    blacklists: [SOLANA_TREASURY],
    blacklist_signers: [SOLANA_TREASURY],
  });
  const dailyFees = options.createBalances();
  dailyFees.addBalances(received, METRIC.DEPOSIT_WITHDRAW_FEES);
  return allFeesToProtocol(dailyFees);
};

const methodology = {
  Fees: "A 0.5% fee on every cash-out from Gloam's vaults (the post-quantum vault and the original vault on each EVM chain) and on Solana, the yearly $GLOAM price of Gloam names (@names), and on Starknet a fixed relay fee on each move Gloam's relay sends. Deposits and private payments are free.",
  UserFees: "Users pay the 0.5% cash-out fee, taken from the amount they cash out, the price of the names they register or renew, and the Starknet relay fee.",
  Revenue: "Cash-out fees and name payments go to the Gloam treasury (on Solana, Gloam's Solana treasury), less Cloak's half of the cash-out fee on Cloak's withdrawals on Elysium; Starknet relay fees go to Gloam's relay.",
  ProtocolRevenue: "Cash-out fees and name payments go to the Gloam treasury (on Solana, Gloam's Solana treasury), less Cloak's half of the cash-out fee on Cloak's withdrawals on Elysium; Starknet relay fees go to Gloam's relay.",
  SupplySideRevenue: "On Elysium, half of the cash-out fee on each withdrawal Cloak makes from Gloam's vaults (one Cloak's keeper sent or that called one of Cloak's contracts), which Gloam pays Cloak monthly in the asset the fee was taken in, from Elysium block 6038202. No other fee is shared.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "0.5% of every cash-out (unshield) from the vaults, read from WithdrawFee events on both the post-quantum and the original vault; on Solana, the 0.5% withdrawn to Gloam's Solana treasury after each cash-out.",
    [NAME_REGISTRATION]: "$GLOAM paid to register a Gloam name (50 / 15 / 5 GLOAM a year for 3 / 4 / 5+ characters), read from NameRegistered events.",
    [NAME_RENEWAL]: "$GLOAM paid to renew a Gloam name, read from NameRenewed events.",
    [RELAY_FEES]: "A fixed USDC fee (0.25 now) on each Starknet move Gloam's relay sends for a user (add, pay, cash out), read from USDC transfers to the relay.",
  },
  UserFees: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "0.5% of every cash-out, paid by the user cashing out.",
    [NAME_REGISTRATION]: "Paid by whoever registers the name.",
    [NAME_RENEWAL]: "Paid by whoever renews the name.",
    [RELAY_FEES]: "Paid by the user whose move the relay sends.",
  },
  Revenue: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "Cash-out fees kept by Gloam: all of them, less Cloak's half on Cloak's withdrawals on Elysium.",
    [NAME_REGISTRATION]: "All name payments go to the Gloam treasury.",
    [NAME_RENEWAL]: "All name payments go to the Gloam treasury.",
    [RELAY_FEES]: "Kept by Gloam's Starknet relay, which pays the proving and STRK gas for those moves.",
  },
  ProtocolRevenue: {
    [METRIC.DEPOSIT_WITHDRAW_FEES]: "Cash-out fees go to the Gloam treasury 0xB3900ac9350903218e4c7597bAb0f008F01B30B8, and on Solana to Gloam's Solana treasury HzBmGsdh5WkKDg2ZAgn6yW9pyXR3qbUHNLL2Jb1F1gA8, less Cloak's half on Cloak's withdrawals on Elysium.",
    [NAME_REGISTRATION]: "Sent by the GloamNames contract to the Gloam treasury 0xB3900ac9350903218e4c7597bAb0f008F01B30B8 in the same transaction.",
    [NAME_RENEWAL]: "Sent by the GloamNames contract to the Gloam treasury 0xB3900ac9350903218e4c7597bAb0f008F01B30B8 in the same transaction.",
    [RELAY_FEES]: "Paid to Gloam's Starknet relay 0x04599d3c3b2563458752733b983e57d3df55decfbc66f33d432ca8f5db3ae4ec.",
  },
  SupplySideRevenue: {
    [CLOAK_SHARE]: "Half of the cash-out fee on each Cloak withdrawal from Gloam's Elysium vaults (sent by Cloak's keeper 0x4039F9dD5198108e417A6e568D53b4A8Fd0F5442 or calling one of Cloak's contracts), paid by Gloam to Cloak monthly in the asset the fee was taken in.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  dependencies: [Dependencies.ALLIUM], // Solana
  fetch,
  adapter: {
    ...chainConfig,
    [CHAIN.STARKNET]: { start: "2026-11-27", fetch: fetchStarknetRelayFees }, // relay deploy block 18596782
    [CHAIN.SOLANA]: { start: "2026-12-08", fetch: fetchSolanaCashOutFees },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
