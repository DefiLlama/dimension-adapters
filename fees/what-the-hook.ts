import type { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const ELYSIUM = "elysium";
const ELYSIUM_FIRST_BLOCK = 3_338_409;
const ROBINHOOD_V2_FIRST_BLOCK = 79_764_559;
const ROBINHOOD_HOOKR_FIRST_BLOCK = 81_662_659;
const LEGACY_HOOK = "0xc52fc52698479E42F0dA9a8a75296EC3871454c0";
const ROBINHOOD_POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const NATIVE = "0x0000000000000000000000000000000000000000";
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const WTH = "0xb8Fa8010833463Aac5595b55B9045479239EfF79";
const WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const EXCLUDED_TX = "0xd7f5db626f84477bd4d3c7dded329c809e1b6e63dda4afe1a39b672b23a30ee7";

const LEGACY_PROTOCOL_POOLS: Record<string, [string, string]> = {
	"0x79723a75c401d5c3ad66b0d0837739e502f08799ebf6a503e6e4d0827b3eb7e5": [WETH, WTH],
	"0x6ff5c44dbae70efd0c5124979b803395163c8e93e7d1f97a7fcdeb1ed875f5c2": [WETH, WTH],
};

const addressSet = (addresses: string[]) => new Set(addresses.map(address => address.toLowerCase()));

const LEGACY_EXECUTORS = addressSet([
	"0x7B3C8c89B86fbf40e7107C1c8ab1B869A143842c",
	"0x8a8dA9e805DF1D380435caDe5117489A1501B1Fb",
	"0x155bAD4Fb831028792F7644bbB769DCAA5011e3c",
	"0xE4bDE697b6C4339BEB5D70651F79e1d668B8b95f",
	"0xeeC11BAcd1dcE53E910fCF30686E33744C3591Ad",
	"0x9859c29Cc0f7a1fF177Ee89D718742Ab02B2cdC2",
	"0x843E6b6a6C51eE18Fa5685a5c089aE57F5115A06",
	"0xBb0DB1Bcf582b991663Ab04018c00EF6DdDE7Fac",
	"0x26a5d02938FBF70AF4c114C2Ff432eD3Be0D3B62",
	"0xf85018dE9ebE0fbDf7D559c8814cEBE709855029",
	"0x5d2Adb3322E650Dc9f8FFfaF4b3cb9c3c21F74d8",
	"0x2F4f6Dd51c0D8869852916Fceb869339Fe16aFB3"
]);

const ROBINHOOD_V2_EXECUTORS = addressSet([
	"0xBc1E2bB1f1b6c99dc0C194797076589C4F328bed",
	"0xb0b116FBc9581AEd2335E2ffF2E6e518D1Bfea3b",
	"0xF044211C153c44FdFed8EeEB03ebc4A7F62C4Eb3",
	"0xe1c0E153A97a7B10eaB9b1d45D3B66747252865e",
	"0x79179D07038c8131E0776746B271c6e69B65a6e3",
	"0x47A8a386Ec5D83B535899E73e4efF40dCaec21D3",
	"0x867E78Db593F0E783370cC75eBE162Cb5B83877B",
	"0x150776A8c3baa8B22b49d40694b22b9C1D6FdB3C",
	"0xF2Ca86F11d46b8b1DE41974012052d93ef2785aC",
	"0x4E03AFBd30746cED44787906E05E0595E3e13e2d",
	"0xF3Cb5d18Efc11bb05a9CC86F3eaf763d6CB6Bb83"
]);

const ROBINHOOD_HOOKR_EXECUTORS = addressSet([
	"0x4B4c16681401454140a9dBca55e5c186BBE8D728",
    "0xBc7254072e5aCf85F5fe47CD85c890b769A3335f"
]);

const ELYSIUM_EXECUTORS = addressSet([
	"0x6c1924c4f02e85E1564Bce83aE871fC7A8b806bd",
	"0xBA211734c01C9874CAfB021e12Bd321F69d3b70F",
	"0x41978187BaEb721689B9f7327BC50A6a8AB2445B",
	"0x0ac74eFcf486dA5C8b930A2234AC3Daff463577B",
	"0x9c97C716dDcd8c15ECDd822c3DaF6422dbA2BE24",
	"0xb9655b414A098Bd36bca1244AcD492493f4ce0E0",
	"0x8B03b87D7DA71746c67E4f9f9a7639A8E47d436D"
]);

const PROFIT = "event ProfitCurrencyDistribute(address indexed recipient, address indexed currency, uint256 swapperAmount, uint256 lpAmount)";
const DONATE = "event Donate(bytes32 indexed id, address indexed sender, uint256 amount0, uint256 amount1)";
const TREASURY = "event ProtocolRevenue(address indexed token, uint256 amount)";
const REFERRAL = "event ReferralRewarded(address indexed token, address indexed recipient, uint256 amount)";
const PARTNER = "event PartnerRevenue(address indexed recipient, address indexed token, uint256 amount)";
const RECAPTURE = "event ProfitRecaptured(bytes32 indexed poolId, address indexed currency, uint256 treasuryAmount, uint256 hookAmount)";
const LOG_OPTIONS = { entireLog: true, parseLog: true };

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

function createBook(options: FetchOptions) {
	const dailyFees = options.createBalances();
	const dailyRevenue = options.createBalances();
	const dailyProtocolRevenue = options.createBalances();
	const dailySupplySideRevenue = options.createBalances();
	const dailyUserFees = options.createBalances();

	function add(balance: Balances, currency: string, amount: bigint, label: string) {
		if (options.chain === ELYSIUM && (currency === NATIVE || currency === low(WHYPE))) {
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

async function bookLegacy(options: FetchOptions, book: Book, treasury: EventLog[], referrals: EventLog[]) {
	const totals: Ledger = new Map();
	const bookedIn = new Map<string, Map<string, string>>();
	const distributions: EventLog[] = await options.getLogs({ target: LEGACY_HOOK, eventAbi: PROFIT, ...LOG_OPTIONS });
	for (const log of distributions) {
		const tx = low(log.transactionHash);
		if (tx === EXCLUDED_TX) continue;
		const currency = low(log.args.currency);
		put(totals, tx, currency, BigInt(log.args.swapperAmount) + BigInt(log.args.lpAmount));
		const names = bookedIn.get(tx) ?? new Map<string, string>();
		if (!names.has(legacyFamily(currency))) names.set(legacyFamily(currency), currency);
		bookedIn.set(tx, names);
	}
	if (totals.size === 0) return;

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
	const donations: EventLog[] = await options.getLogs({ target: ROBINHOOD_POOL_MANAGER, eventAbi: DONATE, ...LOG_OPTIONS });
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

function bookModern(
	options: FetchOptions,
	book: Book,
	executors: Set<string>,
	eventLogs: [string, EventLog[]][],
	bookRecaptureTreasury = false,
) {
	const seen = new Set<string>();
	for (const [abi, logs] of eventLogs) {
		for (const log of logs) {
			if (!executors.has(low(log.address))) continue;
			const index = log.logIndex ?? log.index;
			if (index == null) throw new Error("Missing log index on executor payout");
			const id = `${options.chain}:${low(log.transactionHash)}:${Number(index)}`;
			if (seen.has(id)) continue;
			seen.add(id);
			if (abi === PROFIT) {
				const currency = low(log.args.currency);
				book(currency, BigInt(log.args.swapperAmount), "toTraders");
				book(currency, BigInt(log.args.lpAmount), "toLPs");
			} else if (abi === RECAPTURE) {
				const currency = low(log.args.currency);
				if (bookRecaptureTreasury) book(currency, BigInt(log.args.treasuryAmount), "toProtocol");
				book(currency, BigInt(log.args.hookAmount), "toHooks");
			} else {
				const payout = abi === TREASURY ? "toProtocol" : abi === REFERRAL ? "toReferrers" : "toPartners";
				book(low(log.args.token), BigInt(log.args.amount), payout);
			}
		}
	}
}

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
	const { book, result } = createBook(options);
	const isElysium = options.chain === ELYSIUM;
	const firstBlock = isElysium ? ELYSIUM_FIRST_BLOCK : ROBINHOOD_V2_FIRST_BLOCK;
	const toBlock = await options.getToBlock();
	const modern = toBlock >= firstBlock;
	if (isElysium && !modern) return result;

	const load = (eventAbi: string, fromBlock?: number): Promise<EventLog[]> => options.getLogs({
		noTarget: true, eventAbi, ...LOG_OPTIONS,
		...(isElysium ? { skipIndexer: true } : {}),
		...(fromBlock === undefined ? {} : { fromBlock, toBlock }),
	});
	const modernFrom = modern ? Math.max(firstBlock, await options.getFromBlock()) : undefined;
	const [treasury, referrals] = await Promise.all([
		load(TREASURY, isElysium ? modernFrom : undefined),
		load(REFERRAL, isElysium ? modernFrom : undefined),
	]);
	if (!isElysium) await bookLegacy(options, book, treasury, referrals);
	if (modernFrom !== undefined) {
		const [distributions, extras] = await Promise.all([
			load(PROFIT, modernFrom),
			load(isElysium ? RECAPTURE : PARTNER, modernFrom),
		]);
		bookModern(options, book, isElysium ? ELYSIUM_EXECUTORS : ROBINHOOD_V2_EXECUTORS, [
			[TREASURY, treasury], [REFERRAL, referrals], [PROFIT, distributions], [isElysium ? RECAPTURE : PARTNER, extras],
		]);
		if (!isElysium && toBlock >= ROBINHOOD_HOOKR_FIRST_BLOCK) {
			const recaptures = await load(RECAPTURE, Math.max(modernFrom, ROBINHOOD_HOOKR_FIRST_BLOCK));
			bookModern(options, book, ROBINHOOD_HOOKR_EXECUTORS, [[RECAPTURE, recaptures]], true);
		}
	}
	return result;
};

const adapter: SimpleAdapter = {
	version: 2,
	fetch,
	chains: [[CHAIN.ROBINHOOD, { start: "2026-08-04" }], [ELYSIUM, { start: "2026-11-09" }]],
	pullHourly: true,
	doublecounted: true,
	methodology: {
		Fees: "Realized arbitrage profit captured by the hook. Legacy Robinhood uses the hook distribution total; newer stacks sum the executor's settled payout allocations in the original profit currency.",
		Revenue: "The protocol treasury share of captured arbitrage, plus legacy Robinhood donations to protocol-owned pools.",
		ProtocolRevenue: "Same as Revenue. Nothing is distributed to token holders on chain.",
		SupplySideRevenue: "Captured profit allocated to cashback recipients, LPs, referrers, partners or integrating hooks.",
		UserFees: "Zero. The hook does not charge swappers.",
	},
	breakdownMethodology: {
		Fees: { [LABEL.captured]: "Realized arbitrage profit captured by the hook." },
		Revenue: { [LABEL.toProtocol]: "Treasury payments and legacy donations to protocol-owned pools." },
		ProtocolRevenue: { [LABEL.toProtocol]: "Treasury payments and legacy donations to protocol-owned pools." },
		SupplySideRevenue: {
			[LABEL.toTraders]: "Cashback allocated to the trader or their aggregator.",
			[LABEL.toLPs]: "The LP share of realized profit before any donation currency conversion.",
			[LABEL.toReferrers]: "Referral payouts made by the executor.",
			[LABEL.toPartners]: "Partner treasury payouts made by the executor.",
			[LABEL.toHooks]: "Recaptured profit allocated to an integrating hook, before quote conversion.",
		},
	},
};

export default adapter;
