import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import CoreAddresses from "../helpers/coreAssets.json";
import { addTokensReceived } from "../helpers/token";
import { ethers } from "ethers";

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

const WETH_TRANSFER = 'event Transfer(address indexed from, address indexed to, uint256 value)';

// Base, v3.0 and v2 LPLockerv2: many claims pay Clanker's part into 0xSplits splits instead of a fee wallet, e.g. the
// split 0x3d099bdf… of Bankr-deployed v3.0 tokens (66% to Bankr's Safe 0x5f8da8…, 34% to 0x1eaf444e…; created in tx
// 0x9ad11b1a6fa3e65019ba2ef89877cd66b878deb3ccd6438ced871bea8da2248d; see fees/bankr.ts). Each split below credits 0x1eaf444e… in the
// Splits Warehouse at the same share in every distribution. Counted when a locker pays the split, at Clanker's share; the
// splits' credits and the warehouse's withdrawals to 0x1eaf444e… are not counted again.
const SPLITS_WAREHOUSE = '0x8fb66f38cf86a3d5e8768f8f1754a24a6c661fb8';
const CLANKER_SPLIT_PCT: Record<string, bigint> = {};
for (const [pct, splits] of [
  [34n, [
    '0x3d099bdf43e68eab7910fb9a9033fe20f182dbc9', '0x5c973e8ad14ccf7590fb75456cac83d75fb67697',
    '0xb3213b6789d8be1f7182acd22f3da06f106f7c09', '0x8c5f63621f932d90b52e3b71d665d6b64f84b6d5',
    '0x3a0c6737e6836288b6fdf9cc0220a990d5423dec', '0x6d5acc37dfc2365a7f313e592a15c21e9bf58b1d',
    '0x294cb62348785db1945aebb0535c24417dd306a8', '0x163ffad94b77112611d79361b644e71c536a0e33',
    '0xdff323fc2f8c7a03e2637791e1a381aacd7693d9', '0xc47a6e2e22290debf998efb32a5f94c6a2f6e406',
    '0x9b73eac2f9caaf6d3449a74abee91e239bf7aac6', '0x490f89f8c65a74617b771eb984aa60528a22ca0f',
    '0x6676ee2f5a4faa08a8ed96075253baa442195c84', '0x0783943fa9dbfb116bfe6f79f1ccd5127971e267',
    '0xa11d40f7ba35519b52cce97a48d309d356c69b71', '0xf73aacf31f5edf2e1e6c3bf7c2c0ab1c1c06a07d',
    '0xba2a01a76f8a5318e68902427cff21d937f4022c', '0x010c42e15ff60d45073015dfeefb84229faf2dee',
    '0x29ca98c299a4eb697aaa5a43cf8a6eb9f08e442d', '0xe05279b1e2047e8975b0d8edf658b17b264121d3',
    '0x1738622e19cb2c27c89ba179034b7d6c6c45ec26', '0x30767b1afa01274306d164cb12fb9ff08e683fb1',
    '0x66bce264d32d19e3abda0c2804972e4c20937e6a', '0x17409f36d7bd70f4de374eb65c2add0a2f57f767',
    '0xafdfa19962579d1fb4e1bdaf5cd84062762fc2cb', '0x2769711d2d673f9ad13c0244a3a412c206494813',
    '0x738cbaecc12673172af7d51cdccff8af100132ca', '0xff2d9fbb9e917aed35cc8320ac135876462f8cc5',
    '0xc0275f569b04440df66ae156f611b05a39c89e79',
  ]],
  [50n, [
    '0xa1786a4e9b037f38b55988ce73dc269a901189b4',
  ]],
  [66n, [
    '0x729e46b84eeed1d76ef25345a2a664a00c2177c4', '0x935ce0b6bbe179b45061bd5477a4bba304fc3ffe',
    '0x9132c6cd73cb5b5cfa56541ffd2b3d6f1ea4b334', '0xd47c8f3ddeee0e7530cb824e7deb1260bd6b2fe1',
    '0x3ead7933ff85795507fccf9f199603f60f39175f', '0x16af1e15669d58059c0f7bbc2508613b23ba5486',
    '0x604e732bf5a49b4a9faccf191e46d24ea55ea442', '0xa56cf4c7e28e3dd4bccdab650be714ab5f72ef41',
    '0xbf39e8a1b20d2dee1095b1960a7a3fa8757a37ef', '0x55ff52a9e2e776c17ad043a3fe1424a10f21af47',
    '0x66414059fc1d01fb43389e0c05edc66ec568826d', '0xbb228dd5c681cae6e9c8231741efdc35271511e9',
    '0x3065f3148870a2c92594c9efe8a245b4008ab5b0', '0xe5556f41eb94ead858236aa10fe7058b33d75523',
    '0x5f7cee98175891b4bda45bf6e85bde756867a8cc', '0x039dea15f7848922561736933c5827a3ef9fc24a',
  ]],
] as [bigint, string[]][]) for (const split of splits) CLANKER_SPLIT_PCT[split] = pct;
// 0xSplits V2 pays the caller of distribute the split's distributionIncentive (per 1e6) before the shares apply; these
// splits set 6 in their SplitCreated event, the others 0
const SPLIT_INCENTIVE_PPM: Record<string, bigint> = {};
for (const split of [
  '0x3d099bdf43e68eab7910fb9a9033fe20f182dbc9', '0x294cb62348785db1945aebb0535c24417dd306a8',
  '0x163ffad94b77112611d79361b644e71c536a0e33', '0xdff323fc2f8c7a03e2637791e1a381aacd7693d9',
  '0xc47a6e2e22290debf998efb32a5f94c6a2f6e406', '0x490f89f8c65a74617b771eb984aa60528a22ca0f',
  '0xf73aacf31f5edf2e1e6c3bf7c2c0ab1c1c06a07d', '0x1738622e19cb2c27c89ba179034b7d6c6c45ec26',
  '0x729e46b84eeed1d76ef25345a2a664a00c2177c4', '0xe5556f41eb94ead858236aa10fe7058b33d75523',
]) SPLIT_INCENTIVE_PPM[split] = 6n;
// the lockers that pay those splits: v3.0, v2, and the locker 0x17bf1139… that pays split 0xa1786a4e…
const SPLIT_PAYERS = new Set(['0x5ec4f99f342038c67a312a166ff56e6d70383d86', '0x618a9840691334ee8d24445a4ada4284bf42417d', '0x17bf113943cad1b62ca4b1bd51d6493fe07ee3c0']);

const CHAIN_CONFIG: Record<string, { feeWallets?: string[]; tokens?: string[]; v4PoolManager?: string; taxHook?: string; start: string }> = {
  [CHAIN.BASE]: {
    feeWallets: [
      '0xE85A59c628F7d27878ACeB4bf3b35733630083a9', // clanker_factory
      '0x0E3842123F5823511A406cF4795cF3f06182E58F', // legacy_fee_recipient_v2
      '0x1eaf444ebdf6495c57ad52a04c61521bbf564ace', // legacy_fee_recipient
      '0x04F6ef12a8B6c2346C8505eE4Cff71C43D2dd825', // v0_fee_recipient
    ],
    tokens: [CoreAddresses.base.WETH],
    // the v4 protocol fee reaches the fee wallets from the Uniswap v4 PoolManager; the other senders are older LP
    // lockers (v0/v1 per-token, v2, v3.0, v3.1) and the CLANKER/WETH pool collecting Clanker's own position
    v4PoolManager: '0x498581fF718922c3f8e6A244956aF099B2652b2b',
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
  const { feeWallets, tokens, v4PoolManager, taxHook } = CHAIN_CONFIG[options.chain];

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  if (feeWallets && tokens) {
    const rawRevenue = await addTokensReceived({
      options,
      targets: feeWallets,
      tokens,
      fromAddressFilter: v4PoolManager,
    });

    // Clanker adds 20% of the creator fee on top (e.g. 1% creator + 0.2% protocol = 1.2% total).
    // https://clanker.world/docs/general/creator-rewards-and-fees
    dailyFees.addBalances(rawRevenue.clone(6), "Swap Fees");
    dailyRevenue.addBalances(rawRevenue, "Swap Fees To Protocol");
    dailySupplySideRevenue.addBalances(rawRevenue.clone(5), "Swap Fees To Creators");
  }

  if (feeWallets && tokens && v4PoolManager) {
    // Older lockers split each claim between Clanker and the creator at their own rates (v3.1 pays Clanker 20%, the
    // v0/v1 per-token lockers 60% or 50%), and the CLANKER/WETH pool 0xc1a6fbed… also collects Clanker's own position
    // straight to 0x1eaf444e… (100% Clanker, no creator part), so the x6 above does not apply. A claim's fee is the WETH the sender pays
    // out in that transaction; what reaches the fee wallets is Clanker's, and so is Clanker's share of what a locker
    // pays one of the splits above; the rest goes to creators. Payments to another sender paying the fee wallets in the same
    // transaction (a pool collecting into a locker) are counted once, at that sender. Zero-value transfers (address
    // poisoning) are not claims, WETH the CLANKER/WETH pool pays the buyback executor in the same transaction is the
    // executor's swap, and payouts of the splits or the Splits Warehouse are not claims (a split is counted when the
    // locker pays it).
    const isFeeWallet = new Set(feeWallets.map(a => a.toLowerCase()));
    const receipts = (await options.getLogs({
      targets: tokens, eventAbi: WETH_TRANSFER, onlyArgs: false,
      topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', null as any, [...feeWallets, ...Object.keys(CLANKER_SPLIT_PCT)].map(a => ethers.zeroPadValue(a, 32)) as any],
    })).filter((log: any) => {
      const from = log.args.from.toLowerCase();
      if (log.args.value === 0n || from === v4PoolManager.toLowerCase() || from === SPLITS_WAREHOUSE || CLANKER_SPLIT_PCT[from] || isFeeWallet.has(from)) return false;
      return isFeeWallet.has(log.args.to.toLowerCase()) || SPLIT_PAYERS.has(from);
    });
    const sendersInTx: Record<string, Set<string>> = {};
    for (const log of receipts) {
      (sendersInTx[log.transactionHash] ??= new Set()).add(log.args.from.toLowerCase());
    }
    const senders = [...new Set(receipts.map((log: any) => log.args.from.toLowerCase()))];
    if (senders.length) {
      const payouts = await options.getLogs({
        targets: tokens, eventAbi: WETH_TRANSFER, onlyArgs: false,
        topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', senders.map(a => ethers.zeroPadValue(a, 32)) as any],
      });
      for (const log of payouts) {
        const from = log.args.from.toLowerCase();
        const to = log.args.to.toLowerCase();
        const claimSenders = sendersInTx[log.transactionHash];
        if (!claimSenders?.has(from) || claimSenders.has(to) || to === BUY_BACK_EXECUTOR) continue;
        dailyFees.add(log.address, log.args.value, "Swap Fees");
        const toClanker = isFeeWallet.has(to) ? log.args.value : CLANKER_SPLIT_PCT[to] ? log.args.value * (1_000_000n - (SPLIT_INCENTIVE_PPM[to] ?? 0n)) * CLANKER_SPLIT_PCT[to] / 100_000_000n : 0n;
        if (toClanker > 0n) dailyRevenue.add(log.address, toClanker, "Swap Fees To Protocol");
        if (log.args.value > toClanker) dailySupplySideRevenue.add(log.address, log.args.value - toClanker, "Swap Fees To Creators");
      }
    }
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
  Fees: "Total swap fees paid by traders in Clanker-deployed Uniswap v4 pools (creator fee + Clanker's 20% of creator fee). On Base, fees of pre-v4 Clanker pools are counted when WETH reaches a Clanker fee wallet from a sender other than the Uniswap v4 PoolManager, or reaches a 0xSplits split that pays Clanker from an LP locker: all WETH that sender pays out in that transaction. The sender is an LP locker paying out a claim, or the CLANKER/WETH pool collecting the fees of Clanker's own position straight to a fee wallet. On Base, BNB Chain, Monad and Elysium (Clanker v5), the buy and sell tax paid on every swap in a launch's pool, including the anti-snipe surcharge of its first seconds of trading; the part of the tax that is burned in the launched token is excluded.",
  Revenue: "Clanker protocol's cut: 20% of the creator LP fee charged on top of each swap. On Base, for pre-v4 pools, the part of each LP locker claim paid to a Clanker fee wallet, all of what the CLANKER/WETH pool pays a fee wallet when it collects Clanker's own position, and Clanker's share (34%, 50% or 66%, fixed per split) of what a locker pays into a 0xSplits split that pays Clanker, counted when the locker pays the split, not when the split credits Clanker or Clanker withdraws from the Splits Warehouse. On Base, BNB Chain, Monad and Elysium (Clanker v5), the protocol's share of each swap's tax (10% of the tax, at least 0.5% and at most 1% of the trade), the anti-snipe surcharge, and dividend shares redirected to Clanker while no holder qualifies.",
  ProtocolRevenue: "Clanker protocol's cut of swap fees (on Base, BNB Chain, Monad and Elysium also the anti-snipe surcharge and redirected dividend shares), minus the amount spent buying back CLANKER (negative when a buyback exceeds the period's revenue).",
  HoldersRevenue: "CLANKER tokens bought on the market with protocol revenue and sent to the buyback wallets.",
  SupplySideRevenue: "Token creator's LP rewards, claimable from the initial single-sided Uniswap v4 position. On Base, also the part of each pre-v4 locker claim paid to the creator and interface (none when the CLANKER/WETH pool collects Clanker's own position), including the other recipients' share of a locker's payments into a split that pays Clanker. On Base, BNB Chain, Monad and Elysium (Clanker v5), the creators' and integrators' shares of each swap's tax and the dividend share paid to holders of the launched token.",
};

const breakdownMethodology = {
  Fees: {
    "Swap Fees": "Total trading fees accrued in Clanker-deployed Uniswap v4 pools. On Base, for pre-v4 pools, all WETH an LP locker pays out in a claim that reaches a Clanker fee wallet or a 0xSplits split that pays Clanker, and the WETH the CLANKER/WETH pool pays straight to a fee wallet when it collects Clanker's own position. On Base, BNB Chain, Monad and Elysium, the Clanker v5 tax on each swap in the pool's quote currency, from the hook's credit events.",
    "Anti-Snipe Fees": "Surcharge on top of the normal Clanker v5 tax on swaps in the first 20 seconds of a launch's trading (Base, BNB Chain, Monad and Elysium).",
  },
  Revenue: {
    "Swap Fees To Protocol": "Clanker protocol's 20% cut of LP fees, tracked via WETH (WBNB and USDT on BNB Chain, WMON and HST on Monad) received by Clanker fee wallets; for pre-v4 pools on Base, the part of each LP locker claim paid to those wallets and all of what the CLANKER/WETH pool pays them when it collects Clanker's own position, plus Clanker's share of a locker's payments into a 0xSplits split that pays Clanker. On Base, BNB Chain, Monad and Elysium, the protocol's share of the Clanker v5 tax plus dividend shares redirected to the protocol (ProtocolFeeCredited and DividendTaxRedirected events).",
    "Anti-Snipe Fees To Protocol": "All Clanker v5 anti-snipe surcharges, credited to Clanker's protocol fee recipient (Base, BNB Chain, Monad and Elysium).",
  },
  ProtocolRevenue: {
    "Swap Fees To Protocol": "Clanker protocol's 20% cut of LP fees, tracked via WETH (WBNB and USDT on BNB Chain, WMON and HST on Monad) received by Clanker fee wallets; for pre-v4 pools on Base, the part of each LP locker claim paid to those wallets and all of what the CLANKER/WETH pool pays them when it collects Clanker's own position, plus Clanker's share of a locker's payments into a 0xSplits split that pays Clanker. On Base, BNB Chain, Monad and Elysium, the protocol's share of the Clanker v5 tax plus dividend shares redirected to the protocol (ProtocolFeeCredited and DividendTaxRedirected events).",
    "Anti-Snipe Fees To Protocol": "All Clanker v5 anti-snipe surcharges, credited to Clanker's protocol fee recipient (Base, BNB Chain, Monad and Elysium).",
  },
  HoldersRevenue: {
    "Token Buy Back": "CLANKER tokens bought back and sent to the buyback wallet (a Safe from 2026-04-02).",
  },
  SupplySideRevenue: {
    "Swap Fees To Creators": "Token creator's LP rewards, claimable from the initial single-sided Uniswap v4 position. On Base, also the part of each pre-v4 locker claim paid to the creator and interface (none when the CLANKER/WETH pool collects Clanker's own position), including the other recipients' share of a locker's payments into a split that pays Clanker. On Base, BNB Chain, Monad and Elysium, the creator reward slots' share of the Clanker v5 tax (CreatorTaxCredited events).",
    "Swap Fees To Holder Dividends": "The dividend share of the Clanker v5 tax, paid through each launch's dividend contract to holders of that launched token, not CLANKER (Base, BNB Chain, Monad and Elysium).",
    "Swap Fees To Integrators": "The integrator share of the Clanker v5 tax, credited to the integrator's fee recipient (IntegratorTaxCredited events, Base, BNB Chain, Monad and Elysium).",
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
