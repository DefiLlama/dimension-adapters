import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// KiloEx PerpTrade proxy per chain. The contract was upgraded to the V3 events in August 2024;
// the pre-upgrade events are read too so earlier windows keep working.
const chainConfig: Record<string, { perpTrade?: string; start: string; deadFrom?: string }> = {
  [CHAIN.BSC]: { perpTrade: "0x7C09a8df940cF1D14d4C24f90aCa39EE619f0864", start: "2023-06-12" },
  [CHAIN.OP_BNB]: { perpTrade: "0x1a7b3F8890Da3cC6968c182fA528CE9C9C62f981", start: "2023-10-07" },
  [CHAIN.BASE]: { perpTrade: "0xA2E2F3726DF754C1848C8fd1CbeA6aAFF84FC5B2", start: "2024-10-09" },
  [CHAIN.MANTA]: { start: "2023-11-01", deadFrom: "2026-05-12" },
  [CHAIN.TAIKO]: { start: "2024-05-30", deadFrom: "2026-02-10" },
  [CHAIN.BSQUARED]: { start: "2024-07-30", deadFrom: "2026-02-24" },
};

// margin and leverage have 8 decimals, so margin * leverage has 16.
// The PerpTrade contracts emit only the V3 events from late August 2024 onwards.
const V3_EVENT_START = 1727740800; // 2024-10-01 UTC

const v3TradeEvents = [
  "event IncreasePositionV3(uint256 indexed positionId, address indexed user, uint256 indexed productId, bool isLong, uint256 price, uint256 oraclePrice, uint256 margin, uint256 leverage, uint256 fee, int256 funding, uint256 orderType, uint256 borrowing, uint256 reqMargin, uint256 reqLeverage, bytes extraInfo, uint256 sid)",
  "event DecreasePositionV3(uint256 indexed positionId, address indexed user, uint256 indexed productId, uint256 price, uint256 entryPrice, uint256 margin, uint256 leverage, uint256 fee, int256 pnl, int256 fundingPayment, bool wasLiquidated, uint256 orderType, uint256 borrowingFee, uint256 remainMargin, bytes extraInfo, uint256 sid)",
];

const legacyTradeEvents = [
  "event IncreasePosition(uint256 indexed positionId, address indexed user, uint256 indexed productId, bool isLong, uint256 price, uint256 oraclePrice, uint256 margin, uint256 leverage, uint256 fee, int256 funding, uint256 orderType, uint256 borrowing)",
  "event DecreasePosition(uint256 indexed positionId, address indexed user, uint256 indexed productId, uint256 price, uint256 entryPrice, uint256 margin, uint256 leverage, uint256 fee, int256 pnl, int256 fundingPayment, bool wasLiquidated, uint256 orderType, uint256 borrowingFee)",
];

const toUsd = (raw: bigint, decimals: number) => {
  const scale = 10n ** BigInt(decimals);
  return Number(raw / scale) + Number(raw % scale) / Number(scale);
};

const fetch = async (options: FetchOptions) => {
  const perpTrade = chainConfig[options.chain]?.perpTrade;
  if (!perpTrade) throw new Error(`KiloEx PerpTrade contract is not configured for ${options.chain}`);

  const eventAbis = options.startTimestamp < V3_EVENT_START ? [...v3TradeEvents, ...legacyTradeEvents] : v3TradeEvents;
  const logs = (await Promise.all(eventAbis.map((eventAbi) => options.getLogs({ target: perpTrade, eventAbi })))).flat();

  let totalNotional = 0n;
  for (const log of logs) totalNotional += BigInt(log.margin) * BigInt(log.leverage);

  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(toUsd(totalNotional, 16));

  return { dailyVolume };
};

const methodology = {
  Volume: "Position size (margin x leverage) of KiloEx perpetual positions opened and closed, read from the KiloEx PerpTrade Increase and Decrease events",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  methodology,
  adapter: chainConfig,
};

export default adapter;
