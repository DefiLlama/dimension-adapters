import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getTransactionsWithRetry, getTxReceiptsWithRetry } from "../helpers/getTxReceipts";
import { addOneToken } from "../helpers/prices";

// Swaps go straight from the user's wallet to a third-party router; a swap is attributed by the DashsWallet integrator fee paid in the same tx.

// Integrator fee recipient (mixed-use EOA, hence the router and sender checks), e.g. https://polygonscan.com/tx/0x0286f69be4d5251c020e6707483af612d9147e87e616bc5a327c696ae4e00f5f
const FEE_WALLET = "0xdf15613ffadc73713418e13dc2f07babaa4b2201";
// DashsWallet treasury, fee recipient of the lending adapters
const TREASURY = "0x9827f031dd8cb06153e11745610ae93070bef38a";
// DashsWallet team wallet, which also trades through the app
const TEAM_WALLET = "0x1526e75fdb53cfc0bfe392423ed3aed87b347487";
// Wallet the team also uses for product testing
const TEST_WALLET = "0x9f58c9711af2bb0cbc0b4cdd94801207b405610e";
const OWN_WALLETS = new Set([FEE_WALLET, TREASURY, TEAM_WALLET, TEST_WALLET]);

// Same address on every chain below
const VELORA = "0x6a000f20005980200259b80c5102003040001068"; // Augustus v6.2
const OPENOCEAN = "0x6352a56caadc4f1e25cd6c75970fa768a3304e64"; // OpenOceanExchangeProxy, e.g. 0x4cf01a6f6cfddf85fabb0e5abada786fd3c99babd71d1d3bf617fcb6838e19d5 (Polygon)
const KYBERSWAP = "0x6131b5fae19ea4f9d964eac0408e4408b66337b5"; // MetaAggregationRouterV2, e.g. 0x00e765e678227fab3403ac1e27b12e2e323de5f35450049ef31343adc5807c10 (Polygon)

// okx: DEX routers (https://web3.okx.com/onchainos/dev-docs/trade/dex-smart-contract); OKX rotates them, append new ones
// nordstern: Guard contract (https://docs.nordstern.finance/contracts)
const chainConfig: Record<string, { start: string; okx: string[]; nordstern: string }> = {
  [CHAIN.ETHEREUM]: {
    start: "2026-06-29",
    okx: ["0x8feab81d36e7576107d5de0758c1b839be31b4f6"],
    nordstern: "0xa929c559e5e6537359680f39cb4e3708e1a14dd1",
  },
  [CHAIN.OPTIMISM]: {
    start: "2026-06-28",
    okx: ["0x1f5b43127414e36c31ecb5ff5567262997cd24d0"],
    nordstern: "0xa575f37e869e6887564f87c07e2885e08d542c4a",
  },
  [CHAIN.BSC]: {
    start: "2026-06-23",
    okx: ["0x5994814f2c4040b863a0125a45de152a8c2a4dec"],
    nordstern: "0x1a3304cbef66de00fbe1548cc4c6585ad22fbcff",
  },
  [CHAIN.POLYGON]: {
    start: "2026-06-28",
    okx: ["0x3c4829196bfadff4394726b45159aeaac6fcd41c"],
    nordstern: "0x99ba7d569ea69671b399a7cc488b687515f7ec23",
  },
  [CHAIN.BASE]: {
    start: "2026-06-24",
    okx: ["0x67d03631fe51b741c0c00c4e16eb662ac84381df"],
    nordstern: "0xc87de04e2ec1f4282dff2933a2d58199f688fc3d",
  },
  [CHAIN.ARBITRUM]: {
    start: "2026-06-23",
    okx: ["0x09f94b5fc68e227c323a6fbae3bd98c97fd8c849"],
    nordstern: "0x57f96440f1b1cad53b40a8924bd540b1279a491c",
  },
  [CHAIN.AVAX]: {
    start: "2026-06-28",
    okx: ["0xab96dcfa7a7d669d9bf5918fab8641479973dd0a"],
    nordstern: "0xa575f37e869e6887564f87c07e2885e08d542c4a",
  },
};

const TRANSFER_EVENT = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const padAddress = (address: string) => "0x" + address.slice(2).padStart(64, "0");
const topicToAddress = (topic: string) => "0x" + topic.slice(26).toLowerCase();

// Sum of the first token the user sends (side 1) or receives (side 2); routers can split it over several transfers
const userLeg = (logs: any[], side: 1 | 2, user: string) => {
  const transfers = logs.filter((log) => log.topics[0] === TRANSFER_TOPIC && log.topics.length === 3 && topicToAddress(log.topics[side]) === user && BigInt(log.data) > 0n);
  if (!transfers.length) return;
  const token = transfers[0].address.toLowerCase();
  const amount = transfers.filter((log) => log.address.toLowerCase() === token).reduce((sum, log) => sum + BigInt(log.data), 0n);
  return { token, amount };
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const { okx, nordstern } = chainConfig[options.chain];
  const routers = new Set([VELORA, OPENOCEAN, KYBERSWAP, nordstern, ...okx]);

  // The fee token can be any token, so the query is narrowed by the indexed recipient instead of a target list
  const feeTransfers = await options.getLogs({
    noTarget: true,
    eventAbi: TRANSFER_EVENT,
    topics: [TRANSFER_TOPIC, null as any, padAddress(FEE_WALLET)],
    entireLog: true,
    allowParseFailure: true, // ERC-721 spam shares topic0 and does not decode
  });
  const hashes = [...new Set(feeTransfers.filter((log: any) => log.args).map((log: any) => String(log.transactionHash).toLowerCase()))];
  if (!hashes.length) return { dailyVolume };

  const txs = await getTransactionsWithRetry(options.chain, hashes);
  const swaps: { hash: string; user: string; value: bigint }[] = [];
  hashes.forEach((hash, i) => {
    const tx: any = txs[i];
    if (!tx) throw new Error(`dashswallet: transaction ${hash} not found on ${options.chain}`);
    const user = tx.from.toLowerCase();
    if (routers.has(tx.to?.toLowerCase()) && !OWN_WALLETS.has(user)) swaps.push({ hash, user, value: BigInt(tx.value ?? 0) });
  });
  if (!swaps.length) return { dailyVolume };

  const receipts = await getTxReceiptsWithRetry(options.chain, swaps.map(({ hash }) => hash));
  swaps.forEach(({ hash, user, value }, i) => {
    if (value > 0n) return dailyVolume.add(ADDRESSES.null, value);
    const receipt: any = receipts[i];
    if (!receipt) throw new Error(`dashswallet: receipt ${hash} not found on ${options.chain}`);
    const sold = userLeg(receipt.logs, 1, user);
    if (!sold) return;
    // No ERC-20 received means the user bought the native coin, which leaves no log
    const bought = userLeg(receipt.logs, 2, user);
    if (!bought) return dailyVolume.add(sold.token, sold.amount);
    addOneToken({ balances: dailyVolume, token0: sold.token, amount0: sold.amount, token1: bought.token, amount1: bought.amount });
  });

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  doublecounted: true, // every swap is executed by Velora, OpenOcean, KyberSwap, OKX or Nordstern, already listed
  methodology: {
    Volume: "Value of each swap made on the DashsWallet swap page through Velora, OpenOcean, KyberSwap, OKX or Nordstern, identified by the DashsWallet fee paid in the same transaction, counted on the core-asset side of the swap. Excludes swaps that buy the chain's native coin, except on OpenOcean (their fee is paid in the native coin and leaves no token transfer to track), swaps through 1inch, CoW Swap and Bitget (no DashsWallet fee is paid in the swap transaction), limit orders, bridges, Solana, swaps made by the DashsWallet treasury, fee, team and testing wallets, and the lending position swaps, which are listed separately.",
  },
};

export default adapter;
