import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Blot (https://blot.wtf/swap, https://blot.wtf/fresh): swaps routed through the exchanges on Ink (Uniswap, Aero, BlotSwap and
// others). Blot takes 0.25% on top of the pools' own fees: https://blot.wtf/docs/fees
const ROUTERS = [
  "0x814Acb6FF862D76B6f598093c88bef0351bcaF7c", // swap router, https://blot.wtf/docs/contracts
  "0x33D886852294b44A759feC96887bFD77E868687C", // the one before it, retired
];
const ROUTED = "event Routed(address indexed trader, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 fee, uint256 amountOut)";

// Terminal: trades of other launchpads' coins. They go through these contracts, which pay Blot's fee in ETH to its Safe.
// Uniswap trade: https://explorer.inkonchain.com/tx/0xa8a977b42fb374ad4527281395b2e066b801433a7090fac6e8f5cb94362fe5db
// v4 PoolManager trade: https://explorer.inkonchain.com/tx/0x6069d46b8450336ac73bec8d120b60f7eaab627cb8389b0f986d65a61ffaf670
const BLOT_SAFE = "0x1c4c243e15F712219c60E529b613eFfe5305d18F";
const SAFE_RECEIVED = "event SafeReceived(address indexed sender, uint256 value)";
const TERMINAL_PAYERS = [
  "0x112908daC86e20e7241B0927479Ea3Bf935d1fa0", // Uniswap Universal Router
  "0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32", // Uniswap v4 PoolManager
  "0x88B60D8d91457C297D50f3739481Db10c9097e5C", // Calamari router
  "0x6E4723a612831aFB9F5B2a5ae22723C37AaB9560", // Calamari PoolManager
].map((address) => address.toLowerCase());
// one-tap trades are sent by a person's own TapAccount, which pays the fee itself
const TAP_BANK = "0xA160B8a144f54202d4b1d4604BBEAf86BDCd49ee";
const TAP_BANK_BLOCK = 64756983; // deployed in https://explorer.inkonchain.com/tx/0x88ef7c7d618d3b39ff8ab042d6baba846dcb77daff26bc9b0e90700cda0a12e0
const TAP_OPENED = "event Opened(address indexed owner, address account)";

const LABELS = {
  SWAP: "Swap Router Fees",
  TERMINAL: "Terminal Fees",
};

const WETH = ADDRESSES.ink.WETH;
const token = (address: string) => (address.toLowerCase() === ADDRESSES.null ? WETH : address);

const fetch = async (options: FetchOptions) => {
  const { chain, createBalances, getLogs } = options;
  const dailyVolume = createBalances();
  const dailyFees = createBalances();

  const swaps = await getLogs({ targets: ROUTERS, eventAbi: ROUTED });
  for (const { tokenIn, tokenOut, amountIn, fee, amountOut } of swaps) {
    // one side per swap, the core asset where there is one; the fee is taken in tokenIn, valued at the swap's own price
    const sides = { chain, token0: token(tokenIn), token1: token(tokenOut) };
    addOneToken({ ...sides, balances: dailyVolume, amount0: amountIn, amount1: amountOut });
    addOneToken({ ...sides, balances: dailyFees, amount0: fee, amount1: amountIn > fee ? (amountOut * fee) / (amountIn - fee) : 0n, label: LABELS.SWAP });
  }

  const received = await getLogs({ target: BLOT_SAFE, eventAbi: SAFE_RECEIVED });
  if (received.length) {
    const opened = await getLogs({ target: TAP_BANK, eventAbi: TAP_OPENED, fromBlock: TAP_BANK_BLOCK, cacheInCloud: true });
    const payers = new Set([...TERMINAL_PAYERS, ...opened.map((log: any) => log.account.toLowerCase())]);
    for (const { sender, value } of received)
      if (payers.has(sender.toLowerCase())) dailyFees.addGasToken(value, LABELS.TERMINAL);
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
};

const breakdown = {
  [LABELS.SWAP]: "The 0.25% Blot takes on every swap through its swap router.",
  [LABELS.TERMINAL]: "The 0.25% Blot takes, in ETH, on trades of other launchpads' coins in its Terminal.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-23", // first swap through the retired router
  doublecounted: true, // every trade is filled by exchanges that are listed themselves
  methodology: {
    Volume: "Value of swaps routed through Blot's swap router, one side per swap. Terminal trades are not included.",
    Fees: "The 0.25% Blot takes on swaps and on Terminal trades, on top of the pools' own fees.",
    UserFees: "The 0.25% Blot takes on swaps and on Terminal trades, on top of the pools' own fees.",
    Revenue: "All of Blot's swap and Terminal fees, paid to Blot.",
    ProtocolRevenue: "All of Blot's swap and Terminal fees, paid to Blot.",
  },
  breakdownMethodology: { Fees: breakdown, UserFees: breakdown, Revenue: breakdown, ProtocolRevenue: breakdown },
};

export default adapter;
