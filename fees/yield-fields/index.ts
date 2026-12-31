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
// First Co-op SplitSet with a burn, 2026-12-18. burnBps() reads 100% or reverts before the Co-op's first buy, so earlier windows use 0.
const COOP_BURN_START_BLOCK = 141258779;

// Project wallets observed building structures, checked against Yield Fields deployment records.
const projectBuilders = new Set([
  "0x1e66eec5e127259e3da6260e9f4a900ddc0b9d2f", // Deployer
  "0x11ec1bd59efc667c5d9bbb5b5cd365dec8dee2cb", // Former treasury signer
  "0xb44e16db19937b0b0a1c1a238063515b18b97a84", // Game operator
]);

async function getCoopBurnBps({ getToBlock, toApi }: FetchOptions) {
  if (await getToBlock() < COOP_BURN_START_BLOCK) return 0n;
  return BigInt(await toApi.call({ target: COOP, abi: "function burnBps() view returns (uint16)" }));
}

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
  const burnBps = await getCoopBurnBps(options);
  const burnShare = (amount: bigint) => amount * burnBps / 10_000n;

  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const sales = await options.getLogs({
    target: CORN_HUB,
    eventAbi: "event VegetablesSold(address indexed player, bytes32 indexed saleId, uint8 sellType, uint256 value, uint256 paid, uint256 fee)",
  });
  const pigs = await options.getLogs({
    target: CORN_HUB,
    eventAbi: "event TrufflePigBought(address indexed user, uint256 feePaid)",
  });
  const coopDues = sales.reduce((sum, sale) => sum + BigInt(sale.fee), 0n);
  const pigFees = pigs.reduce((sum, pig) => sum + BigInt(pig.feePaid), 0n);
  const structures = await structureFees(options);

  dailyFees.addGasToken(coopDues, "Vegetable Sale Fees");
  dailySupplySideRevenue.addGasToken(coopDues - burnShare(coopDues), "Vegetable Sale Fees To Farmers Co-op");
  dailyFees.addGasToken(pigFees, "Truffle Pig Fees");
  dailySupplySideRevenue.addGasToken(pigFees - burnShare(pigFees), "Truffle Pig Fees To Farmers Co-op");
  dailyFees.addGasToken(structures, "Structure Build Fees");
  dailySupplySideRevenue.addGasToken(structures, "Structure Build Fees To Deed Owners");

  let coopBurn = burnShare(coopDues) + burnShare(pigFees);

  const forwarded = await options.getLogs({
    target: HOOK,
    eventAbi: "event TaxesForwarded(address indexed to, uint256 amount)",
  });
  for (const { to, amount } of forwarded) {
    const recipient = to.toLowerCase();
    if (recipient === SPLITTER) continue;
    if (recipient === COOP) {
      const burn = burnShare(BigInt(amount));
      dailyFees.addGasToken(amount, "Sell Surge");
      dailySupplySideRevenue.addGasToken(BigInt(amount) - burn, "Sell Surge To Farmers Co-op");
      coopBurn += burn;
    } else {
      dailyFees.addGasToken(amount, "Launch Tax");
      dailySupplySideRevenue.addGasToken(amount, "Launch Tax To Farmers Co-op And Deed Owners");
    }
  }

  const payouts = await options.getLogs({
    target: SPLITTER,
    eventAbi: "event Paid(bytes32 indexed key, address indexed to, uint256 amount)",
  });
  for (const { key, to, amount } of payouts) {
    dailyFees.addGasToken(amount, "Base Swap Tax");
    if (key === TEAM_KEY) {
      dailyRevenue.addGasToken(amount, "Base Swap Tax To Team");
      dailyProtocolRevenue.addGasToken(amount, "Base Swap Tax To Team");
    } else if (key === DEED_KEY) {
      dailySupplySideRevenue.addGasToken(amount, "Base Swap Tax To Deed Owners");
    } else if (to.toLowerCase() === COOP) {
      const burn = burnShare(BigInt(amount));
      dailySupplySideRevenue.addGasToken(BigInt(amount) - burn, "Base Swap Tax To Farmers Co-op");
      coopBurn += burn;
    } else {
      throw new Error(`yield-fields: unknown tax splitter recipient ${to}`);
    }
  }

  dailyRevenue.addGasToken(coopBurn, "Co-op Fees To Token Buybacks");
  dailyHoldersRevenue.addGasToken(coopBurn, "Token Buy Back");

  return {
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
    Fees: "ETH fees on vegetable sales, Truffle Pig purchases and structure builds, plus ETH taxes on $YIELD swaps through the Yield Fields hook. NFT royalties are left out, as OpenSea already counts them.",
    SupplySideRevenue: "The Farmers Co-op receives Co-op Dues, Truffle Pig fees, 55% of the base swap tax and the sell surge; the share that funds player rewards (excluding the part attributed to buying and burning $YIELD) is supply-side revenue. Deed owners receive structure build fees and 35% of the base swap tax. The launch tax went to Deed owners and the Co-op.",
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
