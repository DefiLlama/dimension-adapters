import type { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

// What The Hook is a Uniswap v4 hook. When a swap opens a price gap between two
// connected pools, it closes the gap in the same transaction and pays the
// profit out. Robinhood runs the first hook, the v2 hook (DELTA's hook shares
// its executor) and the HOOKR integration side by side. Elysium has executors
// of its own.
//
// An event signature does not authenticate its emitter, so only the addresses
// listed here count. A new executor has to be added, or its payouts are missed.
//   Robinhood: https://robin.etherscan.io/address/<address>
//   Elysium:   https://elysium.kinetiq.xyz/address/<address>

const NATIVE = ADDRESSES.null;
const WETH = ADDRESSES.robinhood.WETH;
const WHYPE = ADDRESSES.elysium.WHYPE;
const WTH = "0xb8Fa8010833463Aac5595b55B9045479239EfF79"; // the WTH token on Robinhood
const ROBINHOOD_POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951"; // Uniswap v4 PoolManager
const LEGACY_HOOK = "0xc52fc52698479E42F0dA9a8a75296EC3871454c0"; // the first hook, deployed 2026-08-04 at block 27190942

// An early executor returned WETH and USDG together, and the hook reported their
// sum as USDG without scaling the 18-decimal leg to USDG's 6. Read as written,
// this one event is 35,112,763 USDG in a transaction that paid its recipient
// 0.00000878 WETH. The executor was patched, so it cannot recur.
// https://robin.etherscan.io/tx/0xd7f5db626f84477bd4d3c7dded329c809e1b6e63dda4afe1a39b672b23a30ee7
const EXCLUDED_TX = "0xd7f5db626f84477bd4d3c7dded329c809e1b6e63dda4afe1a39b672b23a30ee7";

// The protocol's own pools, both WETH/WTH. What an executor donated into them was
// the treasury's income until ProtocolRevenue replaced it on 2026-09-02. Neither
// has received a donation since, so the list is closed.
const LEGACY_PROTOCOL_POOLS: Record<string, [string, string]> = {
	// https://dexscreener.com/robinhood/0x79723a75c401d5c3ad66b0d0837739e502f08799ebf6a503e6e4d0827b3eb7e5
	"0x79723a75c401d5c3ad66b0d0837739e502f08799ebf6a503e6e4d0827b3eb7e5": [WETH, WTH],
	// https://dexscreener.com/robinhood/0x6ff5c44dbae70efd0c5124979b803395163c8e93e7d1f97a7fcdeb1ed875f5c2
	"0x6ff5c44dbae70efd0c5124979b803395163c8e93e7d1f97a7fcdeb1ed875f5c2": [WETH, WTH],
};

const addressSet = (addresses: string[]) => new Set(addresses.map(address => address.toLowerCase()));

// Executors of the first hook, by the day each went live.
const LEGACY_EXECUTORS = addressSet([
	"0x7B3C8c89B86fbf40e7107C1c8ab1B869A143842c", // gen-1, 2026-08-04
	"0x8a8dA9e805DF1D380435caDe5117489A1501B1Fb", // gen-2, 2026-08-10
	"0x155bAD4Fb831028792F7644bbB769DCAA5011e3c", // gen-3, 2026-08-11
	"0xE4bDE697b6C4339BEB5D70651F79e1d668B8b95f", // gen-4, 2026-08-12
	"0xeeC11BAcd1dcE53E910fCf30686E33744C3591Ad", // gen-5, 2026-08-12
	"0x9859c29Cc0f7a1fF177Ee89D718742Ab02B2cdC2", // gen-6, 2026-08-12
	"0x843E6b6a6C51eE18Fa5685a5c089aE57F5115A06", // gen-7, 2026-08-13
	"0xBb0DB1Bcf582b991663Ab04018c00EF6DdDE7Fac", // gen-8, 2026-08-19
	"0x26a5d02938FBF70AF4c114C2Ff432eD3Be0D3B62", // gen-9, 2026-08-21
	"0xf85018dE9ebE0fbDf7D559c8814cEBE709855029", // gen-10, 2026-09-02, the first to emit ProtocolRevenue
	"0x5d2Adb3322E650Dc9f8FFfaF4b3cb9c3c21F74d8", // gen-11, 2026-09-07
	"0x2F4f6Dd51c0D8869852916Fceb869339Fe16aFB3", // gen-12, 2026-09-08
]);

// Executors of the v2 hook, by the days each distributed. executor() on the v2
// hook 0x58A6eF29ddCdb064A72b550a78D84a8e065994C0 names the live one.
const ROBINHOOD_V2_EXECUTORS = addressSet([
	"0xBc1E2bB1f1b6c99dc0C194797076589C4F328bed", // gen-14, 2026-10-04 to 10-06
	"0xb0b116FBc9581AEd2335E2ffF2E6e518D1Bfea3b", // 2026-10-06, three distributions
	"0xF044211C153c44FdFed8EeEB03ebc4A7F62C4Eb3", // 2026-10-06, one distribution
	"0xe1c0E153A97a7B10eaB9b1d45D3B66747252865e", // 2026-10-06, twelve distributions
	"0x79179D07038c8131E0776746B271c6e69B65a6e3", // gen-15, 2026-10-06 to 10-09
	"0x47A8a386Ec5D83B535899E73e4efF40dCaec21D3", // gen-16, 2026-10-09 to 10-10
	"0x867E78Db593F0E783370cC75eBE162Cb5B83877B", // gen-17, 2026-10-10 to 10-13
	"0x150776A8c3baa8B22b49d40694b22b9C1D6FdB3C", // 2026-10-13, thirteen distributions
	"0xF2Ca86F11d46b8b1DE41974012052d93ef2785aC", // gen-18, 2026-10-13 to 10-28
	"0x4E03AFBd30746cED44787906E05E0595E3e13e2d", // gen-19, 2026-10-28, 51 distributions
	"0xF3Cb5d18Efc11bb05a9CC86F3eaf763d6CB6Bb83", // gen-20, live since 2026-10-28
]);

// The HOOKR integration's recapture executors.
const ROBINHOOD_HOOKR_EXECUTORS = addressSet([
	"0x4B4c16681401454140a9dBca55e5c186BBE8D728", // first recapture 2026-10-07, block 82583663
	"0xBc7254072e5aCf85F5fe47CD85c890b769A3335f", // no recapture yet
]);

// The HOOKR integration's own arbitrage contracts. Nothing else reports this
// income: where a split shares a transaction with a distribution or a recapture,
// the treasury is paid for each of them separately.
const ROBINHOOD_HOOKR_SPLITTERS = addressSet([
	"0x8d18DddEDd529b7f9D90E65e75408bA2290ab276", // test deployment, 2026-09-11, three splits
	"0x45DcE9F6e01478Dc2d5EdcF093Eae0c0aDb043bC", // test deployment, 2026-09-12, four splits
	"0xc356cF51134e0df02BFE880115dd8C66eAd45803", // live since 2026-09-12
]);

// Executors on Elysium, by the days each distributed.
const ELYSIUM_EXECUTORS = addressSet([
	"0x6c1924c4f02e85E1564Bce83aE871fC7A8b806bd", // 2026-11-09
	"0xBA211734c01C9874CAfB021e12Bd321F69d3b70F", // 2026-11-09 to 11-10
	"0x41978187BaEb721689B9f7327BC50A6a8AB2445B", // 2026-11-10 to 11-11
	"0x0ac74eFcf486dA5C8b930A2234AC3Daff463577B", // 2026-11-11
	"0x9c97C716dDcd8c15ECDd822c3DaF6422dbA2BE24", // 2026-11-11 to 12-02
	"0xb9655b414A098Bd36bca1244AcD492493f4ce0E0", // live since 2026-12-02
	"0x8B03b87D7DA71746c67E4f9f9a7639A8E47d436D", // no distribution yet
]);

const PROFIT = "event ProfitCurrencyDistribute(address indexed recipient, address indexed currency, uint256 swapperAmount, uint256 lpAmount)";
const DONATE = "event Donate(bytes32 indexed id, address indexed sender, uint256 amount0, uint256 amount1)";
const TREASURY = "event ProtocolRevenue(address indexed token, uint256 amount)";
const REFERRAL = "event ReferralRewarded(address indexed token, address indexed recipient, uint256 amount)";
const PARTNER = "event PartnerRevenue(address indexed recipient, address indexed token, uint256 amount)";
const RECAPTURE = "event ProfitRecaptured(bytes32 indexed poolId, address indexed currency, uint256 treasuryAmount, uint256 hookAmount)";
const SPLIT = "event ArbitrageProfitSplit(address indexed profitCurrency, address indexed trader, address indexed creator, uint256 totalProfit, uint256 traderAmount, uint256 creatorAmount, uint256 triggerPoolAmount, uint256 wthProtocolAmount, uint256 hookrProtocolAmount)";

type Source = { emitters: Set<string>; events: string[]; scan?: boolean };

// The contracts on each chain that state every payout in an event of its own. The
// first hook is not among them: it reports a total, which bookLegacy divides.
const chainConfig: Record<string, { start: string; sources: Source[] }> = {
	[CHAIN.ROBINHOOD]: {
		start: "2026-08-04",
		sources: [
			{ emitters: ROBINHOOD_V2_EXECUTORS, events: [PROFIT, TREASURY, REFERRAL, PARTNER] },
			{ emitters: ROBINHOOD_HOOKR_EXECUTORS, events: [RECAPTURE] },
			{ emitters: ROBINHOOD_HOOKR_SPLITTERS, events: [SPLIT] },
		],
	},
	[CHAIN.ELYSIUM]: {
		start: "2026-11-09",
		sources: [
			// a HOOKR route emits ProfitRecaptured, every other route emits the first three
			{ emitters: ELYSIUM_EXECUTORS, events: [PROFIT, TREASURY, REFERRAL, RECAPTURE], scan: true },
		],
	},
};

const LABEL = {
	captured: METRIC.MEV_REWARDS,
	toTraders: "MEV Rewards To Traders",
	toLPs: "MEV Rewards To LPs",
	toProtocol: "MEV Rewards To Protocol",
	toReferrers: "MEV Rewards To Referrers",
	toPartners: "MEV Rewards To Partners",
	toHooks: "MEV Rewards To Integrating Hooks",
};

type Payout = "toTraders" | "toLPs" | "toProtocol" | "toReferrers" | "toPartners" | "toHooks";
type Book = (currency: string, amount: bigint, payout: Payout) => void;
type Balances = ReturnType<FetchOptions["createBalances"]>;
type Ledger = Map<string, Map<string, bigint>>;
type EventLog = {
	address: string;
	transactionHash: string;
	logIndex?: number | string;
	index?: number | string;
	args: Record<string, string | number | bigint>;
};

const low = (value: string | number | bigint) => String(value).toLowerCase();
// the first hook names WETH where its executor pays native ETH out of the same profit
const legacyFamily = (currency: string) => {
	const normalized = low(currency);
	return normalized === NATIVE || normalized === low(WETH) ? "eth" : normalized;
};
const min = (left: bigint, right: bigint) => left < right ? left : right;

function put(ledger: Ledger, tx: string, currency: string, amount: bigint) {
	if (amount === 0n) return;
	const row = ledger.get(tx) ?? new Map<string, bigint>();
	const key = legacyFamily(currency);
	row.set(key, (row.get(key) ?? 0n) + amount);
	ledger.set(tx, row);
}

const take = (ledger: Ledger, tx: string, key: string) => ledger.get(tx)?.get(key) ?? 0n;

// Robinhood is in the indexer, which reads a list of addresses in one query.
// Elysium is not: a list there turns into one request per address, and the public
// node refuses them with a 429. One scan per event returns the same logs.
// allowParseFailure only lets a foreign log that shares a topic through undecoded,
// and the emitter check drops it before its fields are read.
const read = (options: FetchOptions, eventAbi: string, emitters: Iterable<string>, scan = false): Promise<EventLog[]> =>
	options.getLogs({
		...(scan ? { noTarget: true, allowParseFailure: true } : { targets: [...emitters] }),
		eventAbi, entireLog: true, parseLog: true,
	});

function createBook(options: FetchOptions) {
	const dailyFees = options.createBalances();
	const dailyRevenue = options.createBalances();
	const dailyProtocolRevenue = options.createBalances();
	const dailySupplySideRevenue = options.createBalances();
	const dailyUserFees = options.createBalances();

	function add(balance: Balances, currency: string, amount: bigint, label: string) {
		if (options.chain === CHAIN.ELYSIUM && (currency === NATIVE || currency === low(WHYPE))) {
			balance.add(NATIVE, amount, label);
		} else if (currency === NATIVE || !currency) {
			balance.addGasToken(amount, label);
		} else {
			balance.add(currency, amount, label);
		}
	}

	const book: Book = (currency, amount, payout) => {
		if (amount <= 0n) return;
		add(dailyFees, currency, amount, LABEL.captured);
		if (payout === "toProtocol") {
			add(dailyRevenue, currency, amount, LABEL[payout]);
			add(dailyProtocolRevenue, currency, amount, LABEL[payout]);
		} else {
			add(dailySupplySideRevenue, currency, amount, LABEL[payout]);
		}
	};

	return { book, result: { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue, dailyUserFees } };
}

async function bookLegacy(options: FetchOptions, book: Book) {
	const totals: Ledger = new Map();
	const bookedIn = new Map<string, Map<string, string>>();
	for (const log of await read(options, PROFIT, [LEGACY_HOOK])) {
		const tx = low(log.transactionHash);
		if (tx === EXCLUDED_TX) continue;
		const currency = low(log.args.currency);
		put(totals, tx, currency, BigInt(log.args.swapperAmount) + BigInt(log.args.lpAmount));
		const names = bookedIn.get(tx) ?? new Map<string, string>();
		if (!names.has(legacyFamily(currency))) names.set(legacyFamily(currency), currency);
		bookedIn.set(tx, names);
	}
	if (totals.size === 0) return;

	const [treasury, referrals, donations] = await Promise.all([
		read(options, TREASURY, LEGACY_EXECUTORS),
		read(options, REFERRAL, LEGACY_EXECUTORS),
		read(options, DONATE, [ROBINHOOD_POOL_MANAGER]),
	]);

	const retained: Ledger = new Map();
	const referred: Ledger = new Map();
	for (const [logs, ledger] of [[treasury, retained], [referrals, referred]] as const) {
		for (const log of logs) {
			const tx = low(log.transactionHash);
			if (totals.has(tx) && LEGACY_EXECUTORS.has(low(log.address))) {
				put(ledger, tx, low(log.args.token), BigInt(log.args.amount));
			}
		}
	}

	const ownLPs: Ledger = new Map();
	const otherLPs: Ledger = new Map();
	for (const log of donations) {
		const tx = low(log.transactionHash);
		if (!totals.has(tx) || !LEGACY_EXECUTORS.has(low(log.args.sender))) continue;
		const own = LEGACY_PROTOCOL_POOLS[low(log.args.id)];
		const amount0 = BigInt(log.args.amount0);
		const amount1 = BigInt(log.args.amount1);
		if (own) {
			put(ownLPs, tx, own[0], amount0);
			put(ownLPs, tx, own[1], amount1);
		} else {
			const currency = bookedIn.get(tx)?.values().next().value;
			if (currency !== undefined) put(otherLPs, tx, currency, amount0 + amount1);
		}
	}

	for (const [tx, row] of totals) {
		for (const [key, total] of row) {
			const currency = bookedIn.get(tx)!.get(key)!;
			const protocol = min(total, take(retained, tx, key) + take(ownLPs, tx, key));
			const lps = min(total - protocol, take(otherLPs, tx, key));
			const referral = min(total - protocol - lps, take(referred, tx, key));
			book(currency, protocol, "toProtocol");
			book(currency, lps, "toLPs");
			book(currency, referral, "toReferrers");
			book(currency, total - protocol - lps - referral, "toTraders");
		}
	}
}

async function bookModern(options: FetchOptions, book: Book, { emitters, events, scan }: Source) {
	const seen = new Set<string>();
	for (const abi of events) {
		for (const log of await read(options, abi, emitters, scan)) {
			if (!emitters.has(low(log.address))) continue;
			const index = log.logIndex ?? log.index;
			if (index == null) throw new Error("Missing log index on executor payout");
			const id = `${low(log.transactionHash)}:${Number(index)}`;
			if (seen.has(id)) continue;
			seen.add(id);
			if (abi === PROFIT) {
				const currency = low(log.args.currency);
				book(currency, BigInt(log.args.swapperAmount), "toTraders");
				book(currency, BigInt(log.args.lpAmount), "toLPs");
			} else if (abi === RECAPTURE) {
				// Elysium executors also emit the treasury's share as ProtocolRevenue, Robinhood's HOOKR executors do not
				const currency = low(log.args.currency);
				if (!events.includes(TREASURY)) book(currency, BigInt(log.args.treasuryAmount), "toProtocol");
				book(currency, BigInt(log.args.hookAmount), "toHooks");
			} else if (abi === SPLIT) {
				// the integration pays the trader, the creator, the pool's LPs and itself out of its part
				const currency = low(log.args.profitCurrency);
				const treasury = BigInt(log.args.wthProtocolAmount);
				book(currency, treasury, "toProtocol");
				book(currency, BigInt(log.args.totalProfit) - treasury, "toHooks");
			} else {
				const payout = abi === TREASURY ? "toProtocol" : abi === REFERRAL ? "toReferrers" : "toPartners";
				book(low(log.args.token), BigInt(log.args.amount), payout);
			}
		}
	}
}

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
	const { book, result } = createBook(options);
	if (options.chain === CHAIN.ROBINHOOD) await bookLegacy(options, book);
	for (const source of chainConfig[options.chain].sources) await bookModern(options, book, source);
	return result;
};

const adapter: SimpleAdapter = {
	version: 2,
	fetch,
	adapter: chainConfig,
	pullHourly: true,
	doublecounted: true, // the hooked pools are Uniswap v4 pools
	methodology: {
		Fees: "Arbitrage profit captured when a swap opens a price gap between connected pools, including the DELTA and HOOKR integrations. It is counted in full, before it is shared out. Swappers are not charged.",
		Revenue: "The share of captured arbitrage profit kept by the What The Hook treasury. On the first Robinhood hook, since 2 September 2026, this is 90% on the WTH token's own pools and 40% on pools that integrate WTH; before that date it was the profit donated to the protocol's own pools. On the v2 hook, Elysium and the HOOKR integration the share varies, and the amount actually allocated to the treasury is counted.",
		ProtocolRevenue: "The share of captured arbitrage profit kept by the What The Hook treasury, including profit donated to the protocol's own pools before 2 September 2026. Nothing is distributed to token holders.",
		SupplySideRevenue: "The rest of the captured arbitrage profit: cashback to traders, and the shares of liquidity providers, referrers, partners such as DELTA, and integrating hooks such as HOOKR.",
		UserFees: "Zero. Swappers are not charged and can receive cashback.",
	},
	breakdownMethodology: {
		Fees: { [LABEL.captured]: "Arbitrage profit captured when a swap opens a price gap between connected pools, including the DELTA and HOOKR integrations." },
		Revenue: { [LABEL.toProtocol]: "Arbitrage profit paid to the What The Hook treasury, plus profit donated to the protocol's own WETH/WTH pools before 2 September 2026." },
		ProtocolRevenue: { [LABEL.toProtocol]: "Arbitrage profit paid to the What The Hook treasury, plus profit donated to the protocol's own WETH/WTH pools before 2 September 2026." },
		SupplySideRevenue: {
			[LABEL.toTraders]: "Cashback paid to the trader whose swap opened the price gap, or to the aggregator that routed it.",
			[LABEL.toLPs]: "Share of the profit given to liquidity providers, excluding donations to the protocol's own pools.",
			[LABEL.toReferrers]: "Share of the profit paid to referrers.",
			[LABEL.toPartners]: "Share of the profit paid to partners whose pools started the arbitrage, such as DELTA.",
			[LABEL.toHooks]: "Share of the profit allocated to integrating hooks. For arbitrage HOOKR runs itself, this is everything the What The Hook treasury does not keep; HOOKR pays its traders, creators and liquidity providers out of it.",
		},
	},
};

export default adapter;
