import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Every book that has opened options, oldest first (source: https://github.com/Yutoritrade/yutori-engine).
// A book runs each option in its own account and hedges it with Hyperliquid perps.
const BOOKS = [
  "0x3fb1947daa9d94fab19df5217318bb439f04e804", // v2
  "0x2904f4a77bbb730232c86e3cd297fb9129581c4d", // v3
  "0xd496f1b14364eb1e18647ea32d553a9a7d546f7a", // v4
  "0xe0da4c2ef54f29c443c70358707c8eb1ebe527ae", // v5, current
];
// Spreads, straddles and strangles. Opened carries the first strike, ShapeOpened (same tx) the shape and the second one.
const SHAPE_BOOK = "0x0de4fe168eb730da6c8eeea1c8f0a748471cc179";
const TWO_OPTIONS = [3, 4]; // ShapeMath.sol: 3 straddle, 4 strangle (a put and a call); 1 and 2 are spreads

const OPENED = "event Opened(uint256 indexed id, address indexed owner, address account, uint32 marketId, bool isCall, uint256 strike, uint256 units, uint256 vol, uint64 expiry, uint256 budget, uint256 need)";
const SHAPE_OPENED = "event ShapeOpened(uint256 indexed id, uint8 shape, uint256 strike2)";

const WAD = 10n ** 18n;
// units and strike are both 1e18, so the product is scaled to USD with 6 decimals before it becomes a number
const notional = (units: bigint, strike: bigint) => Number((BigInt(units) * BigInt(strike)) / WAD / 10n ** 12n) / 1e6;

const fetch = async (options: FetchOptions) => {
  const dailyNotionalVolume = options.createBalances();
  const dailyPremiumVolume = options.createBalances();

  const opened = await options.getLogs({ targets: BOOKS, eventAbi: OPENED });
  const shapesOpened = await options.getLogs({ target: SHAPE_BOOK, eventAbi: OPENED });
  const shapes = await options.getLogs({ target: SHAPE_BOOK, eventAbi: SHAPE_OPENED });
  const shapeOf = new Map(shapes.map((log: any) => [log.id.toString(), log]));

  for (const log of [...opened, ...shapesOpened]) {
    dailyNotionalVolume.addUSDValue(notional(log.units, log.strike));
    dailyPremiumVolume.addUSDValue(Number(log.budget) / 1e6); // USDC, 6 decimals
  }
  for (const log of shapesOpened) {
    const shape = shapeOf.get(log.id.toString());
    if (!shape) throw new Error(`yutori: no ShapeOpened for option ${log.id}`);
    if (TWO_OPTIONS.includes(Number(shape.shape))) dailyNotionalVolume.addUSDValue(notional(log.units, shape.strike2));
  }

  return { dailyNotionalVolume, dailyPremiumVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.HYPERLIQUID],
  start: "2026-12-01", // first option opened on chain
  methodology: {
    NotionalVolume: "Units times strike of every option opened, counted once, at the open. A straddle or a strangle is a put and a call, so both are counted, each at its own strike; a spread is counted at its first strike only. The perp trades that hedge the options are not included.",
    PremiumVolume: "The budget set for every option opened, in USDC. yutori options are replicated with perps, so there is no writer and no premium is paid upfront: the budget is what the contract prices the option against and the loss at which it closes the option.",
  },
};

export default adapter;
