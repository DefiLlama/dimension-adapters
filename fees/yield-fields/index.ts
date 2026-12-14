import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Yield Fields mainnet proxies, https://yieldfields.fun/docs
const CORN_HUB = "0x8C1e23Bc90F88DdC8CBA7256798aCbD745072524";
const STAKING = "0x0AcFcD1483686fcd94DABeA03714321d0E05fc8D";

// Project wallets observed building structures, checked against Yield Fields deployment records.
const projectBuilders = new Set([
  "0x1e66eec5e127259e3da6260e9f4a900ddc0b9d2f", // Deployer
  "0x11ec1bd59efc667c5d9bbb5b5cd365dec8dee2cb", // Former treasury signer
  "0xb44e16db19937b0b0a1c1a238063515b18b97a84", // Game operator
]);

function paymentKey(log: any, payer: string, offset = 0) {
  const index = Number(log.logIndex ?? log.index);
  if (!log.transactionHash || !Number.isInteger(index)) throw new Error("Missing staking log position");
  return `${log.transactionHash}:${index + offset}:${payer.toLowerCase()}`;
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

  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
};

const revenue = {
  "Vegetable Sale Fees To Protocol": "The protocol keeps all vegetable sale fees.",
  "Truffle Pig Fees To Protocol": "The protocol keeps all Truffle Pig fees.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-03", // First eligible player build, block 105083533.
  fetch,
  methodology: {
    Fees: "Players pay fees on vegetable sales, Truffle Pig purchases and structure builds, excluding NFT royalties already counted by OpenSea and the $YIELD swap-hook tax pending reviewer guidance.",
    SupplySideRevenue: "All player structure fees increase the ETH backing of Deeds.",
    Revenue: "Yield Fields keeps the fees on vegetable sales and Truffle Pig purchases.",
    ProtocolRevenue: "Vegetable sale and Truffle Pig fees go to the team or the Co-op, the protocol's fund.",
  },
  breakdownMethodology: {
    Fees: {
      "Vegetable Sale Fees": "Fees deducted from vegetable sales at the CornHub.",
      "Truffle Pig Fees": "Fees paid to buy Truffle Pigs.",
      "Structure Build Fees": "Payments for building structures on Deeds, excluding known project wallets.",
    },
    SupplySideRevenue: {
      "Structure Build Fees To Deed Owners": "All player construction fees go to Deed owners.",
    },
    Revenue: revenue,
    ProtocolRevenue: revenue,
  },
};

export default adapter;
