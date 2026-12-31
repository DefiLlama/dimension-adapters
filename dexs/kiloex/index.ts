import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// PerpTrade addresses: KiloEx python SDK README (perpTradeAddr)
export const chainConfig: Record<string, { perpTrade?: string; start: string; deadFrom?: string }> = {
  [CHAIN.BSC]: { perpTrade: "0x7C09a8df940cF1D14d4C24f90aCa39EE619f0864", start: "2023-06-12" },
  [CHAIN.OP_BNB]: { perpTrade: "0x1a7b3F8890Da3cC6968c182fA528CE9C9C62f981", start: "2023-10-07" },
  [CHAIN.BASE]: { perpTrade: "0xA2E2F3726DF754C1848C8fd1CbeA6aAFF84FC5B2", start: "2024-10-09" },
  [CHAIN.MANTA]: { start: "2023-11-01", deadFrom: "2026-05-12" },
  [CHAIN.TAIKO]: { start: "2024-05-30", deadFrom: "2026-02-10" },
  [CHAIN.BSQUARED]: { start: "2024-07-30", deadFrom: "2026-02-24" },
};

// no pre-V3 events on bsc or opBNB after 2024-09-25
const V3_EVENTS_ONLY_FROM = 1727740800; // 2024-10-01

const v3PositionEvents = [
  "event IncreasePositionV3(uint256 indexed positionId, address indexed user, uint256 indexed productId, bool isLong, uint256 price, uint256 oraclePrice, uint256 margin, uint256 leverage, uint256 fee, int256 funding, uint256 orderType, uint256 borrowing, uint256 reqMargin, uint256 reqLeverage, bytes extraInfo, uint256 sid)",
  "event DecreasePositionV3(uint256 indexed positionId, address indexed user, uint256 indexed productId, uint256 price, uint256 entryPrice, uint256 margin, uint256 leverage, uint256 fee, int256 pnl, int256 fundingPayment, bool wasLiquidated, uint256 orderType, uint256 borrowingFee, uint256 remainMargin, bytes extraInfo, uint256 sid)",
];

const legacyPositionEvents = [
  "event IncreasePosition(uint256 indexed positionId, address indexed user, uint256 indexed productId, bool isLong, uint256 price, uint256 oraclePrice, uint256 margin, uint256 leverage, uint256 fee, int256 funding, uint256 orderType, uint256 borrowing)",
  "event DecreasePosition(uint256 indexed positionId, address indexed user, uint256 indexed productId, uint256 price, uint256 entryPrice, uint256 margin, uint256 leverage, uint256 fee, int256 pnl, int256 fundingPayment, bool wasLiquidated, uint256 orderType, uint256 borrowingFee)",
];

export async function getPositionEvents(options: FetchOptions): Promise<any[]> {
  const perpTrade = chainConfig[options.chain].perpTrade;
  if (!perpTrade) throw new Error(`No KiloEx PerpTrade contract on ${options.chain}`);

  const eventAbis = options.startTimestamp < V3_EVENTS_ONLY_FROM ? [...v3PositionEvents, ...legacyPositionEvents] : v3PositionEvents;
  const logs = await Promise.all(eventAbis.map((eventAbi) => options.getLogs({ target: perpTrade, eventAbi })));
  return logs.flat();
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const events = await getPositionEvents(options);

  // margin and leverage both have 8 decimals
  for (const event of events) {
    if (event.wasLiquidated) continue;
    dailyVolume.addUSDValue(Number(event.margin) * Number(event.leverage) / 1e16);
  }

  return { dailyVolume };
};

const methodology = {
  Volume: "Notional size (margin x leverage) of KiloEx perpetual positions opened and closed by traders. Liquidations are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  methodology,
  adapter: chainConfig,
};

export default adapter;
