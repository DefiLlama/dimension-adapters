import { getProvider } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// StonkPad (https://stonkpad.ink): token launchpad on Ink. Every launched token trades in its own Uniswap v4 pool behind the
// StonkPadHook, with a 0 LP fee: all fees are charged by the hook, in the pair asset. Only the StonkPadFactory can open
// a pool on the hook, so the hook's own Trade logs cover every StonkPad pool and nothing else.
// The pools sit in the Uniswap v4 PoolManager (dexs/uniswap-v4 counts their volume), hence fees only and doublecounted.
// Contracts, ABIs, events and test transactions: https://stonkpad.ink/integrations
//
// Each trade pays the platform fee (1%, fixed per launch in tax.platformBps) plus the token's own tax (0% to 5% on buys,
// 0% to 5% on sells, set at launch and fixed). The tax is split by the token's creator between four destinations: creator
// wallets, buyback and burn of the token, dividends to its holders, and liquidity added to its pool forever. Buys in a
// pool's first 20 seconds pay a higher rate, falling from 99% to the normal one; the part above the normal rate goes to
// the anti-snipe treasury (the team wallet).
// The platform fee goes to the factory's platformTreasury. Since 2026-12-21 that is the StonkPadFeeSplitter, whose shares
// are constants: 30% buys back and burns $STONKPAD, 50% goes to the marketing wallet and 20% to the dev wallet.
const FACTORY = "0xEC8EC4D2CBa65f8f4f3A21bE616c1ca4978d640f"; // StonkPadFactory, deployed 2026-12-20 (block 64282410)
const HOOK = "0x0bb6050AB444a1045Ce00c3cd82009c9D2f4a8cC"; // StonkPadHook, hook of every StonkPad pool (block 64282412)
const FEE_SPLITTER = "0x95284b609656eC006Db1cadBB526A2F610d2ccD7"; // StonkPadFeeSplitter (block 64380107)
// $STONKPAD/ETH pool, launched on StonkPad itself by the team: its creator share goes to the team wallet
const STONKPAD_POOL = "0xc384ae1fecfd53d3b67afa28f4f5ce49458ae073434441bc0de3acfc32ef2e25";
const NATIVE = "0x0000000000000000000000000000000000000000";
const BPS = 10_000n;

// one per swap in a StonkPad pool, whichever router sent it. quoteAmount is the pair asset that went into (buy) or came
// out of (sell) the pool and fee is the hook's whole fee on the trade: a buyer paid quoteAmount + fee, a seller received
// quoteAmount - fee. sender is the contract that called the PoolManager, not the trader.
const TRADE = "event Trade(bytes32 indexed id, address indexed sender, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 fee)";
const GET_LAUNCH =
  "function getLaunch(bytes32 id) view returns ((address token, uint40 openedAt, uint40 genesisUntil, uint40 lastProcess, bool quoteIsCurrency0, address quote, address dividends, (uint16 buyBps, uint16 sellBps, uint16 creatorBps, uint16 burnBps, uint16 dividendBps, uint16 liquidityBps, uint16 platformBps) tax))";

const LABELS = {
  PLATFORM: "Platform Fees",
  TAX: "Token Tax",
  ANTI_SNIPE: "Anti-Snipe Fees",
  PLATFORM_TO_TEAM: "Platform Fees To Team",
  PLATFORM_TO_BUYBACK: "Platform Fees To STONKPAD Buyback And Burn",
  PLATFORM_TO_CREATORS: "Platform Fees To Creators",
  ANTI_SNIPE_TO_TEAM: "Anti-Snipe Fees To Team",
  TAX_TO_CREATORS: "Token Tax To Creators",
  TAX_TO_TOKEN_BURN: "Token Tax To Token Buyback And Burn",
  TAX_TO_TOKEN_HOLDERS: "Token Tax To Token Holders",
  TAX_TO_LIQUIDITY: "Token Tax To Locked Liquidity",
};

const lower = (a: any) => String(a).toLowerCase();

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const addQuote = (balances: any, quote: string, amount: bigint, label: string) => {
    if (amount === 0n) return;
    if (quote === NATIVE) balances.addGasToken(amount, label);
    else balances.add(quote, amount, label);
  };
  const toTeam = (quote: string, amount: bigint, label: string) => {
    addQuote(dailyRevenue, quote, amount, label);
    addQuote(dailyProtocolRevenue, quote, amount, label);
  };
  const toHolders = (quote: string, amount: bigint, label: string) => {
    addQuote(dailyRevenue, quote, amount, label);
    addQuote(dailyHoldersRevenue, quote, amount, label);
  };

  const rawLogs = await options.getLogs({ target: HOOK, eventAbi: TRADE, entireLog: true, parseLog: true });
  const logs = rawLogs.map((log: any) => ({
    id: log.args.id,
    sender: log.args.sender,
    isBuy: log.args.isBuy,
    quoteAmount: log.args.quoteAmount,
    fee: log.args.fee,
    blockNumber: Number(log.blockNumber),
  }));

  // terms of the pools traded in the window: the pair asset and the tax, both fixed at launch
  const ids = [...new Set(logs.map((log: any) => lower(log.id)))];
  const launches: Record<string, any> = {};
  if (ids.length) {
    const states = await options.api.multiCall({ target: HOOK, abi: GET_LAUNCH, calls: ids });
    ids.forEach((id, i) => {
      if (lower(states[i].token) === NATIVE) throw new Error(`stonkpad: the hook has no launch ${id}`);
      launches[id] = states[i];
    });
  }

  // where the platform fee goes, read only when there is a trade in the window
  let buybackBps: bigint | undefined;
  const buybackShare = async () => {
    if (buybackBps !== undefined) return buybackBps;
    const treasury = await options.api.call({ target: FACTORY, abi: "address:platformTreasury" });
    buybackBps = lower(treasury) === lower(FEE_SPLITTER) ? BigInt(await options.api.call({ target: FEE_SPLITTER, abi: "uint256:BUYBACK_BPS" })) : 0n;
    if (buybackBps > BPS) throw new Error("stonkpad: buyback share over 100%");
    return buybackBps;
  };

  // Genesis launches: until genesisUntil the platform fee of the pool goes to its creator (the hook tests
  // block.timestamp < genesisUntil). A window that contains genesisUntil is decided trade by trade, from its block.
  const blockTimes: Record<number, number> = {};
  const isGenesisTrade = async (launch: any, blockNumber: number) => {
    const genesisUntil = Number(launch.genesisUntil);
    if (genesisUntil <= options.startTimestamp) return false;
    if (genesisUntil >= options.endTimestamp) return true;
    if (blockTimes[blockNumber] === undefined) {
      const block = await getProvider(options.chain).getBlock(blockNumber);
      if (!block) throw new Error(`stonkpad: no block ${blockNumber}`);
      blockTimes[blockNumber] = Number(block.timestamp);
    }
    return blockTimes[blockNumber] < genesisUntil;
  };

  for (const log of logs) {
    const id = lower(log.id);
    const sender = lower(log.sender);
    // the FeeSplitter's own $STONKPAD buybacks pay the hook fee with platform revenue: not counted, it would count the
    // same money twice. Nor is the team's own buy in the $STONKPAD launch transaction (the hook is the sender there).
    if (sender === lower(FEE_SPLITTER)) continue;
    const isStonkpad = id === STONKPAD_POOL;
    if (isStonkpad && sender === lower(HOOK)) continue;

    const launch = launches[id];
    const tax = launch.tax;
    const quote = lower(launch.quote);
    const fee = BigInt(log.fee);
    if (fee === 0n) continue;
    const isBuy = Boolean(log.isBuy);
    // the hook's own split (StonkPadHook._credit): rates apply to the gross pair amount of the trade
    const gross = isBuy ? BigInt(log.quoteAmount) + fee : BigInt(log.quoteAmount);
    const platformBps = BigInt(tax.platformBps);
    const sideBps = BigInt(isBuy ? tax.buyBps : tax.sellBps);
    let normal = (gross * (platformBps + sideBps)) / BPS;
    if (normal > fee) normal = fee;
    let platformPart = (gross * platformBps) / BPS;
    if (platformPart > normal) platformPart = normal;
    const taxPart = normal - platformPart;
    const snipePart = fee - normal;
    const creatorPart = (taxPart * BigInt(tax.creatorBps)) / BPS;
    const burnPart = (taxPart * BigInt(tax.burnBps)) / BPS;
    const dividendPart = (taxPart * BigInt(tax.dividendBps)) / BPS;
    const liquidityPart = taxPart - creatorPart - burnPart - dividendPart;

    addQuote(dailyFees, quote, platformPart, LABELS.PLATFORM);
    addQuote(dailyFees, quote, taxPart, LABELS.TAX);
    addQuote(dailyFees, quote, snipePart, LABELS.ANTI_SNIPE);

    if (await isGenesisTrade(launch, log.blockNumber)) {
      // the creator keeps the platform fee: not revenue of StonkPad
      addQuote(dailySupplySideRevenue, quote, platformPart, LABELS.PLATFORM_TO_CREATORS);
    } else {
      const toBuyback = (platformPart * (await buybackShare())) / BPS;
      toHolders(quote, toBuyback, LABELS.PLATFORM_TO_BUYBACK);
      toTeam(quote, platformPart - toBuyback, LABELS.PLATFORM_TO_TEAM);
    }
    toTeam(quote, snipePart, LABELS.ANTI_SNIPE_TO_TEAM);

    // token taxes are never revenue, the $STONKPAD pool's own tax included: all of it is supply side
    addQuote(dailySupplySideRevenue, quote, creatorPart, LABELS.TAX_TO_CREATORS);
    addQuote(dailySupplySideRevenue, quote, burnPart, LABELS.TAX_TO_TOKEN_BURN);
    addQuote(dailySupplySideRevenue, quote, dividendPart, LABELS.TAX_TO_TOKEN_HOLDERS);
    addQuote(dailySupplySideRevenue, quote, liquidityPart, LABELS.TAX_TO_LIQUIDITY);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Fees paid by traders on StonkPad pools: the 1% platform fee, each token's own buy and sell tax (0% to 5%), and the anti-snipe fee on buys in a pool's first 20 seconds.",
  UserFees: "Platform fees, token taxes and anti-snipe fees paid by traders on StonkPad pools.",
  Revenue: "The 1% platform fee and the anti-snipe fees. Token taxes are not revenue.",
  ProtocolRevenue: "The anti-snipe fees and the platform fee sent to the team: 70% of it (marketing and dev wallets) since the StonkPadFeeSplitter went live on 2026-12-21, all of it before.",
  HoldersRevenue: "30% of the platform fee since the StonkPadFeeSplitter went live on 2026-12-21, used to buy back and burn $STONKPAD. Nothing before that date.",
  SupplySideRevenue: "The tax of every launched token, the $STONKPAD pool's included, which goes where the token's creator set at launch (creator wallets, buyback and burn of the token, dividends to its holders, liquidity added to its pool), and the platform fee of Genesis launches, which goes to their creator.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.PLATFORM]: "StonkPad's 1% platform fee on every trade.",
    [LABELS.TAX]: "Each token's own tax on buys and sells (0% to 5% per side), set at launch.",
    [LABELS.ANTI_SNIPE]: "Extra fee on buys in a pool's first 20 seconds, falling from 99% to the normal rate.",
  },
  UserFees: {
    [LABELS.PLATFORM]: "StonkPad's 1% platform fee on every trade.",
    [LABELS.TAX]: "Each token's own tax on buys and sells (0% to 5% per side), set at launch.",
    [LABELS.ANTI_SNIPE]: "Extra fee on buys in a pool's first 20 seconds.",
  },
  Revenue: {
    [LABELS.PLATFORM_TO_TEAM]: "The platform fee sent to the team: 70% of it since the StonkPadFeeSplitter (2026-12-21), all of it before.",
    [LABELS.PLATFORM_TO_BUYBACK]: "30% of the platform fee since the StonkPadFeeSplitter (2026-12-21), used to buy back and burn $STONKPAD.",
    [LABELS.ANTI_SNIPE_TO_TEAM]: "Anti-snipe fees, sent to the team's anti-snipe treasury.",
  },
  ProtocolRevenue: {
    [LABELS.PLATFORM_TO_TEAM]: "The platform fee sent to the team: 70% of it since the StonkPadFeeSplitter (2026-12-21), all of it before.",
    [LABELS.ANTI_SNIPE_TO_TEAM]: "Anti-snipe fees, sent to the team's anti-snipe treasury.",
  },
  HoldersRevenue: {
    [LABELS.PLATFORM_TO_BUYBACK]: "30% of the platform fee since the StonkPadFeeSplitter (2026-12-21), used to buy back and burn $STONKPAD.",
  },
  SupplySideRevenue: {
    [LABELS.PLATFORM_TO_CREATORS]: "The platform fee of Genesis launches, paid to the launch's creator until its Genesis period ends.",
    [LABELS.TAX_TO_CREATORS]: "The share of a launched token's tax paid to its creator or the wallets the creator named.",
    [LABELS.TAX_TO_TOKEN_BURN]: "The share of a launched token's tax used to buy back and burn that token.",
    [LABELS.TAX_TO_TOKEN_HOLDERS]: "The share of a launched token's tax paid to that token's holders as dividends.",
    [LABELS.TAX_TO_LIQUIDITY]: "The share of a token's tax added to its own pool as liquidity that can never be removed.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-20", // the factory and the hook were deployed on 2026-12-20; the first launch was the same day
  doublecounted: true, // the pools sit in the Uniswap v4 PoolManager, which dexs/uniswap-v4 also tracks
  methodology,
  breakdownMethodology,
};

export default adapter;
