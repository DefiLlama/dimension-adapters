// FOBO (https://fobo.fun): token launchpad on Robinhood Chain built on Uniswap v4 hooks.
// Contracts and spec: https://github.com/fobodotfun/contracts (README §5 tax, §5.1 FoboRevenue, §5.2 FoboBurner)
//
// Every launched token trades in a Uniswap v4 pool owned by a FOBO hook, paired with ETH, $FOBO or another allowed
// quote. The pools charge no LP fee: the hook takes a tax on the paired-asset leg of every swap and logs each one as
// TaxPaid(poolId, swapper, buy, quoteVolume, toFloor, toCreator, toTeam, toBurn), toFloor + toCreator + toTeam +
// toBurn == the tax.
// - After the first 60 s of a pool: 2.5% = 1.5% floor / 0.6% creator / 0.4% protocol.
// - First 60 s (snipe window): 90% falling to 2.5%, 60% to the floor and 40% to buying back and burning $FOBO
//   (burned in the swap on a $FOBO pair, else handed to FoboBurner, which buys $FOBO and burns it). Nothing to the
//   creator or the protocol. In $FOBO's own pool that 40% is its creator fee instead.
// - The floor share stays in the pool: it raises the price the pool can always buy the token back at.
// - The protocol fee, and in $FOBO's own pool its creator fee too, goes to FoboRevenue in the swap, which splits it
//   between referrers, revenue-share partners and the team and logs it as Split.
// - Launching a token costs a launch fee in ETH, sent to FoboBurner to buy back and burn $FOBO (Received event).
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// FOBO contracts on Robinhood Chain (verified on https://robinhoodchain.blockscout.com)
const STACKS = [
  { // open launches
    factory: "0xd7e538e98A208fD19e46bc549FF4710C33664e18",
    hook: "0x0Af57F62982D03066ef917AcAd87F771c06528Ec",
    revenue: "0x8819036A0f6940285b6ea6D6B80cdC702ce8CB54",
    fromBlock: 98531915,
  },
  { // agents-only launches
    factory: "0x15CabA42EE5CB1Bb9aE8aC5c109da9848B83e7c8",
    hook: "0xc9AC1cd282Ee34249f28BAD57C656854009d68eC",
    revenue: "0x4CF9e62423e8760E1130bd1EAc6d377936C75B6B",
    fromBlock: 122519241,
  },
];
const BURNER = "0x5541141CC427441F7eD5BD93Bd16AC87a890990d"; // FoboBurner, shared by both stacks
const FOBO = "0x000de658153f47f23e92973c8eb1e89762703676";
const FOBO_GECKO_ID = "fobo";
const NATIVE = "0x0000000000000000000000000000000000000000";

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

  // $FOBO has no price on Robinhood Chain in the coins server; it is priced by its CoinGecko id
  const add = (balances: any, currency: string, amount: bigint, label: string) => {
    if (amount === 0n) return;
    if (currency === FOBO) balances.addCGToken(FOBO_GECKO_ID, Number(amount) / 1e18, label);
    else if (currency === NATIVE) balances.addGasToken(amount, label);
    else balances.add(currency, amount, label);
  };

  for (const { factory, hook, revenue, fromBlock } of STACKS) {
    // every pool's paired asset (full history, cached)
    const launches = await options.getLogs({ target: factory, eventAbi: TOKEN_LAUNCHED, fromBlock, cacheInCloud: true });
    const quoteOf: Record<string, string> = {};
    let foboPool: string | undefined;
    for (const l of launches) {
      quoteOf[lower(l.poolId)] = lower(l.quote);
      if (lower(l.token) === FOBO) foboPool = lower(l.poolId);
    }

    const taxes = await options.getLogs({ target: hook, eventAbi: TAX_PAID });
    const splits = await options.getLogs({ target: revenue, eventAbi: SPLIT });

    // what each currency's swaps handed to FoboRevenue: the protocol fee, plus $FOBO's own creator fee
    const toRevenue: Record<string, bigint> = {};
    for (const t of taxes) {
      const poolId = lower(t.poolId);
      const quote = quoteOf[poolId];
      if (!quote) throw new Error(`FOBO: pool ${poolId} has no TokenLaunched log on factory ${factory}`);
      const toFloor = BigInt(t.toFloor), toCreator = BigInt(t.toCreator), toTeam = BigInt(t.toTeam), toBurn = BigInt(t.toBurn);
      const tax = toFloor + toCreator + toTeam + toBurn;
      // only the snipe window pays no protocol fee (README §5)
      const isSnipe = toTeam === 0n;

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

    // FoboRevenue's split of those swaps. A Split with no trader is a $FOBO creator fee whose in-swap credit failed,
    // credited later by claimCreator: it was counted to the protocol on the day of its swap, so it is skipped here
    for (const s of splits) {
      if (lower(s.trader) === NATIVE) continue;
      const currency = lower(s.currency);
      const toReferrer = BigInt(s.toReferrer), toPartners = BigInt(s.toPartners);
      add(dailySupplySideRevenue, currency, toReferrer, LABEL.toReferrers);
      add(dailySupplySideRevenue, currency, toPartners, LABEL.toPartners);
      toRevenue[currency] = (toRevenue[currency] ?? 0n) - toReferrer - toPartners;
    }
    // the rest is the team's (also what a failed credit left with the team in the hook)
    for (const [currency, amount] of Object.entries(toRevenue)) {
      if (amount < 0n) throw new Error(`FOBO: Split shares exceed the protocol fee in ${currency}`);
      add(dailyRevenue, currency, amount, LABEL.toProtocol);
      add(dailyProtocolRevenue, currency, amount, LABEL.toProtocol);
    }
  }

  // launch fees: ETH the factories send FoboBurner in each launch
  const factories = new Set(STACKS.map((s) => lower(s.factory)));
  const received = await options.getLogs({ target: BURNER, eventAbi: RECEIVED });
  for (const r of received) {
    if (!factories.has(lower(r.from))) continue;
    const amount = BigInt(r.amount);
    add(dailyFees, NATIVE, amount, LABEL.launchFees);
    add(dailyRevenue, NATIVE, amount, LABEL.burnLaunch);
    add(dailyHoldersRevenue, NATIVE, amount, LABEL.burnLaunch);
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
