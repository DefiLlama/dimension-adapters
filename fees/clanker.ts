import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import CoreAddresses from "../helpers/coreAssets.json";
import { addTokensReceived } from "../helpers/token";

const BUY_BACK_WALLETS = ['0x8d4ab2a3e89eadfdc729204adf863a0bfc7746f6'];
const BUY_BACK_TOKEN = '0x1bc0c42215582d5a085795f4badbac3ff36d1bcb';
// from block 44190560 (2026-04-02) the buyback executor sends the CLANKER it buys to this Safe instead of the
// wallet above; only transfers from the executor are counted, buys stopped after 2026-04-21
// first one: https://basescan.org/tx/0x3c3fc41fd301d6ca35b9c917f9de602036e612f280586c08b06d5ddc4448961e
const BUY_BACK_EXECUTOR = '0xfc535ead4104177b70bf235d67ab436d99788e04';
const BUY_BACK_SAFE = '0x0c793f24556b5a903ccf14fe41f220c0b6a46c8e';


const PROTOCOL_FEE_CREDITED = 'event ProtocolFeeCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)';
const ANTI_SNIPE_FEE_CREDITED = 'event AntiSnipeFeeCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)';
const DIVIDEND_TAX_REDIRECTED = 'event DividendTaxRedirected(bytes32 indexed poolId, address indexed recipient, address indexed currency, uint256 amount)';
const CREATOR_TAX_CREDITED = 'event CreatorTaxCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)';
const DIVIDEND_TAX_CREDITED = 'event DividendTaxCredited(bytes32 indexed poolId, address indexed dividend, address currency, uint256 amount)';
const INTEGRATOR_TAX_CREDITED = 'event IntegratorTaxCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)';

const CHAIN_CONFIG: Record<string, { feeWallets?: string[]; tokens?: string[]; taxHook?: string; start: string }> = {
  [CHAIN.BASE]: {
    feeWallets: [
      '0xE85A59c628F7d27878ACeB4bf3b35733630083a9', // clanker_factory
      '0x0E3842123F5823511A406cF4795cF3f06182E58F', // legacy_fee_recipient_v2
      '0x1eaf444ebdf6495c57ad52a04c61521bbf564ace', // legacy_fee_recipient
      '0x04F6ef12a8B6c2346C8505eE4Cff71C43D2dd825', // v0_fee_recipient
    ],
    tokens: [CoreAddresses.base.WETH],
    // Clanker v5 hook, deployed 2026-10-31 at block 53331368
    taxHook: '0x5E320eA6278107968C119942E57d876c5F922AcC',
    start: "2024-11-08",
  },
  [CHAIN.ARBITRUM]: {
    feeWallets: ['0xEb9D2A726Edffc887a574dC7f46b3a3638E8E44f'],
    tokens: [CoreAddresses.arbitrum.WETH],
    start: "2025-07-10",
  },
  [CHAIN.UNICHAIN]: {
    feeWallets: ['0xE85A59c628F7d27878ACeB4bf3b35733630083a9'],
    tokens: [CoreAddresses.unichain.WETH],
    start: "2025-07-11",
  },
  [CHAIN.ETHEREUM]: {
    feeWallets: ['0x6C8599779B03B00AAaE63C6378830919Abb75473'],
    tokens: [CoreAddresses.ethereum.WETH],
    start: "2025-10-07",
  },
  [CHAIN.MONAD]: {
    // v4.1.0 Clanker factory; the PoolManager pays it the v4 hook's protocol fee in each pool's quote token,
    // WMON or HST (HYPERSTITIONS, the quote token of some launches); no WETH has reached it
    feeWallets: ['0xF9a0C289Eab6B571c6247094a853810987E5B26D'],
    tokens: [CoreAddresses.monad.WETH, CoreAddresses.monad.WMON, '0x97401d48A80B15bC7291599e24B590Eedcd7cE37'],
    // Clanker v5 hook, deployed 2026-11-05 at block 119585470
    taxHook: '0x58E0cE0ba45002DFF608e2f04C0B88075eD4aAcC',
    start: "2025-10-20",
  },
  [CHAIN.ROBINHOOD]: {
    // the Clanker factory itself, same role the clanker_factory entry plays on
    // base and unichain. Deployed 2026-07-08 at block 4570632.
    feeWallets: ['0xD3f2cC1731b7Fd17f28798835C2E02f0a1839A94'],
    tokens: [CoreAddresses.robinhood.WETH],
    // Clanker v5 hook, deployed 2026-11-05 at block 106650212
    taxHook: '0x565189a6780D1a50FC1792F64db8e4881119AaCC',
    start: "2026-07-08",
  },
  [CHAIN.BSC]: {
    // v4 Clanker factory, first activity 2026-02-20 at block 82367470; the v4 hooks pay the protocol fee in WBNB or USDT
    feeWallets: ['0xea30438E0B5f99096cB05A8Da63be55A6A298F6a'],
    tokens: [CoreAddresses.bsc.WBNB, CoreAddresses.bsc.USDT],
    // Clanker v5 hook, deployed 2026-11-05 at block 131799151
    taxHook: '0xA8F0c64D5E5CF05379c13263EbdD03e8A835EACC',
    start: "2026-02-20",
  },
  [CHAIN.ELYSIUM]: {
    taxHook: '0x3eA9581a32a396F69b177B65b91149Cf887BEACC',
    start: "2026-11-06",
  },
};

const fetch = async (options: FetchOptions) => {
  const { feeWallets, tokens, taxHook } = CHAIN_CONFIG[options.chain];

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  if (feeWallets && tokens) {
    const rawRevenue = await addTokensReceived({
      options,
      targets: feeWallets,
      tokens,
    });

    // Clanker adds 20% of the creator fee on top (e.g. 1% creator + 0.2% protocol = 1.2% total).
    // https://clanker.world/docs/general/creator-rewards-and-fees
    dailyFees.addBalances(rawRevenue.clone(6), "Swap Fees");
    dailyRevenue.addBalances(rawRevenue, "Swap Fees To Protocol");
    dailySupplySideRevenue.addBalances(rawRevenue.clone(5), "Swap Fees To Creators");
  }

  if (taxHook) {
    const credited = async (eventAbi: string) => options.getLogs({ target: taxHook, eventAbi });
    for (const log of await credited(PROTOCOL_FEE_CREDITED)) {
      dailyFees.add(log.currency, log.amount, "Swap Fees");
      dailyRevenue.add(log.currency, log.amount, "Swap Fees To Protocol");
    }
    for (const log of await credited(DIVIDEND_TAX_REDIRECTED)) {
      dailyFees.add(log.currency, log.amount, "Swap Fees");
      dailyRevenue.add(log.currency, log.amount, "Swap Fees To Protocol");
    }
    for (const log of await credited(ANTI_SNIPE_FEE_CREDITED)) {
      dailyFees.add(log.currency, log.amount, "Anti-Snipe Fees");
      dailyRevenue.add(log.currency, log.amount, "Anti-Snipe Fees To Protocol");
    }
    for (const log of await credited(CREATOR_TAX_CREDITED)) {
      dailyFees.add(log.currency, log.amount, "Swap Fees");
      dailySupplySideRevenue.add(log.currency, log.amount, "Swap Fees To Creators");
    }
    for (const log of await credited(DIVIDEND_TAX_CREDITED)) {
      dailyFees.add(log.currency, log.amount, "Swap Fees");
      dailySupplySideRevenue.add(log.currency, log.amount, "Swap Fees To Holder Dividends");
    }
    for (const log of await credited(INTEGRATOR_TAX_CREDITED)) {
      dailyFees.add(log.currency, log.amount, "Swap Fees");
      dailySupplySideRevenue.add(log.currency, log.amount, "Swap Fees To Integrators");
    }
  }

  if (options.chain === CHAIN.BASE) {
    const rawBuybacks = await addTokensReceived({
      options,
      targets: BUY_BACK_WALLETS,
      tokens: [BUY_BACK_TOKEN],
    });
    await addTokensReceived({
      options,
      balances: rawBuybacks,
      target: BUY_BACK_SAFE,
      fromAddressFilter: BUY_BACK_EXECUTOR,
      tokens: [BUY_BACK_TOKEN],
    });
    dailyHoldersRevenue.addBalances(rawBuybacks, "Token Buy Back");
  }

  // buybacks are paid out of protocol revenue, so ProtocolRevenue = Revenue - HoldersRevenue
  const dailyProtocolRevenue = dailyRevenue.clone();
  dailyProtocolRevenue.subtract(dailyHoldersRevenue, "Swap Fees To Protocol");

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailySupplySideRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "Total swap fees paid by traders in Clanker-deployed Uniswap v4 pools (creator fee + Clanker's 20% of creator fee). On Base, BNB Chain, Monad, Robinhood Chain and Elysium (Clanker v5), the buy and sell tax paid on every swap in a launch's pool, including the anti-snipe surcharge of its first seconds of trading; the part of the tax that is burned in the launched token is excluded.",
  Revenue: "Clanker protocol's cut: 20% of the creator LP fee charged on top of each swap. On Base, BNB Chain, Monad, Robinhood Chain and Elysium (Clanker v5), the protocol's share of each swap's tax (10% of the tax, at least 0.5% and at most 1% of the trade), the anti-snipe surcharge, and dividend shares redirected to Clanker while no holder qualifies.",
  ProtocolRevenue: "Clanker protocol's cut of swap fees (on Base, BNB Chain, Monad, Robinhood Chain and Elysium also the anti-snipe surcharge and redirected dividend shares), minus the amount spent buying back CLANKER (negative when a buyback exceeds the period's revenue).",
  HoldersRevenue: "CLANKER tokens bought on the market with protocol revenue and sent to the buyback wallets.",
  SupplySideRevenue: "Token creator's LP rewards, claimable from the initial single-sided Uniswap v4 position. On Base, BNB Chain, Monad, Robinhood Chain and Elysium (Clanker v5), the creators' and integrators' shares of each swap's tax and the dividend share paid to holders of the launched token.",
};

const breakdownMethodology = {
  Fees: {
    "Swap Fees": "Total trading fees accrued in Clanker-deployed Uniswap v4 pools. On Base, BNB Chain, Monad, Robinhood Chain and Elysium, the Clanker v5 tax on each swap in the pool's quote currency, from the hook's credit events.",
    "Anti-Snipe Fees": "Surcharge on top of the normal Clanker v5 tax on swaps in the first 20 seconds of a launch's trading (Base, BNB Chain, Monad, Robinhood Chain and Elysium).",
  },
  Revenue: {
    "Swap Fees To Protocol": "Clanker protocol's 20% cut of LP fees, tracked via WETH (WBNB and USDT on BNB Chain, WMON and HST on Monad) received by Clanker fee wallets. On Base, BNB Chain, Monad, Robinhood Chain and Elysium, the protocol's share of the Clanker v5 tax plus dividend shares redirected to the protocol (ProtocolFeeCredited and DividendTaxRedirected events).",
    "Anti-Snipe Fees To Protocol": "All Clanker v5 anti-snipe surcharges, credited to Clanker's protocol fee recipient (Base, BNB Chain, Monad, Robinhood Chain and Elysium).",
  },
  ProtocolRevenue: {
    "Swap Fees To Protocol": "Clanker protocol's 20% cut of LP fees, tracked via WETH (WBNB and USDT on BNB Chain, WMON and HST on Monad) received by Clanker fee wallets. On Base, BNB Chain, Monad, Robinhood Chain and Elysium, the protocol's share of the Clanker v5 tax plus dividend shares redirected to the protocol (ProtocolFeeCredited and DividendTaxRedirected events).",
    "Anti-Snipe Fees To Protocol": "All Clanker v5 anti-snipe surcharges, credited to Clanker's protocol fee recipient (Base, BNB Chain, Monad, Robinhood Chain and Elysium).",
  },
  HoldersRevenue: {
    "Token Buy Back": "CLANKER tokens bought back and sent to the buyback wallet (a Safe from 2026-04-02).",
  },
  SupplySideRevenue: {
    "Swap Fees To Creators": "Token creator's LP rewards, claimable from the initial single-sided Uniswap v4 position. On Base, BNB Chain, Monad, Robinhood Chain and Elysium, the creator reward slots' share of the Clanker v5 tax (CreatorTaxCredited events).",
    "Swap Fees To Holder Dividends": "The dividend share of the Clanker v5 tax, paid through each launch's dividend contract to holders of that launched token, not CLANKER (Base, BNB Chain, Monad, Robinhood Chain and Elysium).",
    "Swap Fees To Integrators": "The integrator share of the Clanker v5 tax, credited to the integrator's fee recipient (IntegratorTaxCredited events, Base, BNB Chain, Monad, Robinhood Chain and Elysium).",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // CLANKER buybacks spend revenue accrued earlier, so ProtocolRevenue goes negative when a buyback exceeds the period's revenue (e.g. 2025-10-26)
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
  fetch,
  chains: Object.entries(CHAIN_CONFIG).map(([chain, config]) => [chain, { start: config.start }]),
};

export default adapter;
