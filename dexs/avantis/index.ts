import { CHAIN } from "../../helpers/chains";
import { SimpleAdapter, FetchOptions } from "../../adapters/types";
import fetchURL from "../../utils/fetchURL";
import { FetchResultVolume } from "../../adapters/types";

interface IVolumeData {
	success: boolean;
	history: {
		date: string;
		volume: number;
	}[];
}

interface IOpenInterestData {
	success: boolean;
	history: {
		date: string;
		openInterestSnapshot: {
			longTotal: number;
			shortTotal: number;
			totalRatio: number;
		};
	}[];
}

const API_URL = "https://api.avantisfi.com/v1";
// The API sums fill events emitted by TradingCallbacks 0x0C16ff40065Cc3Ab4bc55B60E447504AFB9C7970 (MarketExecuted,
// LimitExecuted, Open/CloseTwapSliceFilled, Open/CloseRfqSliceFilled, PositionIncreaseRegistered + PositionSizeIncreased)
// and reads open interest from Multicall 0xb7125506Ff25211c4C51DFD8DdED00BE6Fa8Cbf7 getLongShortRatios() at the day-end block

// first day with a stored day-end open interest snapshot
const OPEN_INTEREST_START = '2024-02-05';
// the day-end snapshot is stored after the day closes; until then the API returns a zero row for that day
const OPEN_INTEREST_PUBLISH_DELAY_DAYS = 3;

const TRADING_CALLBACKS = '0x0C16ff40065Cc3Ab4bc55B60E447504AFB9C7970';
const TRADE_TUPLE = '(address trader, uint256 pairIndex, uint256 index, uint256 initialPosToken, uint256 positionSizeUSDC, uint256 openPrice, bool buy, uint256 leverage, uint256 tp, uint256 sl, uint256 timestamp) t';
const MARKET_EXECUTED_V2 = `event MarketExecuted(uint256 orderId, ${TRADE_TUPLE}, bool open, uint256 price, uint256 positionSizeUSDC, int256 percentProfit, uint256 usdcSentToTrader, bool isPnl, uint256 coinExposure, bool isCoinExposureFixed)`;
const LIMIT_EXECUTED_V2 = `event LimitExecuted(uint256 orderId, uint256 limitIndex, ${TRADE_TUPLE}, uint8 orderType, uint256 price, uint256 positionSizeUSDC, int256 percentProfit, uint256 usdcSentToTrader, bool isPnl, uint256 coinExposure)`;
// First day the excluded senders traded after the V2 upgrade; earlier history stays on the API volume unchanged.
const WASH_FILTER_START = '2026-08-12';
// Senders whose fills are wash and incentive-farming volume; excluded from dailyVolume from WASH_FILTER_START.
const WASH_TRADERS = new Set([
	'0x0deea195d2fc0c2f0226fdbbb0755164be888bd5',
	'0x0915deb3ad5b7ca1c7e8b4d4074463a82eac3421',
]);

const getWashVolume = async (options: FetchOptions): Promise<number> => {
	const marketLogs = await options.getLogs({ target: TRADING_CALLBACKS, eventAbi: MARKET_EXECUTED_V2, onlyArgs: false });
	const limitLogs = await options.getLogs({ target: TRADING_CALLBACKS, eventAbi: LIMIT_EXECUTED_V2, onlyArgs: false });
	let washVolumeRaw = 0n; // 1e6 USD
	for (const log of [...marketLogs, ...limitLogs]) {
		const trader = String(log.args.t.trader).toLowerCase();
		if (!WASH_TRADERS.has(trader)) continue;
		// t.positionSizeUSDC is repurposed to the trade timestamp on-chain; the outer positionSizeUSDC is collateral.
		washVolumeRaw += BigInt(log.args.positionSizeUSDC) * BigInt(log.args.t.leverage) / 10n ** 10n;
	}
	return Number(washVolumeRaw / 1_000_000n) + Number(washVolumeRaw % 1_000_000n) / 1e6;
};

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
	const dateStr = options.dateString;
	const ageDays = (Date.now() / 1000 - options.startTimestamp) / 86400;
	// the API returns every day from `daysAgo` days back until today, so ask for enough days to cover the requested one
	// (the /cached/ endpoints only keep the last 365 days, which made older days impossible to refill)
	const daysAgo = Math.ceil(ageDays) + 1;

	const volumeData: IVolumeData = await fetchURL(`${API_URL}/history/analytics/daily-volumes/${daysAgo}`);
	if (!volumeData.success) throw new Error("avantis: failed to fetch volume");
	const apiDailyVolume = volumeData.history.find((d) => d.date === dateStr)?.volume;
	if (apiDailyVolume === undefined) throw new Error(`avantis: no volume row for ${dateStr}`);

	let dailyVolume = apiDailyVolume;
	if (dateStr >= WASH_FILTER_START) {
		dailyVolume -= await getWashVolume(options);
		if (dailyVolume < 0) throw new Error(`avantis: wash volume exceeds API volume for ${dateStr}`);
	}

	if (dateStr < OPEN_INTEREST_START) return { dailyVolume };

	const openInterestData: IOpenInterestData = await fetchURL(`${API_URL}/history/analytics/open-interest-snapshot/${daysAgo}`);
	if (!openInterestData.success) throw new Error("avantis: failed to fetch open interest");
	const openInterest = openInterestData.history.find((d) => d.date === dateStr)?.openInterestSnapshot;

	// the API fills a day without a stored snapshot with zeros; the book has had open positions every day since launch,
	// so a zero is a missing snapshot, never a real reading
	if (!openInterest?.totalRatio) {
		// a recent day's snapshot may not be stored yet: throw so the run is retried instead of storing 0
		if (ageDays < OPEN_INTEREST_PUBLISH_DELAY_DAYS) throw new Error(`avantis: no open interest snapshot yet for ${dateStr}`);
		// 18 older days never got a snapshot (e.g. 2024-05-31, 2025-11-15): publish the volume and leave open interest out
		return { dailyVolume };
	}

	return {
		dailyVolume,
		// totalRatio is the sum of long + short = Avantis' own totalOi. Pool venue: every position faces the
		// pool, so the sum counts each open position once (on-chain openTrades sum to these exactly).
		openInterestAtEnd: openInterest.totalRatio,
		longOpenInterestAtEnd: openInterest.longTotal,
		shortOpenInterestAtEnd: openInterest.shortTotal,
	};
};

const methodology = {
	Volume: "Notional size (collateral x leverage) of every trade: opens, closes, partial closes, take-profits, stop-losses, liquidations, TWAP slices and position increases. Excludes wash and incentive-farming volume from identified sender addresses since August 2026.",
	OpenInterest: "Notional size of all open long and short positions at the end of the day, read from the protocol's contracts on Base.",
};

const adapter: SimpleAdapter = {
	version: 2,
	// The Avantis API only serves daily aggregates and the wash filter is a daily check.
	pullHourly: false,
	fetch,
	chains: [CHAIN.BASE],
	start: '2024-01-27',
	methodology,
};

export default adapter;
