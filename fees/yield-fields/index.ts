import { encodeBytes32String } from "ethers";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { getPositionedLogArgs, PositionedLogArgs } from "../../helpers/logs";
import { METRIC } from "../../helpers/metrics";

// Yield Fields mainnet proxies and royalty receiver, https://yieldfields.fun/docs
const CORN_HUB = "0x8C1e23Bc90F88DdC8CBA7256798aCbD745072524";
const STAKING = "0x0AcFcD1483686fcd94DABeA03714321d0E05fc8D";
const SPLITTER = "0x9385C389AeddF32eAe210db8879858A6fd661A3D";
const SPLITTER_BLOCK = 124436539; // Initial SplitSet, https://robin.etherscan.io/tx/0x93272bfe385fed87288ca48014a3dbecfc0c42cd43bbfcadcd8ca3538af77f64
const DEED = encodeBytes32String("DEED_BACKING"); // YieldRegistry key
const COLLECTIONS = new Set([
  "0x231142e88f523b0a4f46d2d79faab2ce1828e43a", // Founding Deeds
  "0xd9d6d0557f3479e801a967eb693ebe1ada6e5317", // YFItems
]);
// Seaport 1.6, https://robin.etherscan.io/tx/0x9310d2b6285f61462071fe5f253de26292e715915f97eaccaace7482a184329b
const SEAPORT = "0x0000000000000068F116a894984e2DB1123eB395";
const WETH = ADDRESSES.robinhood.WETH;
const order = (a: PositionedLogArgs, b: PositionedLogArgs) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  const sales = await options.getLogs({
    target: CORN_HUB,
    eventAbi: "event VegetablesSold(address indexed player, bytes32 indexed saleId, uint8 sellType, uint256 value, uint256 paid, uint256 fee)",
  });
  const pigs = await options.getLogs({
    target: CORN_HUB, eventAbi: "event TrufflePigBought(address indexed user, uint256 feePaid)",
  });
  const dues = sales.reduce((sum, sale) => sum + BigInt(sale.fee), 0n);
  const pigFees = pigs.reduce((sum, pig) => sum + BigInt(pig.feePaid), 0n);
  dailyFees.addGasToken(dues, "Vegetable Sale Fees");
  dailyFees.addGasToken(pigFees, "Truffle Pig Fees");
  dailyRevenue.addGasToken(dues, "Vegetable Sale Fees To Protocol");
  dailyRevenue.addGasToken(pigFees, "Truffle Pig Fees To Protocol");

  // _build emits one receipt immediately after the last build in each batch.
  const builds = await getPositionedLogArgs(options, {
    target: STAKING, eventAbi: "event DeedStructureBuilt(address indexed player, uint256 indexed deedId, uint8 structureId)",
  });
  const receipts = await getPositionedLogArgs(options, {
    target: STAKING, eventAbi: "event BackingReceived(address indexed from, uint256 amount)",
  });
  const payments = new Set(builds.map(b => `${b.blockNumber}:${b.logIndex + 1}:${b.player}`));
  for (const r of receipts) {
    if (!payments.has(`${r.blockNumber}:${r.logIndex}:${r.from}`)) continue;
    dailyFees.addGasToken(r.amount, "Structure Build Fees");
    dailySupplySideRevenue.addGasToken(r.amount, "Structure Build Fees To Deed Owners");
  }

  // The splitter emits no receipt event. Paid includes earlier deposits and follows WETH unwrapping.
  // Recognize only the sale's royalty at the split in effect when the order filled.
  if (await options.getToBlock() >= SPLITTER_BLOCK) {
    const orders = await getPositionedLogArgs(options, {
      target: SEAPORT,
      eventAbi: "event OrderFulfilled(bytes32 orderHash, address indexed offerer, address indexed zone, address recipient, (uint8 itemType, address token, uint256 identifier, uint256 amount)[] offer, (uint8 itemType, address token, uint256 identifier, uint256 amount, address recipient)[] consideration)",
    });
    const splits = await getPositionedLogArgs(options, {
      target: SPLITTER, fromBlock: SPLITTER_BLOCK, cacheInCloud: true,
      eventAbi: "event SplitSet(bytes32[] recipients, uint16[] bps)",
    });
    splits.sort((a, b) => order(b, a));
    for (const sale of orders) {
      const items = [...sale.offer, ...sale.consideration];
      if (!items.some(i => COLLECTIONS.has(i.token.toLowerCase()))) continue;
      for (const item of sale.consideration) {
        if (item.recipient.toLowerCase() !== SPLITTER.toLowerCase()) continue;
        if (Number(item.itemType) !== 0 && item.token.toLowerCase() !== WETH.toLowerCase()) continue;
        const split = splits.find(s => order(s, sale) < 0);
        if (!split) throw new Error("Missing Yield Fields royalty split");
        const index = split.recipients.indexOf(DEED);
        const amount = BigInt(item.amount);
        const backing = index < 0 ? 0n : amount * BigInt(split.bps[index]) / 10000n;
        dailyFees.add(item.token, amount, METRIC.CREATOR_FEES);
        dailySupplySideRevenue.add(item.token, backing, "Royalties To Deed Owners");
        dailyRevenue.add(item.token, amount - backing, "Royalties To Protocol");
      }
    }
  }
  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
};

const revenue = {
  "Vegetable Sale Fees To Protocol": "The protocol keeps all vegetable sale fees.",
  "Truffle Pig Fees To Protocol": "The protocol keeps all Truffle Pig fees.",
  "Royalties To Protocol": "The team and the Co-op, the protocol's fund, receive the remaining royalties.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // OpenSea also reports these royalties as third-party fees on Robinhood.
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-03", // First paid structure build, block 105081281.
  fetch,
  methodology: {
    Fees: "Players pay fees on vegetable sales, Truffle Pig purchases and structure builds, plus NFT resale royalties, excluding the $YIELD swap-hook tax pending reviewer guidance.",
    SupplySideRevenue: "Deed owners receive all structure fees and their share of NFT royalties.",
    Revenue: "The team and the Co-op, the protocol's fund, keep vegetable sale fees, Truffle Pig fees and their share of NFT royalties.",
    ProtocolRevenue: "Yield Fields retains vegetable sale and Truffle Pig fees plus NFT royalties after the Deed owners' share.",
  },
  breakdownMethodology: {
    Fees: {
      "Vegetable Sale Fees": "Fees deducted from vegetable sales at the CornHub.",
      "Truffle Pig Fees": "Fees paid to buy Truffle Pigs.",
      "Structure Build Fees": "Fees paid to build structures on Deeds.",
      [METRIC.CREATOR_FEES]: "ETH and WETH royalties on Seaport resales of Founding Deeds and game items.",
    },
    SupplySideRevenue: {
      "Structure Build Fees To Deed Owners": "All construction fees increase Deed backing.",
      "Royalties To Deed Owners": "The share of royalties allocated to Deed owners at each sale.",
    },
    Revenue: revenue,
    ProtocolRevenue: revenue,
  },
};

export default adapter;
