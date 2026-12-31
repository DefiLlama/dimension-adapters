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
const TRADE_TUPLE = '(address trader, uint256 pairIndex, uint256 index, uint256 initialPosToken, uint256 positionSizeUSDC, uint256 openPrice, bool buy, uint256 leverage, uint256 tp, uint256 sl, uint256 timestamp)';
const MARKET_EXECUTED = `event MarketExecuted(uint256 orderId, ${TRADE_TUPLE} t, bool open, uint256 price, uint256 positionSizeUSDC, int256 percentProfit, uint256 usdcSentToTrader, bool isPnl, uint256 coinExposure, bool isCoinExposureFixed)`;
const LIMIT_EXECUTED = `event LimitExecuted(uint256 orderId, uint256 limitIndex, ${TRADE_TUPLE} t, uint8 orderType, uint256 price, uint256 positionSizeUSDC, int256 percentProfit, uint256 usdcSentToTrader, bool isPnl, uint256 coinExposure)`;
const POSITION_INCREASE_REGISTERED = `event PositionIncreaseRegistered(uint256, int256, ${TRADE_TUPLE} added, ${TRADE_TUPLE} merged, uint256)`;
// V2 upgrade (block 49874539): the fill events above have this layout from then on
const CHURN_FILTER_START = '2026-08-12';

// Accounts that trade more notional in a day than the whole venue's open interest churn round trips at near-zero
// fees and net profit or loss; their whole day is wash volume.
const getChurnVolume = async (options: FetchOptions, openInterest: number): Promise<number> => {
	const [marketFills, limitFills, increases] = await Promise.all([
		options.getLogs({ target: TRADING_CALLBACKS, eventAbi: MARKET_EXECUTED }),
		options.getLogs({ target: TRADING_CALLBACKS, eventAbi: LIMIT_EXECUTED }),
		options.getLogs({ target: TRADING_CALLBACKS, eventAbi: POSITION_INCREASE_REGISTERED }),
	]);
	const volumeByTrader: Record<string, number> = {};
	const addVolume = (trader: string, collateral: bigint, leverage: bigint) => {
		const key = trader.toLowerCase();
		volumeByTrader[key] = (volumeByTrader[key] ?? 0) + Number(collateral) * Number(leverage) / 1e16;
	};
	// fills carry the collateral in the outer positionSizeUSDC (the tuple's positionSizeUSDC holds a timestamp)
	for (const fill of [...marketFills, ...limitFills]) addVolume(fill.t.trader, fill.positionSizeUSDC, fill.t.leverage);
	for (const { added } of increases) addVolume(added.trader, added.initialPosToken, added.leverage);
	return Object.values(volumeByTrader).filter((volume) => volume > openInterest).reduce((sum, volume) => sum + volume, 0);
};

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
	const dateStr = options.dateString;
	const ageDays = (Date.now() / 1000 - options.startOfDay) / 86400;
	// the API returns every day from `daysAgo` days back until today, so ask for enough days to cover the requested one
	// (the /cached/ endpoints only keep the last 365 days, which made older days impossible to refill)
	const daysAgo = Math.ceil(ageDays) + 1;

	const volumeData: IVolumeData = await fetchURL(`${API_URL}/history/analytics/daily-volumes/${daysAgo}`);
	if (!volumeData.success) throw new Error("avantis: failed to fetch volume");
	const apiVolume = volumeData.history.find((d) => d.date === dateStr)?.volume;
	if (apiVolume === undefined) throw new Error(`avantis: no volume row for ${dateStr}`);

	if (dateStr < OPEN_INTEREST_START) return { dailyVolume: apiVolume };

	const openInterestData: IOpenInterestData = await fetchURL(`${API_URL}/history/analytics/open-interest-snapshot/${daysAgo}`);
	if (!openInterestData.success) throw new Error("avantis: failed to fetch open interest");
	const openInterest = openInterestData.history.find((d) => d.date === dateStr)?.openInterestSnapshot;

	// the API fills a day without a stored snapshot with zeros; the book has had open positions every day since launch,
	// so a zero is a missing snapshot, never a real reading
	if (!openInterest?.totalRatio) {
		// a recent day's snapshot may not be stored yet, and the churn filter needs it: throw so the run is retried
		if (ageDays < OPEN_INTEREST_PUBLISH_DELAY_DAYS || dateStr >= CHURN_FILTER_START) throw new Error(`avantis: no open interest snapshot yet for ${dateStr}`);
		// 18 older days never got a snapshot (e.g. 2024-05-31, 2025-11-15): publish the volume and leave open interest out
		return { dailyVolume: apiVolume };
	}

	const dailyVolume = dateStr < CHURN_FILTER_START ? apiVolume : apiVolume - await getChurnVolume(options, openInterest.totalRatio);
	if (dailyVolume < 0) throw new Error(`avantis: excluded volume exceeds API volume for ${dateStr}`);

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
	Volume: "Notional size (collateral x leverage) of every trade: opens, closes, partial closes, take-profits, stop-losses, liquidations, TWAP slices and position increases. Since August 2026, excludes wash volume from accounts that churn positions at near-zero fees and net profit or loss.",
	OpenInterest: "Notional size of all open long and short positions at the end of the day, read from the protocol's contracts on Base.",
};

const adapter: SimpleAdapter = {
	// the API only serves per-UTC-day volume and day-end open interest, and the churn filter needs the full day
	version: 1,
	adapter: {
		[CHAIN.BASE]: {
			fetch,
			start: '2024-01-27',
		},
	},
	methodology,
};

export default adapter;
