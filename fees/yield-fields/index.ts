import { encodeBytes32String } from "ethers";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Yield Fields mainnet proxies, https://yieldfields.fun/docs
const CORN_HUB = "0x8C1e23Bc90F88DdC8CBA7256798aCbD745072524";
const DEED_STAKING = "0x0AcFcD1483686fcd94DABeA03714321d0E05fc8D";
// YieldHook and its registry's TAX_SPLITTER, BUYBACK_VAULT (Farmers Co-op) and EXTRA_TAX_RECIPIENT (Treasury Safe).
const HOOK = "0xb17F8F2028325Be1ec3E2157e215c4107EAE9FEC";
const SPLITTER = "0x47961a592690d7f11ef44c2118c6b62c9ff39ab5";
const COOP = "0xf17f4e02bfe9f1712b198162f7e5fca65af01b4f";
const TEAM_KEY = encodeBytes32String("TEAM");
const DEED_KEY = encodeBytes32String("DEED_BACKING");
const BPS = 10_000n;

// Farmers Co-op (BuybackVault) burn schedule by block, from SplitSet and CallerRewardSet logs.
// Robinhood Chain's public RPC is non-archival so historical eth_call on burnBps()/callerRewardBps()
// fails; switching by block keeps hourly pulls and historical refills reliable.
// Future SplitSet or CallerRewardSet changes on COOP require appending an entry here.
const COOP_BURN_SCHEDULE: { fromBlock: number; burnBps: bigint; callerRewardBps: bigint }[] = [
  { fromBlock: 0, burnBps: 0n, callerRewardBps: 5n },
  // SplitSet on COOP at block 141258779 (2026-12-18 16:24:11 UTC): burnBps 0 -> 1000 (10%), callerRewardBps 5 (0.05%).
  { fromBlock: 141258779, burnBps: 1000n, callerRewardBps: 5n },
];

// Project wallets observed building structures or purchasing packs, checked against Yield Fields deployment records.
const projectBuilders = new Set([
  "0x1e66eec5e127259e3da6260e9f4a900ddc0b9d2f", // Deployer
  "0x11ec1bd59efc667c5d9bbb5b5cd365dec8dee2cb", // Former treasury signer
  "0xb44e16db19937b0b0a1c1a238063515b18b97a84", // Game operator
]);

function coopBurnShare(amount: bigint, log: any): bigint {
  const blockNumber = Number(log.blockNumber ?? log.block_number ?? log.block);
  if (!Number.isFinite(blockNumber)) {
    throw new Error("yield-fields: decoded log is missing blockNumber");
  }
  let burnBps = 0n;
  let callerRewardBps = 0n;
  for (const entry of COOP_BURN_SCHEDULE) {
    if (blockNumber >= entry.fromBlock) {
      burnBps = entry.burnBps;
      callerRewardBps = entry.callerRewardBps;
    }
  }
  if (burnBps === 0n) return 0n;
  return (amount * (BPS - callerRewardBps) * burnBps) / (BPS * BPS);
}

// Cheap config-drift guard: when toApi can read COOP state, verify burnBps/callerRewardBps still
// match the latest schedule entry. Historical calls fail on non-archival RPCs and are skipped.
async function verifyLatestBurnConfig(options: FetchOptions) {
  const latest = COOP_BURN_SCHEDULE[COOP_BURN_SCHEDULE.length - 1];
  const toBlock = Number(options.toApi?.block);
  if (Number.isFinite(toBlock) && toBlock < latest.fromBlock) return;

  let onchainBurnBps: string | number | undefined;
  let onchainCallerRewardBps: string | number | undefined;
  try {
    onchainBurnBps = await options.toApi.call({ target: COOP, abi: "function burnBps() view returns (uint16)" });
  } catch { /* non-archival RPC fails on historical blocks */ }
  try {
    onchainCallerRewardBps = await options.toApi.call({ target: COOP, abi: "function callerRewardBps() view returns (uint16)" });
  } catch { /* non-archival RPC fails on historical blocks */ }

  if (onchainBurnBps != null && BigInt(onchainBurnBps) !== latest.burnBps) {
    throw new Error(`yield-fields: COOP burnBps is ${onchainBurnBps} (expected ${latest.burnBps}); COOP_BURN_SCHEDULE needs an update`);
  }
  if (onchainCallerRewardBps != null && BigInt(onchainCallerRewardBps) !== latest.callerRewardBps) {
    throw new Error(`yield-fields: COOP callerRewardBps is ${onchainCallerRewardBps} (expected ${latest.callerRewardBps}); COOP_BURN_SCHEDULE needs an update`);
  }
}

const txHashOf = (log: any) => (log.transactionHash ?? log.transaction_hash ?? "").toLowerCase();

// _build emits one BackingReceived right after the last DeedStructureBuilt of a batch; plain ETH transfers emit it without a build.
async function structureFees({ getLogs }: FetchOptions) {
  const builds = await getLogs({
    target: DEED_STAKING, onlyArgs: false,
    eventAbi: "event DeedStructureBuilt(address indexed player, uint256 indexed deedId, uint8 structureId)",
  });
  const receipts = await getLogs({
    target: DEED_STAKING, onlyArgs: false,
    eventAbi: "event BackingReceived(address indexed from, uint256 amount)",
  });
  const paymentKey = (log: any, payer: string, offset = 0) =>
    `${log.transactionHash}:${Number(log.logIndex) + offset}:${payer.toLowerCase()}`;
  const payments = new Set(builds.map(build => paymentKey(build, build.args.player, 1)));
  let total = 0n;
  for (const receipt of receipts) {
    const { from, amount } = receipt.args;
    if (!projectBuilders.has(from.toLowerCase()) && payments.has(paymentKey(receipt, from))) total += BigInt(amount);
  }
  return total;
}

const fetch = async (options: FetchOptions) => {
  await verifyLatestBurnConfig(options);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const packs = await options.getLogs({
    target: CORN_HUB,
    eventAbi: "event PacksPurchased(address indexed purchaser, uint8 indexed packId, uint32 qty, uint256 paid)",
  });
  let packVolume = 0n;
  for (const pack of packs) {
    if (!projectBuilders.has(pack.purchaser.toLowerCase())) packVolume += BigInt(pack.paid);
  }
  dailyVolume.addGasToken(packVolume);

  const sales = await options.getLogs({
    target: CORN_HUB, onlyArgs: false,
    eventAbi: "event VegetablesSold(address indexed player, bytes32 indexed saleId, uint8 sellType, uint256 value, uint256 paid, uint256 fee)",
  });
  const pigs = await options.getLogs({
    target: CORN_HUB, onlyArgs: false,
    eventAbi: "event TrufflePigBought(address indexed user, uint256 feePaid)",
  });

  let coopDues = 0n;
  let coopDuesBurn = 0n;
  for (const sale of sales) {
    const fee = BigInt(sale.args.fee);
    coopDues += fee;
    coopDuesBurn += coopBurnShare(fee, sale);
  }
  let pigFees = 0n;
  let pigBurn = 0n;
  for (const pig of pigs) {
    const feePaid = BigInt(pig.args.feePaid);
    pigFees += feePaid;
    pigBurn += coopBurnShare(feePaid, pig);
  }
  const structures = await structureFees(options);

  dailyFees.addGasToken(coopDues, "Vegetable Sale Fees");
  dailySupplySideRevenue.addGasToken(coopDues - coopDuesBurn, "Vegetable Sale Fees To Farmers Co-op");
  dailyFees.addGasToken(pigFees, "Truffle Pig Fees");
  dailySupplySideRevenue.addGasToken(pigFees - pigBurn, "Truffle Pig Fees To Farmers Co-op");
  dailyFees.addGasToken(structures, "Structure Build Fees");
  dailySupplySideRevenue.addGasToken(structures, "Structure Build Fees To Deed Owners");

  let coopBurn = coopDuesBurn + pigBurn;

  const forwarded = await options.getLogs({
    target: HOOK, onlyArgs: false,
    eventAbi: "event TaxesForwarded(address indexed to, uint256 amount)",
  });
  // YFTaxSplitter accepts ETH from anyone and pays out its whole balance; record transactions
  // where the hook forwarded swap taxes to SPLITTER so direct donations are not counted as fees.
  const splitterFundedTxs = new Set<string>();
  for (const fwd of forwarded) {
    const { to, amount } = fwd.args;
    const amt = BigInt(amount);
    const recipient = to.toLowerCase();
    if (recipient === SPLITTER) {
      const txHash = txHashOf(fwd);
      if (txHash) splitterFundedTxs.add(txHash);
      continue;
    }
    if (recipient === COOP) {
      const burn = coopBurnShare(amt, fwd);
      dailyFees.addGasToken(amt, "Sell Surge");
      dailySupplySideRevenue.addGasToken(amt - burn, "Sell Surge To Farmers Co-op");
      coopBurn += burn;
    } else {
      dailyFees.addGasToken(amt, "Launch Tax");
      dailySupplySideRevenue.addGasToken(amt, "Launch Tax To Farmers Co-op And Deed Owners");
    }
  }

  const payouts = await options.getLogs({
    target: SPLITTER, onlyArgs: false,
    eventAbi: "event Paid(bytes32 indexed key, address indexed to, uint256 amount)",
  });
  for (const payout of payouts) {
    if (!splitterFundedTxs.has(txHashOf(payout))) continue;
    const { key, to, amount } = payout.args;
    const amt = BigInt(amount);
    if (key === TEAM_KEY) {
      dailyFees.addGasToken(amt, "Base Swap Tax");
      dailyRevenue.addGasToken(amt, "Base Swap Tax To Team");
      dailyProtocolRevenue.addGasToken(amt, "Base Swap Tax To Team");
    } else if (key === DEED_KEY) {
      dailyFees.addGasToken(amt, "Base Swap Tax");
      dailySupplySideRevenue.addGasToken(amt, "Base Swap Tax To Deed Owners");
    } else if (to.toLowerCase() === COOP) {
      const burn = coopBurnShare(amt, payout);
      dailyFees.addGasToken(amt, "Base Swap Tax");
      dailySupplySideRevenue.addGasToken(amt - burn, "Base Swap Tax To Farmers Co-op");
      coopBurn += burn;
    }
    // Skip any other splitter key or non-COOP recipient rather than misattributing it to the Co-op.
  }

  if (coopBurn > 0n) {
    dailyRevenue.addGasToken(coopBurn, "Co-op Fees To Token Buybacks");
    dailyHoldersRevenue.addGasToken(coopBurn, "Token Buy Back");
  }

  return {
    dailyVolume,
    dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-03", // First eligible player build, block 105083533.
  fetch,
  methodology: {
    Volume: "Gross ETH players spend on Seed Packs. Pack ETH funds the CornHub's crop purchases from players, so it is shown as volume, not fees.",
    Fees: "ETH fees on vegetable sales, Truffle Pig purchases and structure builds, plus ETH taxes on $YIELD swaps through the Yield Fields hook. NFT royalties are left out, as OpenSea already counts them.",
    SupplySideRevenue: "The Farmers Co-op receives Co-op Dues, Truffle Pig fees, 55% of the base swap tax and the sell surge; the share that funds player rewards (excluding the part attributed to buying and burning $YIELD, and including a small caller reward paid to whoever triggers a buy) is supply-side revenue. Deed owners receive structure build fees and 35% of the base swap tax. The launch tax went to Deed owners and the Co-op.",
    Revenue: "The team's 10% of the base swap tax, plus the part of Farmers Co-op fees used to buy and burn $YIELD.",
    ProtocolRevenue: "The team's 10% of the base swap tax.",
    HoldersRevenue: "Share of Farmers Co-op fees attributed to buying $YIELD on the market and burning it, using the Co-op's burn split when each fee arrives.",
  },
  breakdownMethodology: {
    Fees: {
      "Vegetable Sale Fees": "Co-op Dues deducted from vegetable sales at the CornHub.",
      "Truffle Pig Fees": "ETH paid to buy Truffle Pigs.",
      "Structure Build Fees": "ETH players pay to build structures on Deeds, excluding project wallets.",
      "Base Swap Tax": "The standard ETH tax on $YIELD buys and sells.",
      "Sell Surge": "An extra ETH tax on $YIELD sells when selling pressure is high.",
      "Launch Tax": "An extra ETH tax on $YIELD buys during the first six hours of trading on December 2, 2026.",
    },
    SupplySideRevenue: {
      "Vegetable Sale Fees To Farmers Co-op": "Co-op Dues routed to the Farmers Co-op to buy $YIELD for player rewards, excluding the part used for burns.",
      "Truffle Pig Fees To Farmers Co-op": "Truffle Pig fees routed to the Farmers Co-op to buy $YIELD for player rewards, excluding the part used for burns.",
      "Structure Build Fees To Deed Owners": "All structure build fees go to Deed owners.",
      "Base Swap Tax To Farmers Co-op": "55% of the base swap tax routed to the Farmers Co-op to buy $YIELD for player rewards, excluding the part used for burns.",
      "Base Swap Tax To Deed Owners": "35% of the base swap tax goes to Deed owners.",
      "Sell Surge To Farmers Co-op": "The sell surge routed to the Farmers Co-op to buy $YIELD for player rewards, excluding the part used for burns.",
      "Launch Tax To Farmers Co-op And Deed Owners": "The Treasury Safe paid 40% of the launch tax to Deed owners and holds the rest for the Farmers Co-op.",
    },
    Revenue: {
      "Base Swap Tax To Team": "The team keeps 10% of the base swap tax.",
      "Co-op Fees To Token Buybacks": "Share of Farmers Co-op fees attributed to buying $YIELD on the market and burning it, using the Co-op's burn split when each fee arrives.",
    },
    ProtocolRevenue: {
      "Base Swap Tax To Team": "The team keeps 10% of the base swap tax.",
    },
    HoldersRevenue: {
      "Token Buy Back": "Share of Farmers Co-op fees attributed to buying $YIELD on the market and burning it, using the Co-op's burn split when each fee arrives.",
    },
  },
};

export default adapter;
