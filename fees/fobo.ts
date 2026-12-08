import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// FOBO contracts on Robinhood Chain (https://github.com/fobodotfun/contracts): [open launches, agents-only launches]
const FACTORIES = ["0xd7e538e98A208fD19e46bc549FF4710C33664e18", "0x15CabA42EE5CB1Bb9aE8aC5c109da9848B83e7c8"];
const HOOKS = ["0x0Af57F62982D03066ef917AcAd87F771c06528Ec", "0xc9AC1cd282Ee34249f28BAD57C656854009d68eC"];
const REVENUES = ["0x8819036A0f6940285b6ea6D6B80cdC702ce8CB54", "0x4CF9e62423e8760E1130bd1EAc6d377936C75B6B"]; // FoboRevenue
const BURNER = "0x5541141CC427441F7eD5BD93Bd16AC87a890990d"; // FoboBurner
const FROM_BLOCK = 98531915; // first FoboFactory deployment
const FOBO = "0x000de658153f47f23e92973c8eb1e89762703676";
const FOBO_GECKO_ID = "fobo";

const TOKEN_LAUNCHED = "event TokenLaunched(address indexed token, bytes32 indexed poolId, address indexed creator, address quote, int24 tickStart, uint256 devBuyTokens, string name, string ticker, string metadataURI)";
const TAX_PAID = "event TaxPaid(bytes32 indexed poolId, address indexed swapper, bool buy, uint256 quoteVolume, uint256 toFloor, uint256 toCreator, uint256 toTeam, uint256 toBurn)";
const SPLIT = "event Split(address indexed currency, address indexed trader, address indexed referrer, uint256 protocolFee, uint256 creatorFee, uint256 toReferrer, uint256 toPartners, uint256 toTeam)";
const RECEIVED = "event Received(address indexed from, uint256 amount)";

const LABEL = {
  tradingTax: "Trading Tax",
  snipeTax: "Snipe Window Tax",
  launchFees: "Launch Fees",
  toFloor: "Trading Tax To Floor",
  toCreators: "Trading Tax To Creators",
  toReferrers: "Trading Tax To Referrers",
  toPartners: "Trading Tax To Partners",
  toProtocol: "Trading Tax To Protocol",
  burnTax: "Snipe Window Tax To FOBO Buyback And Burn",
  burnLaunch: "Launch Fees To FOBO Buyback And Burn",
};

const lower = (a: string) => a.toLowerCase();

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  // $FOBO has no price by address on Robinhood, only by CoinGecko id
  const add = (balances: any, currency: string, amount: bigint, label: string) => {
    if (amount === 0n) return;
    if (currency === FOBO) balances.addCGToken(FOBO_GECKO_ID, Number(amount) / 1e18, label);
    else if (currency === ADDRESSES.null) balances.addGasToken(amount, label);
    else balances.add(currency, amount, label);
  };

  const [launches, taxes, splits, received] = await Promise.all([
    options.getLogs({ targets: FACTORIES, eventAbi: TOKEN_LAUNCHED, fromBlock: FROM_BLOCK, cacheInCloud: true }),
    options.getLogs({ targets: HOOKS, eventAbi: TAX_PAID }),
    options.getLogs({ targets: REVENUES, eventAbi: SPLIT }),
    options.getLogs({ target: BURNER, eventAbi: RECEIVED }),
  ]);

  const quoteOf: Record<string, string> = {};
  let foboPool: string | undefined;
  for (const l of launches) {
    quoteOf[lower(l.poolId)] = lower(l.quote);
    if (lower(l.token) === FOBO) foboPool = lower(l.poolId);
  }

  const toRevenue: Record<string, bigint> = {};
  for (const t of taxes) {
    const poolId = lower(t.poolId);
    const quote = quoteOf[poolId];
    if (!quote) throw new Error(`FOBO: pool ${poolId} has no TokenLaunched log`);
    const toFloor = BigInt(t.toFloor), toCreator = BigInt(t.toCreator), toTeam = BigInt(t.toTeam), toBurn = BigInt(t.toBurn);
    const tax = toFloor + toCreator + toTeam + toBurn;
    const isSnipe = toTeam === 0n; // only snipe-window swaps pay no protocol fee

    add(dailyFees, quote, tax, isSnipe ? LABEL.snipeTax : LABEL.tradingTax);
    add(dailySupplySideRevenue, quote, toFloor, LABEL.toFloor);
    add(dailyRevenue, quote, toBurn, LABEL.burnTax);
    add(dailyHoldersRevenue, quote, toBurn, LABEL.burnTax);
    if (poolId === foboPool) toRevenue[quote] = (toRevenue[quote] ?? 0n) + toTeam + toCreator;
    else {
      add(dailySupplySideRevenue, quote, toCreator, LABEL.toCreators);
      toRevenue[quote] = (toRevenue[quote] ?? 0n) + toTeam;
    }
  }

  for (const s of splits) {
    // no trader = a $FOBO creator fee credited later by claimCreator, already counted at its swap
    if (lower(s.trader) === ADDRESSES.null) continue;
    const currency = lower(s.currency);
    const toReferrer = BigInt(s.toReferrer), toPartners = BigInt(s.toPartners);
    add(dailySupplySideRevenue, currency, toReferrer, LABEL.toReferrers);
    add(dailySupplySideRevenue, currency, toPartners, LABEL.toPartners);
    toRevenue[currency] = (toRevenue[currency] ?? 0n) - toReferrer - toPartners;
  }
  for (const [currency, amount] of Object.entries(toRevenue)) {
    add(dailyRevenue, currency, amount, LABEL.toProtocol);
    add(dailyProtocolRevenue, currency, amount, LABEL.toProtocol);
  }

  const factories = new Set(FACTORIES.map(lower));
  for (const r of received) {
    if (!factories.has(lower(r.from))) continue;
    const amount = BigInt(r.amount);
    add(dailyFees, ADDRESSES.null, amount, LABEL.launchFees);
    add(dailyRevenue, ADDRESSES.null, amount, LABEL.burnLaunch);
    add(dailyHoldersRevenue, ADDRESSES.null, amount, LABEL.burnLaunch);
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "The tax every FOBO pool charges on the paired-asset leg (ETH, $FOBO or another allowed quote) of each swap: 2.5% after a pool's first 60 seconds, 90% falling to 2.5% within them, plus the ETH launch fee paid to launch a token. FOBO pools charge no LP fee.",
  Revenue: "The protocol's share of the trading tax after referrers and revenue-share partners, the snipe window tax share and the launch fees used to buy back and burn $FOBO.",
  ProtocolRevenue: "The protocol's share of the trading tax (0.4% of volume after the snipe window, and all of $FOBO's own pool's creator share), after referrers and revenue-share partners are paid.",
  SupplySideRevenue: "The creator share of the trading tax (0.6% of volume), the referrer and revenue-share partner shares of the protocol fee, and the floor share (1.5% of volume, 60% of the snipe window tax), which stays in the pool and raises the price the pool can always buy tokens back at.",
  HoldersRevenue: "Paired assets used to buy back and burn $FOBO: 40% of the snipe window tax and every launch fee.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.tradingTax]: "2.5% tax on the paired-asset leg of every swap after a pool's first 60 seconds (TaxPaid events of the FOBO hooks).",
    [LABEL.snipeTax]: "Tax on the paired-asset leg of swaps in a pool's first 60 seconds, 90% falling linearly to 2.5% (TaxPaid events of the FOBO hooks).",
    [LABEL.launchFees]: "ETH launch fee paid to launch a token, sent to FoboBurner (Received events from the FOBO factories).",
  },
  Revenue: {
    [LABEL.toProtocol]: "Team share of the protocol fee (0.4% of volume) and of $FOBO's own pool's creator share, after referrers and partners (FoboRevenue Split events).",
    [LABEL.burnTax]: "40% of the snipe window tax, used to buy back and burn $FOBO.",
    [LABEL.burnLaunch]: "Launch fees, used to buy back and burn $FOBO.",
  },
  ProtocolRevenue: {
    [LABEL.toProtocol]: "Team share of the protocol fee (0.4% of volume) and of $FOBO's own pool's creator share, after referrers and partners (FoboRevenue Split events).",
  },
  SupplySideRevenue: {
    [LABEL.toFloor]: "Floor share of the tax (1.5% of volume after the snipe window, 60% of the snipe window tax): stays in the pool and raises the price the pool can always buy the token back at.",
    [LABEL.toCreators]: "Creator share of the tax (0.6% of volume after the snipe window), claimable by each token's creator.",
    [LABEL.toReferrers]: "Referrer share of the protocol fee for referred traders (FoboRevenue Split events).",
    [LABEL.toPartners]: "Revenue-share partner share of the protocol fee and of $FOBO's own pool's creator share (FoboRevenue Split events).",
  },
  HoldersRevenue: {
    [LABEL.burnTax]: "40% of the snipe window tax: burned as $FOBO in the swap on $FOBO pairs, else sent to FoboBurner to buy back and burn $FOBO.",
    [LABEL.burnLaunch]: "Launch fees in ETH, sent to FoboBurner to buy back and burn $FOBO.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-10-26", // FoboFactory deployment (block 98531915)
  methodology,
  breakdownMethodology,
};

export default adapter;
