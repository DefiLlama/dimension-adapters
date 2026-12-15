import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getDefaultDexTokensBlacklisted } from "../../helpers/lists";
import { formatAddress } from "../../utils/utils";
import { isCoreAsset } from "../../helpers/prices";

// Doggy Diamondz Dex (https://dex.diamondz.one): an intent router. Each swap is quoted off-chain, checked against
// Chainlink feeds, signed, and executed on-chain by the IntentRouter through a venue adapter (0x and others).
// Every swap emits SwapExecuted; the protocol fee is taken from tokenOut.
const SWAP_FEES = "Swap Fees";

const SwapExecuted =
  "event SwapExecuted(address indexed user, bytes32 indexed venue, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee)";

// Action venues also emit SwapExecuted but are not trades: cross-chain sends (CCIP, LayerZero) and vault deposits.
// Venue ids are keccak256 of the venue name.
const NOT_SWAPS = new Set([
  "0x81d3fbd757538ca9ab264e9323abd6225bf760384e59d704d0586daa6ba5be3f", // CCIP_SEND
  "0xfed5487edc0b353775a7e90ed85d44a992b3e4e8c3af08ee6ccc4690af24e73b", // LZ_SEND
  "0xaa75e8ae29134d1365a68fc440470543efbe64dcdc15a9fa7c75bdb78ba49ddd", // V15_DEPOSIT
]);

const config: Record<string, { routers: string[]; start: string }> = {
  [CHAIN.ARBITRUM]: {
    routers: [
      "0x893434c1D839eC3B8660774Aa913C35C4b38Eb44", // IntentRouter (current)
      "0xE80a2d3611EFdA4AA594A427eF687f89F36FD1Ee", // IntentRouter (previous)
    ],
    start: "2026-04-24",
  },
  [CHAIN.BASE]: { routers: ["0x1BEf947466AFfE828363c669Aaf26964CBeeCA97"], start: "2026-04-21" },
  [CHAIN.POLYGON]: { routers: ["0x7949D0dcf52c472956d22E74275061f9B93cA0b7"], start: "2026-05-01" },
  [CHAIN.OPTIMISM]: { routers: ["0xb63D4deb58D9f24ad8143be663b6D0e1974028d8"], start: "2026-05-01" },
  [CHAIN.AVAX]: { routers: ["0x47D3fb05E195E2C51458F19edBaC8f93F845607A"], start: "2026-05-01" },
  [CHAIN.HYPERLIQUID]: { routers: ["0x6E2E00F12D12379191dBD8B463A1A69531c873F0"], start: "2026-05-01" },
  [CHAIN.ROBINHOOD]: { routers: ["0x7aab9e2261bc022b89376f5f6ad0417f076e6e7a"], start: "2026-07-05" },
};

const fetch = async ({ createBalances, getLogs, chain }: FetchOptions) => {
  const dailyVolume = createBalances();
  const dailyFees = createBalances();
  const blacklist = getDefaultDexTokensBlacklisted(chain);
  const logs = await getLogs({ targets: config[chain].routers, eventAbi: SwapExecuted });
  for (const log of logs) {
    if (NOT_SWAPS.has(String(log.venue).toLowerCase())) continue;
    if (blacklist.includes(formatAddress(log.tokenIn)) || blacklist.includes(formatAddress(log.tokenOut))) continue;
    // Count each trade once: on tokenIn if it is a core asset, otherwise on tokenOut. If that side has no USD price
    // (some launch tokens have no price feed yet), count the other side instead.
    const sides = [[log.tokenIn, log.amountIn], [log.tokenOut, log.amountOut]];
    if (!isCoreAsset(chain, log.tokenIn)) sides.reverse();
    const preferred = createBalances();
    preferred.add(sides[0][0], sides[0][1]);
    const [token, amount] = (await preferred.getUSDValue()) > 0 ? sides[0] : sides[1];
    dailyVolume.add(token, amount);
    dailyFees.add(log.tokenOut, log.fee, SWAP_FEES);
  }
  return { dailyVolume, dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: Object.fromEntries(Object.entries(config).map(([chain, c]) => [chain, { fetch, start: c.start }])),
  methodology: {
    Volume: "Every SwapExecuted event emitted by the Doggy Diamondz IntentRouter on each chain, valued on the side of the trade that has a price. Bridge sends (CCIP, LayerZero) and vault deposits are excluded.",
    Fees: "The protocol fee each swap pays, taken from tokenOut and reported in SwapExecuted.fee.",
    Revenue: "All swap fees go to the protocol treasury.",
    ProtocolRevenue: "All swap fees go to the protocol treasury.",
  },
  breakdownMethodology: {
    Fees: { [SWAP_FEES]: "Protocol fee on each swap, taken from tokenOut by the IntentRouter (SwapExecuted.fee). Robinhood Chain currently charges no fee." },
    Revenue: { [SWAP_FEES]: "The full swap fee, sent to the protocol treasury Safe on each chain." },
    ProtocolRevenue: { [SWAP_FEES]: "The full swap fee, sent to the protocol treasury Safe on each chain." },
  },
};

export default adapter;
