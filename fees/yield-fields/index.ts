import { encodeBytes32String } from "ethers";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Yield Fields mainnet proxies, https://yieldfields.fun/docs
const CORN_HUB = "0x8C1e23Bc90F88DdC8CBA7256798aCbD745072524";
const STAKING = "0x0AcFcD1483686fcd94DABeA03714321d0E05fc8D";
// YieldHook and its registry's TAX_SPLITTER, SELL_SURGE_RECIPIENT and EXTRA_TAX_RECIPIENT.
const HOOK = "0xb17F8F2028325Be1ec3E2157e215c4107EAE9FEC";
const SPLITTER = "0x47961a592690d7f11ef44c2118c6b62c9ff39ab5";
const FUND = "0xf17f4e02bfe9f1712b198162f7e5fca65af01b4f";
const SAFE = "0xeaa5e5e5e29c0a8695795fa9c65615437f92d7ef";
const DEED = encodeBytes32String("DEED_BACKING");

// Project wallets observed building structures, checked against Yield Fields deployment records.
const projectBuilders = new Set([
  "0x1e66eec5e127259e3da6260e9f4a900ddc0b9d2f", // Deployer
  "0x11ec1bd59efc667c5d9bbb5b5cd365dec8dee2cb", // Former treasury signer
  "0xb44e16db19937b0b0a1c1a238063515b18b97a84", // Game operator
]);

function position(log: any) {
  const index = Number(log.logIndex ?? log.index);
  if (!log.transactionHash || !Number.isInteger(index)) throw new Error("Missing log position");
  return index;
}

function paymentKey(log: any, payer: string, offset = 0) {
  return `${log.transactionHash}:${position(log) + offset}:${payer.toLowerCase()}`;
}

async function swapTaxes({ getLogs }: FetchOptions) {
  const tax = { buy: 0n, sell: 0n, surge: 0n, launch: 0n, baseDeeds: 0n, launchDeeds: 0n };
  const charges = await getLogs({
    target: HOOK, onlyArgs: false, eventAbi: "event TaxCollected(bool isBuy, uint256 amount)",
  });
  if (!charges.length) return tax;
  const routes = await getLogs({
    target: HOOK, onlyArgs: false, eventAbi: "event TaxesForwarded(address indexed to, uint256 amount)",
  });
  const paid = await getLogs({
    target: SPLITTER, onlyArgs: false, eventAbi: "event Paid(bytes32 indexed key, address indexed to, uint256 amount)",
  });

  // DEED_BACKING is paid last, immediately before the hook logs the base transfer.
  // Match by position to exclude unrelated splitter deposits and handle multiple swaps per transaction.
  const deeds = new Map(paid.filter(p => p.args.key === DEED)
    .map(p => [paymentKey(p, SPLITTER, 1), BigInt(p.args.amount)]));
  const order = (a: any, b: any) => a.blockNumber - b.blockNumber || position(a) - position(b);
  routes.sort(order);
  let next = 0;
  for (const charge of charges.sort(order)) {
    const { isBuy, amount } = charge.args;
    let base = 0n, extra = 0n;
    while (next < routes.length && order(routes[next], charge) < 0) {
      const route = routes[next++];
      if (route.transactionHash !== charge.transactionHash) throw new Error("Unmatched tax transfer");
      const to = route.args.to.toLowerCase();
      if (to === SPLITTER) {
        const value = BigInt(route.args.amount);
        base += value;
        const share = deeds.get(paymentKey(route, SPLITTER));
        // The splitter skips zero payouts. At 35%, only 1 or 2 wei can round to zero.
        if (share !== undefined) tax.baseDeeds += share;
        else if (value > 2n) throw new Error("Missing Deed payout");
      } else if (to === (isBuy ? SAFE : FUND)) {
        extra += BigInt(route.args.amount);
      } else throw new Error("Unexpected tax recipient");
    }
    if (base + extra !== BigInt(amount)) throw new Error("Tax transfers do not match charge");
    tax[isBuy ? "buy" : "sell"] += BigInt(amount) - extra;
    if (isBuy) {
      tax.launch += extra;
      // Accrue 40% at purchase. The Safe paid it later in one transfer on Dec 2.
      // https://robin.etherscan.io/tx/0xb94224ede3e74caf6baf3791f4eedd5c0f899268e4b1a24e63e84c87182a4121
      tax.launchDeeds += extra * 2n / 5n;
    } else tax.surge += extra;
  }
  if (next !== routes.length) throw new Error("Unmatched tax transfer");
  return tax;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  const sales = await options.getLogs({
    target: CORN_HUB,
    eventAbi: "event VegetablesSold(address indexed player, bytes32 indexed saleId, uint8 sellType, uint256 value, uint256 paid, uint256 fee)",
  });
  const pigs = await options.getLogs({
    target: CORN_HUB,
    eventAbi: "event TrufflePigBought(address indexed user, uint256 feePaid)",
  });
  const dues = sales.reduce((sum, sale) => sum + BigInt(sale.fee), 0n);
  const pigFees = pigs.reduce((sum, pig) => sum + BigInt(pig.feePaid), 0n);

  // _build emits one receipt immediately after the last build in each batch.
  // Ordinary ETH transfers also emit BackingReceived, without a preceding build.
  const builds = await options.getLogs({
    target: STAKING, onlyArgs: false,
    eventAbi: "event DeedStructureBuilt(address indexed player, uint256 indexed deedId, uint8 structureId)",
  });
  const receipts = await options.getLogs({
    target: STAKING, onlyArgs: false,
    eventAbi: "event BackingReceived(address indexed from, uint256 amount)",
  });
  const payments = new Set(builds.map(b => paymentKey(b, b.args.player, 1)));
  let structures = 0n;
  for (const receipt of receipts) {
    const { from, amount } = receipt.args;
    if (projectBuilders.has(from.toLowerCase())) continue;
    if (payments.delete(paymentKey(receipt, from))) structures += BigInt(amount);
  }

  dailyFees.addGasToken(dues, "Vegetable Sale Fees");
  dailyFees.addGasToken(pigFees, "Truffle Pig Fees");
  dailyFees.addGasToken(structures, "Structure Build Fees");
  dailySupplySideRevenue.addGasToken(structures, "Structure Build Fees To Deed Owners");
  dailyRevenue.addGasToken(dues, "Vegetable Sale Fees To Protocol");
  dailyRevenue.addGasToken(pigFees, "Truffle Pig Fees To Protocol");

  const tax = await swapTaxes(options);
  dailyFees.addGasToken(tax.buy, "Base Buy Tax");
  dailyFees.addGasToken(tax.sell, "Base Sell Tax");
  dailyFees.addGasToken(tax.surge, "Sell Surge");
  dailyFees.addGasToken(tax.launch, "Launch Tax");
  dailySupplySideRevenue.addGasToken(tax.baseDeeds, "Base Tax To Deed Owners");
  dailySupplySideRevenue.addGasToken(tax.launchDeeds, "Launch Tax To Deed Owners");
  dailyRevenue.addGasToken(tax.buy + tax.sell - tax.baseDeeds, "Base Tax To Protocol");
  dailyRevenue.addGasToken(tax.surge, "Sell Surge To Co-op");
  dailyRevenue.addGasToken(tax.launch - tax.launchDeeds, "Launch Tax To Co-op Safe");

  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
};

const revenue = {
  "Vegetable Sale Fees To Protocol": "The protocol keeps all vegetable sale fees.",
  "Truffle Pig Fees To Protocol": "The protocol keeps all Truffle Pig fees.",
  "Base Tax To Protocol": "The team and the Co-op, the protocol's fund, keep the base tax after the Deed owners' share.",
  "Sell Surge To Co-op": "The Co-op, the protocol's fund, receives the entire sell surcharge.",
  "Launch Tax To Co-op Safe": "The Co-op Safe retains 60% of the launch tax.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-03", // First eligible player build, block 105083533.
  fetch,
  methodology: {
    Fees: "Players pay fees on vegetable sales, Truffle Pig purchases and structure builds, plus ETH taxes on $YIELD swaps, excluding NFT royalties already counted by OpenSea.",
    SupplySideRevenue: "Deed owners receive all eligible structure fees and part of the base and launch taxes on $YIELD swaps.",
    Revenue: "Yield Fields keeps vegetable sale and Truffle Pig fees plus the swap taxes left after Deed owners receive their share.",
    ProtocolRevenue: "The team and the Co-op, the protocol's fund, retain vegetable sale and Truffle Pig fees and their share of swap taxes.",
  },
  breakdownMethodology: {
    Fees: {
      "Vegetable Sale Fees": "Fees deducted from vegetable sales at the CornHub.",
      "Truffle Pig Fees": "Fees paid to buy Truffle Pigs.",
      "Structure Build Fees": "Payments for building structures on Deeds, excluding known project wallets.",
      "Base Buy Tax": "The standard ETH charge on purchases of $YIELD.",
      "Base Sell Tax": "The standard ETH charge on sales of $YIELD.",
      "Sell Surge": "An extra charge when selling pressure is high.",
      "Launch Tax": "An extra charge on purchases during the first six hours of trading on December 2, 2026.",
    },
    SupplySideRevenue: {
      "Structure Build Fees To Deed Owners": "All player construction fees go to Deed owners.",
      "Base Tax To Deed Owners": "The share of base swap taxes paid into Deed backing.",
      "Launch Tax To Deed Owners": "Deed owners receive 40% of the launch tax.",
    },
    Revenue: revenue,
    ProtocolRevenue: revenue,
  },
};

export default adapter;
