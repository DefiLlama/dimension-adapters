import { exportHIP3DeployerAdapter, exportValidatorStakingAdapter, type BuilderAddressConfig } from "../helpers/hyperliquid";
import { exportBuilderAdapterV2, type HyperliquidBuilderMarketV2 } from "../helpers/hyperliquid-v2";
import { createFactoryExports } from "./registry";

interface BuilderConfig {
  addresses: BuilderAddressConfig[];
  start?: string;
  deadFrom?: string;
  methodology?: any;
  extraReturnFields?: Record<string, any>;
  breakdownFees?: boolean; // add breakdown fees labels
  market?: HyperliquidBuilderMarketV2; // perps when omitted, see builderMarketListings for the other markets
  revenueToHolders?: boolean; // all builder-code fees go to the protocol's token holders
  note?: string; // shown when running the adapter test
}

// this config is used for both superx and superX
// superX and superx are same, there are two listing here because of server listing superX for derivatives and superx for fees
const superxConfig: BuilderConfig = {
  addresses: ["0x4ecd58def11dc3cadf7deb09f27da69d5475acb3"],
  start: "2025-04-15",
  methodology: {
    Fees: "builder code revenue from Hyperliquid Perps Trades.",
    Revenue: "builder code revenue from Hyperliquid Perps Trades.",
    ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
  },
};

// Builder adapter configs (single source of truth for both dexs and fees
// surfaces). Previously split into `builderConfigs` (dexs) and
// `builderFeesConfigs` (fees) with overlapping entries, merged here so each
// builder is configured once and surfaces through the default `hyperliquid`
// factory export. The DefiLlama dimension framework picks the appropriate
// fields (volume vs fees) based on each protocol's metadata adapter type.
const builderConfigs: Record<string, BuilderConfig> = {
  stryx: {
    // https://stryx.xyz; Hyperliquid referral state identifies this builder as STRYX.
    addresses: ["0x60bce92a6f6685a8e7cc721ed025c7b848dd52c2"],
    // Earliest verified public archive, not an assertion that earlier activity is zero.
    start: "2026-03-05",
    market: "perps",
    methodology: {
      Volume: "Executed notional of perpetual fills carrying the Stryx Hyperliquid builder code, including HIP-3 perps. Uses the shared builder factory convention; excludes spot, outcome markets, deposits and unfilled orders.",
      Fees: "Builder-code fees reported for the Stryx builder address by the Hyperliquid indexer. Excludes Hyperliquid base trading fees and referral reward claims; no fixed fee rate is applied to volume.",
    },
    // Do not inherit the helper's assumption that the builder retains all fees.
    // Stryx shares fees with sub-builders; net attribution requires indexer verification.
    extraReturnFields: { dailyRevenue: undefined, dailyProtocolRevenue: undefined },
    note: "Revenue is not reported until sub-builder allocation is verified. The earliest verified public archive is 2026-03-05; earlier coverage requires indexer confirmation.",
  },
  "gte-perps": {
    // GTE's production app bootstraps this builder address at https://app.gte.xyz/portfolio.
    addresses: ["0x09db8a3500c63c4792c171b6b15eb8635e3638f1"],
    // First verified day with fills in Hyperliquid's daily builder archive.
    start: "2026-09-12",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual fills tagged with GTE's builder code, including HIP-3 markets. Excludes Atlas perps, spot swaps, and fills without the builder code.",
    },
  },
  "coinbase-wallet-perps": {
    // Coinbase Wallet (https://www.coinbase.com/wallet) in-app perps trading on Hyperliquid. Orders carry this builder
    // code; users approve a 0.085% builder fee to it.
    // Verifiable: the address's Hyperliquid `referral` state holds the referral code CBWALLET (and builderRewards), and
    // it is the same fee wallet fees/coinbase-wallet.ts tracks for Coinbase Wallet's EVM swap fees from 2025-10-16.
    addresses: ["0x5aafc1f252d544f744d17a4e734afd6efc47ede4"],
    // start = earliest date with a file at https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4;
    // Hyperliquid publishes one per builder per day that had trades with its code (missing days return 403)
    start: "2026-07-31",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through Coinbase Wallet with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Coinbase Wallet; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through Coinbase Wallet, all kept by Coinbase.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through Coinbase Wallet, all kept by Coinbase.",
    },
    breakdownFees: true,
  },
  "pocket-universe-perps": {
    // Pocket Universe / Kerberus (https://www.pocketuniverse.app) trading on Hyperliquid perps and spot; its Lighter
    // trading is listed as pocket-universe-lighter. Users approve up to a 1% builder fee (spot), perp orders carry 0.1%.
    // Verifiable: the builder field of its orders; this address is also the Pocket Universe / Kerberus CoW Swap
    // partner fee recipient tracked in fees/pocket-universe.ts.
    addresses: ["0x9c87bb379d5ff2fcbf2f83e619f9fccb95a40ad9"],
    // start = earliest date with a file at https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4;
    // Hyperliquid publishes one per builder per day that had trades with its code (missing days return 403)
    start: "2026-08-05",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through Pocket Universe with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Pocket Universe; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through Pocket Universe, all kept by Pocket Universe.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through Pocket Universe, all kept by Pocket Universe.",
    },
    breakdownFees: true,
  },
  "easyperp": {
    // EasyPerp (https://trade.easyperp.app, https://x.com/easyperp), a perpetual futures trading interface.
    // Users approve a 0.04% builder fee to this address; orders placed from the EasyPerp app carry this builder
    // code on top of the venue's own trading fees.
    // Verifiable: the builder field of orders placed through the app; the address's `referral` state
    // (builderRewards). The address is the public VITE_BUILDER_ADDRESS in the app's production bundle.
    addresses: ["0xd552762ced07ecc9c4027d5ece026d63f6ce0f78"],
    // first day with fills carrying the code (stats-data builder_fills)
    start: "2026-11-14",
    methodology: {
      Volume: "Notional volume of perpetual trades placed through EasyPerp with its builder code.",
      Fees: "Builder code fees paid by users on perpetual trades placed through EasyPerp; excludes the venue's own trading fees.",
      Revenue: "Builder code fees on perpetual trades placed through EasyPerp, all kept by EasyPerp.",
      ProtocolRevenue: "Builder code fees on perpetual trades placed through EasyPerp, all kept by EasyPerp.",
    },
  },
  "perpslap": {
    // PerpSlap (https://perpslap.eth.limo), a Hyperliquid perpetuals trading interface.
    // The updated client requests a 0.01% builder fee; earlier versions requested 0.05%.
    // Verifiable: the public app configuration and the builder field on Hyperliquid fills.
    addresses: ["0xe7cc5aeb5d88913305fccb9ada23b355e5dc882d"],
    // Earliest confirmed daily builder_fills archive: 2026-11-20.
    start: "2026-11-20",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through PerpSlap with its builder code.",
      Fees: "Actual builder fees paid on perpetual trades attributed to PerpSlap. The updated client requests 0.01% per fill, previously 0.05%. Hyperliquid's own trading fees are excluded.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through PerpSlap, all kept by PerpSlap.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through PerpSlap, all kept by PerpSlap.",
    },
    breakdownFees: true,
  },
  "atlasx-perps": {
    // ATLASX (https://atlx.ai, https://x.com/atlasx_ai), a non-custodial iOS and web trading app for Hyperliquid perps.
    // Its Hyperliquid perp orders carry this builder code with a 0.05% fee on top of Hyperliquid's own fees
    // (perps only; no spot or outcome builder fee).
    // Verifiable: the builder field of ATLASX orders; the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0x83018fdfc5c25453611a9f5e3389a9735030629c"],
    // first day with fills carrying the production builder code
    start: "2026-09-05",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through ATLASX with its builder code.",
      Fees: "0.05% builder code fee paid by users on Hyperliquid perpetual trades placed through ATLASX; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through ATLASX, all kept by ATLASX.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through ATLASX, all kept by ATLASX.",
    },
  },
  "hyperpodium-perps": {
    // HyperPodium (https://hyperpodium.xyz), a non-custodial web interface and trading terminal for Hyperliquid.
    // Rates (https://hyperpodium.xyz/docs/fees): 0.05% builder fee on perps (HIP-3 included) and spot sells, 0.056% on
    // HIP-4 outcomes, 10% less for referred traders during their first 6 months; TWAP orders carry no builder fee.
    // Verifiable: the address is published as HyperPodium's builder address at https://hyperpodium.xyz/your-money, and its
    // Hyperliquid `referral` state holds the app's referral code POD.
    addresses: ["0x3cc215ae88e6f1ddf89fab3337af5a091fce4596"],
    // first day with a file at https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4
    // (the app went live on 2026-12-10; 2026-12-10 to 2026-12-14 return 403)
    start: "2026-12-15",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through HyperPodium with its builder code; TWAP orders carry no builder code and are excluded.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through HyperPodium (0.05%, 0.045% for referred traders in their first 6 months); excludes Hyperliquid's own trading fees.",
    },
    // HyperPodium passes part of its builder fee to the trader's referrer (25%, up to 50% for approved affiliates) and to
    // the creator whose card opened the trade (30%) as Hyperliquid sub-builders on the order; the public builder_fills
    // archive does not show that split, so the helper's "all kept by the builder" revenue is not inherited.
    extraReturnFields: { dailyRevenue: undefined, dailyProtocolRevenue: undefined },
    note: "Revenue is not reported until the sub-builder (referrer and creator) allocation of HyperPodium's builder fee is verified.",
  },
  "lockin-perps": {
    // lockin (https://lockin.cash, https://x.com/tradeonlockin) charges a 0.1% builder fee on perps; the builder is also its EVM fee wallet
    addresses: ["0xe1ba8be268f91c011040ac2b44efc9201a52d988"],
    start: "2026-10-23",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through lockin with its builder code.",
      Fees: "0.1% builder code fee paid by users on Hyperliquid perpetual trades placed through lockin; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through lockin, all kept by lockin.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through lockin, all kept by lockin.",
    },
    breakdownFees: true,
  },
  "liqwall": {
    // Liqwall (https://liqwall.com, https://x.com/liqwall), a crypto trading terminal (https://liqwall.com/chart) with
    // liquidation maps, order-book walls and Hyperliquid whale positions. Users who connect a Hyperliquid wallet approve
    // a 0.01% builder fee to this address; orders placed from the terminal and by its trading bots carry this builder code
    // on top of Hyperliquid's own fees.
    // Verifiable: the builder field of orders placed through the Liqwall terminal; the address's Hyperliquid `referral`
    // state (builderRewards).
    addresses: ["0x3572487bd8f5b8c61c0f5e97111ee6cb9ac5292b"],
    // first day with fills carrying the code
    start: "2026-10-03",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through the Liqwall terminal and its bots with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Liqwall; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through Liqwall, all kept by Liqwall.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through Liqwall, all kept by Liqwall.",
    },
  },
  "stratidex": {
    // StratiDex (https://stratidex.io, https://x.com/StratiDex), a Telegram trading bot (https://t.me/stratidex_bot) for
    // Hyperliquid perps, HIP-3 markets included, with a copy wallet that copies Hyperliquid traders. Its orders carry
    // this builder code on top of Hyperliquid's own fees.
    // Verifiable: the builder field of StratiDex orders; the address's Hyperliquid `referral` state (referrer code
    // STRATIDEXBOT, builderRewards).
    addresses: ["0x9b15e2bf6f85c5a7120a53d92a2166be8dacae96"],
    // first day with fills carrying the code
    start: "2026-10-31",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through the StratiDex Telegram bot with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through StratiDex; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through StratiDex, all kept by StratiDex.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through StratiDex, all kept by StratiDex.",
    },
  },
  "bitso-onchain-perps": {
    // onchain.cc (https://onchain.cc, https://x.com/Onchaincc; formerly Bitso Onchain, onchain.bitso.com redirects to it),
    // Bitso's self-custodial trading terminal. Its Hyperliquid perps (HIP-3 stock, index and commodity markets included)
    // and spot orders carry this builder code. Fees per https://onchain-cc.gitbook.io/onchain-docs: perps pay a 0.05%
    // service fee on top of Hyperliquid's (fills show 0.01% on crypto perps and 0.04% on HIP-3 before the September
    // 2026 restructure); spot sells pay 0.25% maker / 0.35% taker, buys none (listed separately as bitso-onchain-spot).
    // 25-50% of the fee goes back to traders as Colosseum cashback.
    // Verifiable: the address's Hyperliquid `referral` state (referrer code ONCHAINCC, builderRewards).
    addresses: ["0x64c06812904d342367ad155d7a8f3b7c7fb27f5f"],
    // first day with fills carrying the code
    start: "2026-03-16",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through onchain.cc with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through onchain.cc; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees received by onchain.cc's builder account, before the Colosseum cashback it pays back to traders.",
      ProtocolRevenue: "Builder code fees received by onchain.cc's builder account, before the Colosseum cashback it pays back to traders.",
    },
    breakdownFees: true,
  },
  "mojo-perps": {
    // MOJO (https://www.mojo.trade, https://x.com/MojoAI_HQ), an AI trading agent app (iOS and web): users set a plan,
    // approve it, and the agent places the orders on Hyperliquid (crypto perps and HIP-3 stock perps), among other venues.
    // Its Hyperliquid orders carry this builder code: 0.05% on perps (both sides) and 0.05% on spot sells only.
    // Verifiable: the public config at https://api.mojo.trade/api/v1/trading/quote-config?environment=mainnet
    // (hyperliquid.builderAddress, builderFeeTenthsBps); the builder field of MOJO orders; builderRewards of the address.
    addresses: ["0x7e60c68538c967b76381db4f46010ef378977997"],
    // first day with fills carrying the code
    start: "2026-06-27",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through MOJO with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through MOJO; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through MOJO, all kept by MOJO.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through MOJO, all kept by MOJO.",
    },
  },
  "eyed": {
    // EYED (https://eyed.cc, https://x.com/EyedTrade), a trading app for Hyperliquid perps (HIP-3 included) with copy
    // trading and public trader records; sign-in is a Solana wallet. Its Hyperliquid orders carry this builder code on
    // top of Hyperliquid's own fees: 0.015% from 2026-08-27, 0.03% from 2026-09-04, and since 2026-10-07 holders of the
    // $EYED token pay 20-60% less of it (0.024% down to 0.012%). No spot or outcome fills carry the code so far.
    // Verifiable: the builder field (b, f) of EYED orders on the Hyperliquid explorer; the address's Hyperliquid
    // `referral` state (referrer code GHOZ, EYED's former name; builderRewards).
    addresses: ["0x9f069bc939babb43cbe389f88a0c3f5199030faf"],
    // first day with fills carrying the code
    start: "2026-08-27",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through EYED with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through EYED; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees received by EYED's builder account, before the referral commissions it pays out of them.",
      ProtocolRevenue: "Builder code fees received by EYED's builder account, before the referral commissions it pays out of them.",
    },
    breakdownFees: true,
  },
  "afterbell": {
    // Afterbell (https://afterbell.pro, https://x.com/Afterbell_pro), a Hyperliquid trading front-end for stock, index
    // and commodity perps (HIP-3) and crypto perps, each stock perp read against its home exchange's session. Its orders
    // carry this builder code at the rate the trader's tier gives, published at https://afterbell.pro/fees: 0.03%
    // standard, lower by 30-day volume, 0.04% on copied fills, 0.001% on every order until 2026-12-31. Afterbell places
    // no spot or outcome orders.
    // Verifiable: VITE_BUILDER_ADDRESS in the live site bundle; the address's Hyperliquid `referral` state (referrer code
    // AFTERBELL, builderRewards).
    addresses: ["0xda5584eb1dff6ee2ae383b077b4dca9c0df1d4f6"],
    // the first fill carrying the code, 2026-11-03 20:16 UTC, the evening Afterbell opened
    start: "2026-11-03",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Afterbell with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Afterbell; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees received by Afterbell's builder account, before the referral, weekly race and season rewards it pays out of them.",
      ProtocolRevenue: "Builder code fees received by Afterbell's builder account, before the referral, weekly race and season rewards it pays out of them.",
    },
    breakdownFees: true,
  },
  "pumpfun-perps": {
    note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
    // Pump.fun wallet label: https://www.flowscan.xyz/builders/pumpfun
    // Attribution is label-based; official fees: https://pump.fun/docs/fees.
    addresses: ["0x95985ed24b5d1047cd09c380c7d9cb7d6f2c22ae"],
    start: "2026-09-25", // earliest verified builder fill file; includes pre-launch activity
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) carrying the Pump.fun builder code; excludes spot and outcome markets.",
      Fees: "Actual builder-code fees paid on Hyperliquid perpetual trades carrying the Pump.fun builder code; excludes Hyperliquid exchange fees and bridge fees.",
      Revenue: "Builder-code fees received by the Pump.fun builder account, before any subsequent referral or callout reward payouts.",
      ProtocolRevenue: "Builder-code fees received by the Pump.fun builder account, before any subsequent referral or callout reward payouts.",
    },
    breakdownFees: true,
  },
  "proliquid": {
    // Proliquid (https://www.proliquid.xyz, https://x.com/proliquid_xyz), a multi-venue trading terminal (Hyperliquid,
    // RISEx, Lighter, Extended, Binance, Bybit, OKX, BloFin; keys stay on the user's device).
    // Only the Hyperliquid builder code is counted here: perps, HIP-3 included. The builder fee starts at 0.02% and drops to 0.005% at the top volume tier, published
    // at https://www.proliquid.xyz/hyperliquid-builder-fees-compared; CEX venues carry no Proliquid fee.
    // Verifiable: the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0x00000000617c4307d352e8c1720a9f29d01c3d62"],
    // first day with fills in the builder_fills archive for this address
    start: "2025-05-27",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Proliquid, counted from its builder code.",
      Fees: "Hyperliquid builder code fees paid by users on perpetual trades placed through Proliquid; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees collected by Proliquid.",
      ProtocolRevenue: "Builder code fees collected by Proliquid.",
    },
    breakdownFees: true,
  },
  "rxn": {
    // RXN (https://rxn.gg, https://x.com/rxn_gg), a Hyperliquid trading terminal: perps (HIP-3 included) and, since
    // 2026-11-02, HIP-4 outcome markets (listed separately as rxn-outcome). Orders RXN places carry this builder code
    // while Hyperliquid pays the builder: 0.02% on crypto and standard perps, 0.005% on HIP-3 markets in growth mode,
    // and 0 on post-only orders placed by hand, which still carry the code (f = 0) so their volume is attributed; the
    // post-only orders of RXN's chase and scale pay 0.01% (f = 10), or the market's lower rate. On outcome markets the
    // builder is paid only on sales (0.02%), as on spot; buys carry the code at no builder fee.
    // TWAP orders, trailing stops and the deposit window's spot sale carry no builder field and are not counted; a close
    // refused because of the builder is sent again without it. Traders approve a 0.05% ceiling once; the order ticket
    // shows the rate before each order.
    // Verifiable: each order's action on the Hyperliquid explorer (builder b, f); https://rxn.gg/api/trading?op=config
    // (builder.address) while trading is open; the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0x4480dcf81d177a4295b4ff32393ebeda35bb02e2"],
    // RXN's first day: the team's check fills from 08:37 UTC (team-only preview), trading open on rxn.gg from 08:51 UTC.
    // Earlier fills of this address came from Ryntra's previous terminal, trade.ryntra.io (same team, offline since
    // 2026-10-28), and are not RXN's
    start: "2026-11-01",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through RXN with its builder code; post-only orders placed by hand carry the code at no fee and are included, TWAP orders and trailing stops carry none and are not.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through RXN; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees paid on trades placed through RXN, all kept by RXN.",
      ProtocolRevenue: "Builder code fees paid on trades placed through RXN, all paid to RXN's builder account.",
    },
    breakdownFees: true,
  },
  "blackboard": {
    // Blackboard (https://blackboard.fi), a web trading terminal with embedded wallets for Hyperliquid perps (it also
    // trades Aster, Polymarket and others; only the Hyperliquid builder code is counted here). Every Hyperliquid order it
    // places carries this builder code; the fee is a share of filled notional that varies by the user's volume tier
    // (0.025% on most current fills).
    // Verifiable: the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0x6c7b618ec300ffe98cd63bf96a00e5088c724f58"],
    // first day with fills in the builder_fills archive for this address
    start: "2026-04-29",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Blackboard, counted from its builder code.",
      Fees: "Hyperliquid builder code fees paid by users on perpetual trades placed through Blackboard; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees received by Blackboard, before any referral or partner rebates.",
      ProtocolRevenue: "Builder code fees received by Blackboard, before any referral or partner rebates.",
    },
    breakdownFees: true,
  },
  "sparkling-perps": {
    // Sparkling (https://sparkl.ing), the trading app that comes with an agent, in Telegram (https://t.me/sparkling_trade_bot)
    // and on the web (https://app.sparkl.ing). Its Hyperliquid perps orders carry this builder code at 5.5 bps (f = 55),
    // set in the web app's public code. Verifiable: the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0x6f84e41bddb6df636be5332331b8a7d7bb968c33"],
    // first day with fills in the builder_fills archive for this address
    start: "2026-09-13",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades placed through Sparkling, counted from its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Sparkling; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees received by Sparkling from Hyperliquid perps trades, before its affiliate payouts.",
      ProtocolRevenue: "Builder code fees received by Sparkling from Hyperliquid perps trades, before its affiliate payouts.",
    },
    breakdownFees: true,
  },
  "syndicate-perps": {
    // Syndicate (https://syndicate.trade), a trading app for Hyperliquid perps, Polymarket predictions and spot. Every
    // Hyperliquid perps order it places carries this builder code at 10 bps (f = 100), listed at https://syndicate.trade/learn/custody-and-fees#onchain.
    // Verifiable: the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0xba52350ec359a7fc25d538690569f8cd935a25d9"],
    // first day with fills through this builder code
    start: "2026-09-26",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades placed through Syndicate, counted from its builder code.",
      Fees: "Builder code fees (10 bps) paid by users on Hyperliquid perps trades placed through Syndicate; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees received by Syndicate from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees received by Syndicate from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "wenlong": {
    // WenLong (https://wenlong.io), a Telegram Mini App on TON and a web terminal for Hyperliquid perps. Every order it
    // places carries this builder code, at 0.02% of filled notional (0.016% for its first 500 traders), published at
    // https://wenlong.io/terms. Verifiable: the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0xb5e6e42154961f57021d06b7052c637155280025"],
    // first day with fills through this builder code
    start: "2026-07-03",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through WenLong, counted from its builder code.",
      Fees: "Hyperliquid builder code fees paid by users on perpetual trades placed through WenLong; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees received by WenLong, before its referral payouts.",
      ProtocolRevenue: "Builder code fees received by WenLong, before its referral payouts.",
    },
    breakdownFees: true,
  },
  "perpex": {
    // Perpex (perpex.co, by Celebit Ltd) builder code, attached to Hyperliquid orders placed through the web, iOS and
    // Android apps, including copy-trading orders: 0.10% of eligible filled notional, published at https://perpex.co/fees.
    // Verifiable: the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0x495a2c91b4173d979150ba108e2d80ce0145a7de"],
    // first day with fills in the builder_fills archive for this address
    start: "2026-03-14",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Perpex, counted from its builder code.",
      Fees: "Hyperliquid builder code fees paid by users on perpetual trades placed through Perpex; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees collected by Perpex.",
      ProtocolRevenue: "Builder code fees collected by Perpex.",
    },
    breakdownFees: true,
  },
  "arx-perps": {
    // ARX team-confirmed builder; official site: https://arx.trade / https://x.com/ARX_TRADE
    // First real fills confirmed by the team: 2026-10-02 (UTC).
    // Archive: https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x2165f1023f7584d0ba251808895e3011fcbbd9c7/20261002.csv.lz4
    // Legacy ARX builder addresses are intentionally excluded from this listing.
    addresses: ["0x2165f1023f7584d0ba251808895e3011fcbbd9c7"],
    start: "2026-10-02",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades carrying ARX's builder code, including HIP-3 perpetual markets; excludes spot trades and legacy ARX builder addresses.",
      Fees: "Actual builder-code fees paid on Hyperliquid perpetual trades carrying ARX's builder code; excludes Hyperliquid exchange trading fees and legacy ARX builder addresses.",
      Revenue: "Builder-code fees received by ARX on Hyperliquid perpetual trades, before any subsequent referral payouts from ARX's treasury.",
      ProtocolRevenue: "Builder-code fees received by ARX on Hyperliquid perpetual trades, before any subsequent referral payouts from ARX's treasury.",
    },
    breakdownFees: true,
  },
  "hypurr-desk": {
    // Hypurr Desk shows the full builder address in Settings > Account > Builder fee. https://hypurr.app/docs/fees/#builder
    addresses: ["0x6b2c80baa5e56b489d2457319aecbb379a1f8dc2"],
    // First UTC day with perpetual fills in Hyperliquid's public builder_fills archive.
    start: "2026-10-26",
    methodology: {
      Volume: "Notional value of Hyperliquid perpetual trades using Hypurr Desk's builder code, including HIP-3 markets.",
      Fees: "Builder fees paid by traders on Hyperliquid perpetuals through Hypurr Desk, excluding exchange and market deployer fees.",
      Revenue: "Gross builder fees received by Hypurr Desk on Hyperliquid perpetual trades.",
      ProtocolRevenue: "Gross builder fees credited to Hypurr Desk's builder account on Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
  "hypurrtrade": {
    addresses: ["0x0e024a4fad828e8f976fdccbeeaab72d4205be3c"],
    start: "2026-10-01",
    methodology: {
      Volume: "Perps trading volume routed through the HypurrTrade terminal on Hyperliquid.",
      Fees: "Builder fees paid by users on perps trades routed through HypurrTrade (0.05% until 2026-10-08, 0.1% since); excludes Hyperliquid's own trading fees.",
      Revenue: "Builder fees collected by HypurrTrade from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder fees collected by HypurrTrade from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "ditto-perps": {
    // Public Hyperliquid builder attribution; the daily indexer counts every tagged fill.
    addresses: ["0x2530e4a72587450529fb99518db39d6a218a4177"],
    // Earliest positive public archive: https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x2530e4a72587450529fb99518db39d6a218a4177/20260828.csv.lz4
    start: "2026-08-28",
    methodology: {
      Volume: "Filled notional of Hyperliquid perpetual trades carrying Ditto's builder address.",
      Fees: "Actual Hyperliquid builder fees paid on Ditto-routed perpetual trades; excludes venue trading fees.",
      Revenue: "Builder fees collected by Ditto on its routed perpetual trades.",
      ProtocolRevenue: "Builder fees collected by Ditto on its routed perpetual trades.",
    },
    breakdownFees: true,
  },
    "auspex": {
    // Auspex (auspex-trade.com) builder code, attached to every Hyperliquid order placed through the app:
    // 5 bps on orders the user places, 10 bps on orders the app places for them (copy trades, automation).
    // Verifiable: the address's Hyperliquid `referral` state (builderRewards) and referral code AUSPEX; the
    // app's fee page states the rates: https://auspex-trade.com/pricing
    addresses: ["0x814dbd1821c67473c5e6e5d0ad3c0da3d36232c6"],
    // first day with builder revenue on this address
    start: "2026-09-18",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Auspex.",
      Fees: "Hyperliquid builder code fees paid by users on trades placed through Auspex; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees collected by Auspex. Referral rewards Auspex later pays out from its treasury are not deducted.",
      ProtocolRevenue: "Builder code fees collected by Auspex. Referral rewards Auspex later pays out from its treasury are not deducted.",
    },
    breakdownFees: true,
  },

  "fiatbear-perps": {
    // FiatBear (fiatbear.com) non-custodial Hyperliquid copy-trading app. The builder code is attached to copied
    // orders placed through the user's agent wallet. Disclosed fee: 5 bps (0.05%) of copied notional, approved by the
    // user's main wallet: https://app.fiatbear.com/security
    // Verifiable: POST https://api.hyperliquid.xyz/info {"type":"referral","user":"0x9f719aed9e651e8c6060e06f67cf9f5f2c0f0232"} (builderRewards)
    addresses: ["0x9f719aed9e651e8c6060e06f67cf9f5f2c0f0232"],
    // Earliest positive public archive: https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x9f719aed9e651e8c6060e06f67cf9f5f2c0f0232/20260716.csv.lz4
    start: "2026-07-16",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) copied through FiatBear, counted from its builder code.",
      Fees: "Hyperliquid builder code fees paid by users on trades copied through FiatBear; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees collected by FiatBear on copied trades.",
      ProtocolRevenue: "Builder code fees collected by FiatBear on copied trades.",
    },
    breakdownFees: true,
  },

  "kokoah-perps": {
    // Kokoah (kokoah.com) builder code, attached to every Hyperliquid order placed through the app. The app's API
    // publishes the address and fee: https://api.kokoah.com/v1/public-config (`builder`).
    // 0.025% of notional on perps from launch, 0.045% since 2026-11-11 (resting orders keep the fee they were placed with).
    // Kokoah spends all of its builder-code revenue on buying back and burning the token of its Bittensor subnet
    // (subnet 39); every burn is published with its transaction at https://kokoah.com/subnet/buybacks.
    addresses: ["0x43ccc0618e4358494f87a4b8699230203dc4ab67"],
    // first day with fills in the builder_fills archive for this address
    start: "2026-10-06",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Kokoah, counted from its builder code.",
      Fees: "Hyperliquid builder code fees paid by users on perpetual trades placed through Kokoah; excludes Hyperliquid's own trading fees.",
      Revenue: "All builder code fees collected by Kokoah.",
      ProtocolRevenue: "None, all builder code fees go to buying back and burning the Kokoah subnet token.",
      HoldersRevenue: "All builder code fees go to buying back and burning the token of Kokoah's Bittensor subnet (subnet 39); each burn is published with its transaction at kokoah.com/subnet/buybacks.",
    },
    breakdownFees: true,
    revenueToHolders: true,
  },
  "hypercall": {
    // Hypercall's production builder address. Hyperliquid
    // tx 0x3c8adce349aa2e9a3e0404459d987902096500c8e4ad4d6ce053883608ae0884
    // includes it with a zero builder fee.
    addresses: ["0x406cebfc7063e55761007d1c4b66b29308016602"],
    start: "2026-10-01",
    methodology: {
      Volume: "Notional volume of Hyperliquid trades routed through Hypercall's builder code.",
      Fees: "Builder code fees paid on trades routed through Hypercall; excludes Hyperliquid trading fees.",
      Revenue: "Builder code fees collected by Hypercall on those trades.",
      ProtocolRevenue: "Builder code fees retained by Hypercall on those trades.",
    },
    breakdownFees: true,
  },
  "gdex-perps": {
    // GDEX (gdex.pro, by Gemach DAO) builder code, attached to every Hyperliquid order placed through GDEX:
    // 5 bps on perps (incl. HIP-3), 50 bps on HIP-4 outcome markets. Verifiable: GDEX's public endpoint
    // https://trade-api.gemach.io/v1/hl/builder_referral returns exactly this address's Hyperliquid
    // `referral` state (builderRewards / claimedRewards).
    addresses: ["0x60e26ec284d4cd118547611f109f84207fa4bb14"],
    // First day with fills in the builder_fills archive for this address; it was first funded the same day
    // (userNonFundingLedgerUpdates deposit, 2026-05-05).
    start: "2026-05-05",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through GDEX.",
      Fees: "Hyperliquid builder code fees paid by users on perpetual trades placed through GDEX.",
      Revenue: "Hyperliquid builder code fees collected by GDEX. Referral rewards GDEX later pays out off-chain from its treasury are not deducted.",
      ProtocolRevenue: "Hyperliquid builder code fees collected by GDEX. Referral rewards GDEX later pays out off-chain from its treasury are not deducted.",
    },
    breakdownFees: true,
  },
  "synthra-perps": {
    // Synthra's builder code. Verifiable on-chain: the same address is owner() of the Synthra V3
    // factory 0x6307fc239C7964942c1BfFE51930E55606619c74 on Robinhood Chain and Arc, and it is the
    // builder that app.synthra.org attaches to every Hyperliquid order (approveBuilderFee, 10 bps).
    addresses: ["0x20a32b077906feb43d5ecac7ef1425a48e25b4cc"],
    start: "2026-07-22",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades executed through Synthra.",
      Fees: "Hyperliquid builder code fees paid by users on perpetual trades executed through Synthra.",
      Revenue: "Hyperliquid builder code fees collected by Synthra from perpetual trades.",
      ProtocolRevenue: "Hyperliquid builder code fees collected by Synthra from perpetual trades.",
    },
    breakdownFees: true,
  },
  "floatout": {
    // Floatout house builder code, used by every free Floatout DEX. 100% of its fees go to Floatout. https://floatout.xyz
    addresses: ["0x8e31dfb0fb06b92a4b623c17e139fc9119484fc8"],
    start: "2026-05-05",
    methodology: {
      Volume: "Notional volume of Hyperliquid trades placed through free Floatout DEXes, counted from Floatout's house builder code.",
      Fees: "Builder code fees paid by traders on free Floatout DEXes, on top of Hyperliquid's own trading fees.",
      Revenue: "Builder code fees collected by Floatout on free DEXes.",
      ProtocolRevenue: "Builder code fees collected by Floatout on free DEXes.",
    },
    breakdownFees: true,
  },
  "alphapilot": {
    // AlphaPilot builder; daily fills: https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0xbe8d82c64d33fbb3324ddd7ba6c3efda1a0776a1/20260908.csv.lz4
    addresses: ["0xbe8d82c64d33fbb3324ddd7ba6c3efda1a0776a1"],
    methodology: {
      Volume: "Notional volume of Hyperliquid trades routed through AlphaPilot's builder code.",
      Fees: "Builder code fees paid on Hyperliquid trades routed through AlphaPilot; excludes Hyperliquid exchange trading fees.",
      Revenue: "Builder code fees collected by AlphaPilot from Hyperliquid trades.",
      ProtocolRevenue: "Builder code fees collected by AlphaPilot from Hyperliquid trades.",
    },
    breakdownFees: true,
  },
  "whale-ag": {
    addresses: ["0xfa4a0d1ca5288478f2c515d5574d53631e7fa711"],
    start: "2026-04-23",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades executed through whale.ag's non-custodial copy-trading platform and perps terminal.",
      Fees: "Builder code fees (0.05%) paid by users on Hyperliquid perpetual trades executed through whale.ag.",
      Revenue: "Builder code fees collected by whale.ag from Hyperliquid perpetual trades.",
      ProtocolRevenue: "Builder code fees collected by whale.ag from Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
  "signalview": {
    addresses: [
      "0x7c7f5fab1e78a08274a2f2a36c4e7dd3557c9cfa",
    ],
    start: "2026-06-02",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades routed by Signalview's AI trading agents.",
      Fees: "Builder code fees paid by users whose Hyperliquid perpetual trades are executed through Signalview.",
      Revenue: "Builder code fees collected by Signalview from Hyperliquid perpetual trades.",
      ProtocolRevenue: "Builder code fees collected by Signalview from Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
  "dxap": {
    // DXAP (https://www.dxap.ai) builder code. The app's approveBuilderFee action names this address,
    // and the address owns Hyperliquid referral code DXRG. Fee schedule: https://docs.dxap.ai/reference/fees-and-risks/
    // Daily fills: https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x5803667556f289ae854c914e59a2395b75c8aa24/20260914.csv.lz4
    addresses: ["0x5803667556f289ae854c914e59a2395b75c8aa24"],
    start: "2026-06-19",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through DXAP, mostly by users' AI trading agents, counted from DXAP's builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through DXAP (0.1% until 2026-07-09, 0.01% until 2026-09-03, 0.025% since); excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees collected by DXAP from Hyperliquid perpetual trades.",
      ProtocolRevenue: "Builder code fees collected by DXAP from Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
  "sogo-terminal": {
    addresses: ["0x980adfdcb7655198ea69d2e19eb7daca594a9e67"],
    start: "2026-07-12",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades routed through SOGO Terminal's non-custodial Telegram interface.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades executed through SOGO Terminal.",
      Revenue: "Builder code fees collected by SOGO Terminal from Hyperliquid perpetual trades.",
      ProtocolRevenue: "Builder code fees collected by SOGO Terminal from Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
  "stablejack-perps": {
    addresses: [
      "0x68b7e8be8f1a62f99e37f1ac191dd23486e8a2ad",
    ],
    start: "2026-06-17",
    methodology: {
      Volume: "Notional volume of perpetual trades routed through StableJack on Hyperliquid.",
      Fees: "Builder code fees paid by users trading Hyperliquid perpetuals through StableJack.",
      Revenue: "Builder code fees collected by StableJack from Hyperliquid perpetual trades.",
      ProtocolRevenue: "Builder code fees collected by StableJack from Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
    "hyperank-perps": {
    addresses: ["0x860343ba897f44a9a87353d93795f417b9a22226"],
    start: "2026-07-01",
    methodology: {
      Volume: "Total volume from users trading Hyperliquid perps through hypeRank.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades executed through hypeRank.",
      Revenue: "Builder code fees collected by hypeRank from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by hypeRank from Hyperliquid perps trades.",
    },
  },
  "hypersight": {
    // The builder code moved to a dedicated wallet on 2026-06-30.
    addresses: [
      { address: "0x9bdf1a9a2e8b5353d19b2e4978e32d9873da1552", end: "2026-06-30" },
      { address: "0xc9200c6d0e876d5f63c76618f2c57e5d6a080927", start: "2026-07-01" },
    ],
    start: "2026-06-01",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades executed through Liquary (formerly Hypersight).",
      Fees: "Builder code fees (0.05%) paid by users on Hyperliquid perps trades executed through Liquary.",
      Revenue: "Builder code fees collected by Liquary from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Liquary from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "ohayo-perps": {
    addresses: ["0x46f64c854d3736f31b1650823a7fcfc592e202f1"],
    start: "2026-03-15",
    methodology: {
      Fees: "Builder code fees paid by users on perpetual trades routed to Hyperliquid through OHAYO.",
      Revenue: "Builder code revenue collected by OHAYO from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code revenue collected by OHAYO from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "bloxwap-perps": {
    addresses: ["0x71b09a08257078a4d642f7dd7315e656c837329a"],
    start: "2026-04-25",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) routed through Bloxwap with its builder code.",
      Fees: "Builder code fees paid by users on perpetual trades routed to Hyperliquid through Bloxwap (0.05% standard, 0.025% for Genesis; 0.10% / 0.05% from 2026-11-27 to 2026-12-02); excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees collected by Bloxwap from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Bloxwap from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "trust-wallet-perps": {
    addresses: ["0x5af1b5f44207784dcb850bbb4143c5dcd1885f71"],
    start: "2026-04-08",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
      HoldersRevenue: "No fees distributed to TWT token holders",
    },
    extraReturnFields: { dailyHoldersRevenue: "0" },
  },
  "sushi-perps": {
    addresses: ["0x12ee177db3ceafedc639d023a29cc8588db3a4b9"],
    start: "2025-03-30",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
      HoldersRevenue: "No fees distributed to SUSHI token holders",
    },
    extraReturnFields: { dailyHoldersRevenue: "0" },
    breakdownFees: true,
  },
  "dreamcash": {
    addresses: ["0x4950994884602d1b6c6d96e4fe30f58205c39395"],
    start: "2025-06-12",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "axiom-perps": {
    addresses: ["0x1cc34f6af34653c515b47a83e1de70ba9b0cda1f"],
    start: "2025-06-08",
    methodology: {
      Fees: "Builder Code Fees paid by users for perps.",
      Revenue: "Builder Code Fees collected by Axiom from Hyperliquid Perps.",
      ProtocolRevenue: "Builder Code Fees collected by Axiom from Hyperliquid Perps.",
      HoldersRevenue: "No fees distributed to token holders",
    },
    extraReturnFields: { dailyHoldersRevenue: "0" },
    breakdownFees: true,
  },
  "mirafinance-perps": {
    // Mira (https://mirafinance.xyz) curates Hyperliquid strategies and runs them non-custodially from each user's own account.
    addresses: ["0xa5a8b2a1bc43dc95d0fa152b2ca4ac7bc814fbf6"],
    start: "2026-06-29", // first day with fills for this builder code
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades executed through Mira with its builder code.",
      Fees: "Builder code fees paid on Hyperliquid perpetual trades executed through Mira; excludes Hyperliquid's own trading fees.",
    },
    // Affiliates earn a share of the fees on referred users' trades, which the builder data doesn't show.
    extraReturnFields: { dailyRevenue: undefined, dailyProtocolRevenue: undefined },
  },
  "metamask-perps": {
    // MetaMask routes perps through two builder addresses: the original one, and the one set as
    // MM_PERPS_HL_BUILDER_ADDRESS_MAINNET in metamask-extension's builds.yml. The second one's first builder_fills file
    // (https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4) is for 2026-03-30
    addresses: [
      "0xe95a5e31904e005066614247d309e00d8ad753aa",
      { address: "0xea2c82b5aba243ab631c0ce151763d5e38df75b3", start: "2026-03-30" },
    ],
    start: "2025-10-07",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "defi-saver-perps": {
    addresses: ["0x40e9d9fEBa3Df27E1fB9a924264Bf775230D5260"],
    start: "2026-06-01",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "hbank-perps": {
    addresses: ["0x0ca900e83d99a55206873fbf5b872453b032d970"],
    start: "2026-04-14",
    methodology: {
      Fees: "Trading fees paid by users for perps via HBANK.",
      Revenue: "Builder code fees collected by HBANK from Hyperliquid Perps.",
      ProtocolRevenue: "Builder code fees collected by HBANK from Hyperliquid Perps.",
    },
    breakdownFees: true,
  },
  "based-app": {
    addresses: ["0x1924b8561eef20e70ede628a296175d358be80e5"],
    start: "2025-07-08",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "blink-perps": {
    addresses: ["0xc7bcb2eee9bbfbf875499960746bc52b2e1a75c6"],
    start: "2026-05-23",
    methodology: {
      Fees: "Builder code fees paid by users on Hyperliquid perps via Blink (blink.lat).",
      Revenue: "Builder code fees collected by Blink from Hyperliquid perps.",
      ProtocolRevenue: "Builder code fees collected by Blink from Hyperliquid perps.",
      HoldersRevenue: "No fees distributed to token holders",
    },
    extraReturnFields: { dailyHoldersRevenue: "0" },
  },
  "entryx": {
    // Entryx (entryx.trade) builder code, attached to Hyperliquid perp orders placed through the web app: 0.05% builder fee.
    // Verifiable: the address's Hyperliquid `referral` state (builderRewards) and the public builder_fills archive,
    // https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x3b9e208e3890fb54a1b4d4129bee0da90ce87d1e/20261025.csv.lz4
    addresses: ["0x3b9e208e3890fb54a1b4d4129bee0da90ce87d1e"],
    // first day with fills in the builder_fills archive for this address
    start: "2026-10-25",
    methodology: {
      Fees: "Builder code fees paid by users on Hyperliquid perps placed through Entryx (excludes Hyperliquid's own trading fees).",
      Revenue: "Builder Code Fees collected by Entryx from Hyperliquid Perps.",
      ProtocolRevenue: "Builder Code Fees collected by Entryx from Hyperliquid Perps.",
    },
  },
  "phantom-perps": {
    addresses: ["0xb84168cf3be63c6b8dad05ff5d755e97432ff80b"],
    start: "2025-07-08",
    methodology: {
      Fees: "trading fees paid by users for perps in Phantom wallet.",
      Revenue: "Builder Code Fees collected by Phantom from Hyperliquid Perps as Frontend Fees.",
      ProtocolRevenue: "Builder Code Fees collected by Phantom from Hyperliquid Perps.",
    },
  },
  "perpflow": {
    addresses: ["0x113f059d7a863fbca1ff60df5b1954dbec9f91dd"],
    start: "2025-07-26",
    methodology: {
      Fees: "Builder code fees paid by users on Hyperliquid perps trades routed through Perpflow's delta-neutral position creator.",
      Revenue: "Builder code revenue collected by Perpflow from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue collected by Perpflow from Hyperliquid Perps Trades.",
    },
  },
  "perpmate": {
    addresses: ["0xE4FEa748ECa48F44b1e042775F0C2363be1A2d80"],
    start: "2025-09-04",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "arena-perps": { addresses: ["0x7056a6bc0a962b6ca37bc5da4c4c5127c81b7af3"], start: "2026-01-23", breakdownFees: true },
  // "minaraai-perps" fees/volume is handled by standalone dexs/minaraai-perps.ts (HL builder + Lighter partner)
  "apexliquid-perps": { addresses: ["0xe1f55f2f25884c2ddc86b6f7efa5f45b2ef04221"], start: "2025-07-06" },
  "coin98-perps": { addresses: ["0x3342ee6851ef0ec3cf42658c2be3b28a905271aa"], start: "2025-09-26" },
  "coinpilot-perps": {
    addresses: ["0xe9935bb291ab3603b4d7862e6f19315f759aa3a4"],
    start: "2025-08-01",
    methodology: {
      Fees: "Trading fees paid by users for perps in CoinPilot Mobile App.",
      Revenue: "Fees collected by CoinPilot from Hyperliquid Perps as Builder Revenue.",
      ProtocolRevenue: "Fees collected by CoinPilot from Hyperliquid Perps as Builder Revenue.",
    },
  },
  "echosync-perps": { addresses: ["0x831ad7eb3e600a3ab8df851ce27df8d8dd6b5d9c"], start: "2025-11-07" },
  // "flowbot-perps": { addresses: ["0xb5d19a1f92fcd5bfdd154d16793bb394f246cb36"], start: "2025-11-27" },
  "fomo-perps": { addresses: ["0xb838e4d1c8bcf71fa8e63299d5aa3258c83d6adb"] },
  "gemwallet-perps": {
    addresses: ["0x0d9dab1a248f63b0a48965ba8435e4de7497a3dc"],
    start: "2025-08-01",
    methodology: {
      Fees: "Trading fees paid by users for perps in Gem Wallet.",
      Revenue: "Fees collected by Gem Wallet from Hyperliquid Perps as Builder Revenue.",
      ProtocolRevenue: "Fees collected by Gem Wallet from Hyperliquid Perps as Builder Revenue.",
    },
  },
  "gtr-trade-perps": { addresses: ["0x5ef4deeb76f87d979d0ddc8c51f5b4f65d1c972a"], start: "2025-06-17" },
  "hyprearn-perps": { addresses: ["0x70cf605bb180daf00c3e2f1ca3df5bb602664452"], start: "2025-09-01" },
  "legend-trade": {
    addresses: ["0x4e65de9ca0abe3d36f7e3d7a7ce9f0dbe406a412"],
    start: "2026-01-29",
    methodology: {
      Fees: "Trading fees paid by users for perps on Legend.",
      Revenue: "Builder code fees collected by Legend from Hyperliquid Perps.",
      ProtocolRevenue: "Builder code fees collected by Legend from Hyperliquid Perps.",
    },
  },
  "katoshi-perps": {
    addresses: ["0x274e3cdb7bdc4805f41a07e3348243ba3e7e5b72"],
    start: "2025-08-01",
    methodology: {
      Fees: "Trading fees paid by users for perps in Katoshi Trading Terminal.",
      Revenue: "Fees collected by Katoshi from Hyperliquid Perps as Builder Revenue.",
      ProtocolRevenue: "Fees collected by Katoshi from Hyperliquid Perps as Builder Revenue.",
    },
  },
  "metascalp-perps": {
    addresses: ["0xa9ab442f9dfe752dc74b666c41e7a0498baf8687"],
    start: "2025-09-11",
    methodology: {
      Fees: "Trading fees paid by users for perps in Metascalp Trading Terminal.",
      Revenue: "Fees collected by Metascalp from Hyperliquid Perps as Builder Revenue.",
      ProtocolRevenue: "Fees collected by Metascalp from Hyperliquid Perps as Builder Revenue.",
    },
  },
  // "miracletrade": { addresses: ["0x5eb46BFBF7C6004b59D67E56749e89e83c2CaF82"], start: "2025-09-11" },
  "moontrader-perps": { addresses: ["0x38b176c674cd9a3b97a59b0a7045ba26a13783cb"], start: "2025-09-01" },
  "nansen-perps": {
    addresses: ["0x93053f1e7a5efeda532fe69cbbe43cbec3a0f13f"],
    start: "2026-05-04",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "near-perps": {
    addresses: ["0xf85a61857c0682b9b59d562310df106b4f785688"],
    start: "2026-06-08",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "onekey-perps": {
    addresses: ["0x9b12e858da780a96876e3018780cf0d83359b0bb"],
    start: "2025-08-20",
    methodology: {
      Fees: "Trading fees paid by users for perps in OneKey Wallet.",
      Revenue: "Fees collected by OneKey from Hyperliquid Perps as Builder Revenue.",
      ProtocolRevenue: "Fees collected by OneKey from Hyperliquid Perps as Builder Revenue.",
    },
  },
  "banos-tools": {
    // Banos Tools (https://banostools.com): automated market-making sessions on Hyperliquid HIP-4 outcome markets.
    // Every order a session places carries this builder code.
    // First day with fills in the builder_fills archive for this address:
    // https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x502819965c05c8e7247b292cb6b2954ed524e6d6/20261027.csv.lz4
    addresses: ["0x502819965c05c8e7247b292cb6b2954ed524e6d6"],
    start: "2026-10-27",
    market: "outcome",
    breakdownFees: true,
  },
  "outcome-xyz": {
    addresses: ["0xab5dbc057628bc18523c4cdfc0e1e2ebdbecb704"],
    start: "2026-05-02",
    market: "outcome",
  },
  "omni-terminal": {
    addresses: ["0x733f40a4fa0cd13d59abade04b9ed2e9acac6457"],
    start: "2026-02-26",
    methodology: {
      Volume: "Total volume from users trading Hyperliquid perps through Omni Terminal.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades routed through Omni Terminal.",
      Revenue: "Builder code fees collected by Omni Terminal from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Omni Terminal from Hyperliquid perps trades.",
    },
  },
  "stratium": {
    addresses: ["0xcbd0ab1f5872dba6667c23765613de93453e3320"],
    start: "2026-05-08",
    market: "outcome",
  },
  "liquidiction": {
    // second builder code from https://www.flowscan.xyz/builders, active since HIP-4 launched
    addresses: ["0x2e10360cbfb68080b72c17f35633700e75fe461b", "0x0fdd59414989f52989973fef8995b7d10248cc18"],
    start: "2026-05-02",
    market: "outcome",
  },
  "resolvium": {
    // Protocol: https://www.resolvium.xyz/
    // Builder verified from Resolvium's Hyperliquid Mainnet
    // approveBuilderFee action.
    // Historical fills:
    // https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x90536b9d94d65c9fabd372002bdfc2ef012231b2/20260527.csv.lz4
    addresses: ["0x90536b9d94d65c9fabd372002bdfc2ef012231b2"],
    start: "2026-05-27",
    market: "outcome",
  },
  "hypredict": {
    // Protocol: https://www.hypredict.app/
    // Builder code attached to every Hypredict order (builder fee up to 1 bp, f = 10).
    // First day with fills in the builder_fills archive for this address:
    // https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0xaaa08f65e574adcaa3a93a6d206b5efe37a5929c/20261104.csv.lz4
    addresses: ["0xaaa08f65e574adcaa3a93a6d206b5efe37a5929c"],
    start: "2026-11-04",
    market: "outcome",
  },
  "totalis-outcome": {
    // Protocol: https://www.totalis.trade/
    // Builder address is `totalisBuilder` in Totalis's SDK: https://www.npmjs.com/package/@totalis/hip4-client (dist/singles.js)
    // First day with fills in the builder_fills archive for this address:
    // https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x334fd4455dde94f36dd2a7c4041992ddc8407dc5/20260904.csv.lz4
    addresses: ["0x334fd4455dde94f36dd2a7c4041992ddc8407dc5"],
    start: "2026-09-04",
    market: "outcome",
    breakdownFees: true,
  },
  "rabby-perps": {
    addresses: ["0xad9be64fd7a35d99a138b87cb212baefbcdcf045"],
    start: "2025-08-28",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "ranger-finance-perps": { addresses: ["0xf5bc9107916b91a3ea5966cd2e51655d21b7eb02"], start: "2025-08-12" },
  "senpi-perps": { addresses: ["0x1368f4311db5807f7c7924d736adaeb83e47bafe"], start: "2025-11-10" },
  "splashos-perps": {
    // Splash Wallet builder code. Source: HyperTracker public builder registry
    // (refCode "Splash", joined 2025-06-04). Was previously mis-set to CoinPilot's
    // builder address (shared with coinpilot-perps above), which double-counted CoinPilot.
    addresses: ["0x3f24962739e6d703942dc2456e7c51c8d0ca4b70"],
    start: "2025-06-04",
    methodology: {
      Fees: "Trading fees paid by users for perps in SplashOS Mobile App.",
      Revenue: "Fees collected by SplashOS from Hyperliquid Perps as Builder Revenue.",
      ProtocolRevenue: "Fees collected by SplashOS from Hyperliquid Perps as Builder Revenue.",
    },
  },
  "superX": superxConfig,
  "superx": superxConfig,
  "supurr-perps": { addresses: ["0x36be02a397e969e010ccbd7333f4169f66b8989f"], start: "2025-09-19" },
  "unigox-perps": { addresses: ["0xf8ead1ecc72dfbb87cdd7bf78450f7cf68d046a3"], start: "2025-09-01" },
  // UXUY moved perps to its self-operated venue in July 2026, tracked as uxuy-perps-v2 (dexs + open-interest)
  "uxuy-perps": { addresses: ["0x2e266a0f40e9f5bca48f5df1686aab10b1b68ec8"], start: "2025-10-20", deadFrom: "2026-09-22" }, // no builder fills since 2026-09-21
  "valiant-perps": {
    addresses: ["0x751d254c07f7a4b454eb5c2a23ebe3adf1a4eaec"],
    start: "2025-02-08",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "wunder-perps": { addresses: ["0x75982eb8b734b24b653b39e308489a428041f162"], start: "2025-10-19" },
  "grider-perps": {
    addresses: ["0x0176337c97bb884b8ac4be2276a5c779ab1156b9"], start: "2026-03-08",
    methodology: {
      Fees: "0.008% builder code fees paid by users on Hyperliquid Perps trades opened via GRIDer's grid trading bots.",
      Revenue: "0.008% builder code fees collected by GRIDer from Hyperliquid Perps grid trading.",
      ProtocolRevenue: "0.008% builder code fees collected by GRIDer from Hyperliquid Perps grid trading.",
    },
  },
  "tradoor-perps": {
    addresses: ["0x92345453cE2000642d7D4ceeae4FcCC6c2E41d23"],
    start: "2026-02-20",
    methodology: {
      Fees: "Builder code fees paid by users on Hyperliquid Perps trades opened via Tradoor's automated market-making bots (also covers HIP-3 venues that settle on Hyperliquid such as Kinetiq Markets and Trade.xyz).",
      Revenue: "Builder code revenue collected by Tradoor from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue collected by Tradoor from Hyperliquid Perps Trades.",
    },
  },
  // --- Merged in from the former `builderFeesConfigs` (fees-only surface) ---
  // These were previously declared only in the fees export. The DefiLlama
  // framework picks volume or fees from the same fetch return based on each
  // protocol's metadata adapter type, so a single config covers both.
  "bullpenfi-perps": {
    addresses: ["0x4c8731897503f86a2643959cbaa1e075e84babb7"],
    start: "2025-03-25",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "dexari": {
    addresses: ["0x7975cafdff839ed5047244ed3a0dd82a89866081"],
    start: "2025-01-28",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "dexly-trade": {
    addresses: ["0x22047776933bC123D0602ed17aaF0D2f5647DF0C"],
    start: "2026-02-01",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "hyperdash": {
    addresses: ["0xe966a12bf7b93838096e4519a684519ab22df618"],
    start: "2025-01-05",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "infinex-perps": {
    addresses: ["0xcf56dd84ed85eb4929e0a76a0f2f04049b4ffc1a"],
    start: "2025-08-18",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "liminal-perps": {
    addresses: ["0x7e1830b1796b01f2f6a7118d50d4d02491421f32"],
    start: "2025-07-20",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "liquid-perps": {
    addresses: ["0x6d4e7f472e6a491b98cbeed327417e310ae8ce48"],
    start: "2025-06-12",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "lit-trade": {
    addresses: ["0x24a747628494231347f4f6aead2ec14f50bcc8b7"],
    start: "2025-08-01",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "lootbase": {
    addresses: ["0x3e0ef9ad4096c30acefbf7a996f4c19edd071286"],
    start: "2025-02-05",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "mass-dot-money": {
    addresses: ["0xf944069b489f1ebff4c3c6a6014d58cbef7c7009"],
    start: "2025-06-23",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "moonbot": { addresses: ["0xb84c7fb41ee7d8781e2b0d59eed2accd2ae99533"] },
  "okto-wallet": {
    addresses: [
      "0x05984fd37db96dc2a11a09519a8def556e80590b",
      "0x4fe1141b9066f3777f4bd4d4ac9d216173031dc1",
    ],
    start: "2024-10-28",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "pvp-trade": {
    addresses: ["0x0cbf655b0d22ae71fba3a674b0e1c0c7e7f975af"],
    start: "2024-10-27",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  // rainbow-perps is a standalone adapter (fees/rainbow-perps.ts), only the spot market is listed here
  "rainbow-spot": {
    addresses: ["0x60dc8e3dad2e4e0738e813b9cb09b9c00b5e0fc9"],
    start: "2025-09-15",
    breakdownFees: true,
    market: "spot",
  },
  "supercexy": {
    addresses: ["0x0000000bfbf4c62c43c2e71ef0093f382bf7a7b4"],
    start: "2025-07-12",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "superstack": {
    addresses: ["0xCDb943570BcB48a6F1d3228d0175598fEA19E87B"],
    start: "2025-10-28",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "wallet-v": {
    addresses: ["0x68c68ba58f50bdbe5c4a6faf0186b140eab2b764"],
    start: "2025-06-11",
    methodology: {
      Fees: "builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "xtrade-protocol-perps": {
    addresses: ["0xa58d3d31f09d75bd92ae2ef277e785b2ebb83b77"],
    start: "2025-05-05",
    methodology: {
      Fees: "0.01% per trade, plus separate fees from Hyperliquid.",
      Revenue: "Portion of fees collected by XTrade",
      ProtocolRevenue: "Portion of fees collected by XTrade",
    },
  },
  "silhouette-naked": {
    addresses: ["0x5d2c2bd98f10616771d7b5124ad2090ba72aa43c"],
    start: "2026-01-16",
    methodology: {
      Fees: "builder code revenue from Open, transparent trading through Silhouette's interface.",
      Revenue: "builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "builder code revenue from Hyperliquid Perps Trades.",
    },
  },
  "hyperbeat-liquidbank-perps": {
    // Hyperbeat Liquid Bank builder code on Hyperliquid (lowercased to match HL's
    // builder_fills files). Source: Hyperbeat; docs https://docs.hyperbeat.org
    addresses: ["0xcab561b82f58ca7104105f52e5563a83a948252c"],
    // start = first day with builder fills for this code, verified against HL's
    // stats-data.hyperliquid.xyz builder_fills endpoint.
    start: "2026-02-09",
    methodology: {
      Fees: "Builder code fees paid by users for trades routed to Hyperliquid through Hyperbeat.",
      Revenue: "Builder code fees collected by Hyperbeat from Hyperliquid trades.",
      ProtocolRevenue: "Builder code fees collected by Hyperbeat from Hyperliquid trades.",
    },
    breakdownFees: true,
  },
  "defiapp-perps": {
    addresses: ["0x1922810825c90f4270048b96da7b1803cd8609ef"],
    start: "2025-03-24",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "tria-perps": {
    addresses: ["0x9f83fe01f4a62d44e8ca471e2eeb42b5c05531d9"],
    start: "2026-01-27",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "invo-perps": {
    addresses: ["0x557edb253b1d7ed5f15b248a5a3fd919fa5d3c81"],
    start: "2025-12-11",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "vibeliquid-perps": {
    addresses: ["0x4c13d871aa1862a3c60407bb9e01b20bf1e2fede"],
    start: "2026-03-18",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "hyperx-perps": {
    addresses: ["0xc74812f67eddaf2f3aed6e061eaa9168b36d7ea1"],
    start: "2025-04-17",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "atomic-perps": {
    addresses: ["0x53a1954188fc9bf2edb45b94450100507b92fcd1"],
    start: "2025-11-21",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "fomo-social-trading-perps": {
    addresses: ["0x2a2b6b093a9813fbd8cddae800c3d17d46460d17"],
    start: "2026-06-05",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "xbit-perps": {
    addresses: ["0x0c322f69ab8d0544be3cfd54424762a4251806c5"],
    start: "2025-08-17",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "onyx-perps": {
    addresses: ["0xb290f2f3fad4e540d0550985951cdad2711ac34a"],
    start: "2025-08-29",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "blockchain-wallet-perps": {
    // 0xf5ba... is the second builder code labelled Blockchain on https://www.flowscan.xyz/builders, active 2026-05-02..2026-06-11
    addresses: ["0xdbc27ea7aa99274026404b2fa21114815d9997a6", "0xf5ba3507df4e01a9ed6100b4d5671e346bf5443f"],
    start: "2026-05-02",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "cro-trade-perps": {
    addresses: ["0x008adf65b8c404e8bba73f18671306066643761f"],
    start: "2026-03-10",
    methodology: {
      Fees: "Every builder code fee cro.trade users pay on perps trades placed through cro.trade.",
      Revenue: "All builder code fees.",
      ProtocolRevenue: "None, all builder code fees go to CRONUS holders.",
      HoldersRevenue: "All builder code fees go to CRONUS holders through buybacks: distributed to holders before 2026-09-22, burned since.",
    },
    breakdownFees: true,
    revenueToHolders: true,
  },
  "feel-cash-perps": {
    // Feel.cash (https://feel.cash), a stocks app for web, iOS and Android. Its stock perps route to Hyperliquid with
    // this builder code. Verifiable: the address's Hyperliquid `referral` state holds the referral code FEEL.CASH.
    addresses: ["0x411dd146f15562cb22aa355411a18b796f38eb40"],
    // First day with a file at https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4
    start: "2026-11-13",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through Feel.cash with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Feel.cash; excludes Hyperliquid's own trading fees.",
      Revenue: "All builder code fees go to Feel.cash.",
      ProtocolRevenue: "All builder code fees go to Feel.cash.",
    },
    breakdownFees: true,
  },
  "chasr-perps": {
    // Chasr (https://chasr.trade), a trading interface for Hyperliquid perps. It has no contracts and holds no funds.
    addresses: ["0x1694cb768ebd32472a79a54ea7710954feb14bc5"],
    start: "2026-12-26", // first order with this builder code
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through Chasr with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Chasr; excludes Hyperliquid's own trading fees.",
    },
    // Half of the fee on referred users' trades goes to the referrer, which the builder data doesn't show.
    extraReturnFields: { dailyRevenue: undefined, dailyProtocolRevenue: undefined },
  },
  "vanta-perps": {
    // VANTA Ghost Terminal (https://vantadark.xyz/trade), a privacy-first Hyperliquid perps interface funded via Elysium.
    // Verifiable: the address's Hyperliquid `referral` state holds the referral code VANTA.
    addresses: ["0x8cb91d2e9e93fdad729836011dfda100a259d459"],
    // First day with a file at https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4
    start: "2026-12-21",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through VANTA Ghost Terminal with its builder code.",
      Fees: "Builder code fees (0.02%) paid by users on Hyperliquid perpetual trades placed through VANTA Ghost Terminal; excludes Hyperliquid's own trading fees.",
      Revenue: "All builder code fees go to VANTA.",
      ProtocolRevenue: "All builder code fees go to VANTA.",
    },
    breakdownFees: true,
  },
  "alphayou-perps": {
    // AlphaYou (https://alphayou.net), a US stock intelligence and Hyperliquid perps/copy-trading interface.
    // Non-custodial: users trade via a trade-only agent key with no withdrawal rights.
    // Verifiable: the address's Hyperliquid `referral` state holds the referral code ALPHAYOU.
    addresses: ["0x0ba48503f3d7000b885fc90ba33459731727fe0c"],
    // First day with a file at https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4
    start: "2026-05-26",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through AlphaYou with its builder code.",
      Fees: "Builder code fees (0.015% manual perps, 0.045% copy trading and baskets) paid by users on Hyperliquid perpetual trades placed through AlphaYou; excludes Hyperliquid's own trading fees.",
      Revenue: "All builder code fees go to AlphaYou.",
      ProtocolRevenue: "All builder code fees go to AlphaYou.",
    },
    breakdownFees: true,
  },
  "entropy-interface": {
    // Entropy (https://entropy.io, https://pro.entropy.io) frontend builder code, separate from Entropy's HIP-3
    // deployer markets (`io`, tracked under "entropy"). Verifiable: DEFAULT_BUILDER_ADDRESS in the live entropy.io
    // and pro.entropy.io frontend bundles and Hyperliquid `referral` state (`builderRewards`).
    addresses: ["0xcd254d2a328f7f67c7c6fef930a4757516f7b601"],
    // First day with a file at https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/<address>/<YYYYMMDD>.csv.lz4
    // (2026-08-18 returns 403; broad frontend builder fees activated on 2026-11-24 after sporadic nominal fills).
    start: "2026-08-19",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) routed through the Entropy frontend with its builder code.",
      Fees: "Builder code frontend fees paid by users on Hyperliquid perpetual trades routed through the Entropy frontend (up to 0.05% base rate, discounted by frontend volume tiers; excludes Hyperliquid and HIP-3 exchange fees).",
    },
    // Entropy distributes frontend referral shares (15%–17.5% first-degree and 5%–6% second-degree of referred
    // traders' frontend fees) plus volume-based Trading Rewards; the public builder data only reports gross fees.
    extraReturnFields: { dailyRevenue: undefined, dailyProtocolRevenue: undefined },
    note: "Revenue is not reported because Entropy shares frontend fees with referrers (15%–17.5% 1st-degree, 5%–6% 2nd-degree) and funds Trading Rewards, which are not broken out in the builder-fills data.",
  },
  "inolah-perps": {
    addresses: ["0x5c351ec169f98beed8fb2913cf4cca110d332383"],
    start: "2026-12-15",
    methodology: {
      Fees: "Builder code fees paid by INOLAH users on Hyperliquid perps trades.",
      Revenue: "All builder code fees go to INOLAH.",
      ProtocolRevenue: "All builder code fees go to INOLAH.",
    },
    breakdownFees: true,
  },
  "topdog-perps": {
    addresses: ["0xaef63e8441987a5e9bf1d37ebb61d8855f405a98"],
    start: "2025-04-14",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "origami-tech-perps": {
    addresses: ["0x9b451f8941240db8bedc99bff8917a2ed9550074"],
    start: "2025-11-07",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "cwallet-perps": {
    addresses: ["0xb977b6625dfe3d26eefa4ac6f99ada6546586962"],
    start: "2025-08-12",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "cipher-perps": {
    addresses: ["0x32f6940795d6d484a6d29b6b628ebaff80a0c779"],
    start: "2025-04-15",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "vergex-perps": {
    addresses: ["0x891dc6f05ad47a3c1a05da55e7a7517971faaf0d"],
    start: "2025-11-14",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "jester-perps": {
    addresses: ["0x786a53cbf73dd90fd6f2b4cf9514b60c8411dca7"],
    start: "2025-06-17",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "evplusai-perps": {
    addresses: ["0xc1a2f762f67af72fd05e79afa23f8358a4d7dbaf"],
    start: "2025-02-23",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "mmt-perps": {
    addresses: ["0xdc29d8532fb6f263e236b304c4b3349cc301048b"],
    start: "2026-03-06",
    methodology: {
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "trasia-perps": {
    addresses: ["0xa9300365e8f6d0112a756c98f9acfc3543b295c0"],
    start: "2026-06-03",
    methodology: {
      Fees: "Builder code fees paid by users on Hyperliquid perps trades routed through Trasia Perps.",
      Revenue: "Builder code fees collected by Trasia Perps from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Trasia Perps from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "profunding": {
    // ProFunding (https://profunding.pro) builder code on Hyperliquid,
    // lowercased to match HL's builder_fills files.
    addresses: ["0x0078f290838ee72228944a716145aad0f2a384d5"],
    // First day the ProFunding app attached its HL builder code
    // (mandatory approval at login shipped 2026-02-22).
    start: "2026-02-22",
    methodology: {
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through ProFunding's funding-rate arbitrage terminal (manual delta-neutral trades, TWAP execution, and autopilot).",
      Revenue: "Builder code fees collected by ProFunding from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by ProFunding from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  // CCXT trading library builder code (HyperTracker public builder registry,
  // refCode "CCXT1", joined 2025-07-16). ~$310k of accrued builder fees on
  // HyperCore, not tracked by any existing config.
  "ccxt-perps": {
    addresses: ["0x6530512a6c89c7cfcebc3ba7fcd9ada5f30827a6"],
    start: "2025-07-16",
    methodology: {
      Fees: "Builder code fees paid by users trading Hyperliquid perps via CCXT.",
      Revenue: "Builder code fees collected by CCXT from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by CCXT from Hyperliquid perps trades.",
    },
  },
  // Owly.fi asset-management / copy-trading app on Hyperliquid (app.owly.fi;
  // HyperTracker public builder registry, joined 2025-12-17). Untracked builder.
  "owly-fi-perps": {
    addresses: ["0x2e2e7c7696134f740aea7242a55b55d5cf769fab"],
    start: "2025-12-17",
    methodology: {
      Fees: "Builder code fees paid by users trading Hyperliquid perps via Owly.fi.",
      Revenue: "Builder code fees collected by Owly.fi from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Owly.fi from Hyperliquid perps trades.",
    },
  },
  "trending-trading": {
    addresses: ["0xde579b19e57fa3e83305ebb50033b25c7f6ea2e8"],
    start: "2026-07-21",
    methodology: {
      Fees: "Trading fees paid by users when executing perps through the Trending interface on Hyperliquid.",
      Revenue: "Builder fees collected by Trending for trades executed through its non-custodial interface.",
      ProtocolRevenue: "Builder fees collected by Trending for trades executed through its non-custodial interface.",
    },
    breakdownFees: true,
  },
  "midas-perps": {
    // Midas (midasmarkets.xyz) builder code, lowercased to match HL's builder_fills files.
    addresses: ["0x990a91cb54c6db7037d3f8105e848c635d4d909f"],
    // First day with builder fills for this code, verified against
    // stats-data.hyperliquid.xyz/Mainnet/builder_fills (nothing before this date).
    start: "2026-01-15",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 equity markets) routed through Midas' AI trading app.",
      // Rate is descriptive only: fees are summed from the per-fill `builder_fee`
      // column, not computed from this number. 0.05% is the rate observed across
      // every fill in the builder_fills data, and sits under Hyperliquid's builder
      // cap of 0.1% perps / 1% spot
      // (https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes).
      Fees: "Builder code fees (0.05%) paid by users on Hyperliquid perps trades executed through Midas.",
      Revenue: "Builder code fees collected by Midas from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Midas from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "mixin-perps": {
    // Mixin Perps builder address, lowercased to match Hyperliquid's builder_fills files.
    addresses: ["0x19c31e9a31f75e14d5dd0d490303b08350d702b9"],
    // First archived fill date; the previous day has no builder_fills file.
    start: "2026-07-17",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades routed through Mixin Perps' builder code.",
      Fees: "Builder code revenue from Hyperliquid Perps Trades.",
      Revenue: "Builder code revenue from Hyperliquid Perps Trades.",
      ProtocolRevenue: "Builder code revenue from Hyperliquid Perps Trades.",
    },
    breakdownFees: true,
  },
  "quote": {
    addresses: ["0x459b632f49023881cd45d8f0003297ebe16a13d6"],
    start: "2026-07-30",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) executed through Quote.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades executed through Quote.",
      Revenue: "Builder code fees collected by Quote from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Quote from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "watchcrypto": {
    // The builder code moved to a dedicated wallet on 2026-10-08 (the old wallet
    // had no fills that day). Daily fills, old wallet:
    // https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0xd11825808d42cf05845308f7c7b295e912a28398/20260913.csv.lz4
    // New wallet: the same path under 0xc4354257624d8fc9298897a16dc101eb0381e94c from its first fill.
    addresses: [
      { address: "0xd11825808d42cf05845308f7c7b295e912a28398", end: "2026-10-07" },
      { address: "0xc4354257624d8fc9298897a16dc101eb0381e94c", start: "2026-10-08" },
    ],
    start: "2026-09-11",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through WatchCrypto's trading terminal.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through WatchCrypto; excludes Hyperliquid exchange trading fees.",
      Revenue: "Builder code fees collected by WatchCrypto from Hyperliquid perpetual trades.",
      ProtocolRevenue: "Builder code fees collected by WatchCrypto from Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
  "coindcx-perps": {
    // CoinDCX exchange app (https://coindcx.com), separate from its Okto wallet listed as okto-wallet; address labelled CoinDCX on https://www.flowscan.xyz/builders
    addresses: ["0x7cc0fd2b76835ab96aa4a3501a9f65e75677e781"],
    start: "2026-01-07",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through CoinDCX.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through CoinDCX.",
      Revenue: "Builder code fees collected by CoinDCX from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by CoinDCX from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "bitget-wallet-perps": {
    // Bitget Wallet (https://web3.bitget.com); address labelled Bitget Wallet on https://www.flowscan.xyz/builders
    addresses: ["0xdf39721d2c4fc0fedc92c68e3879ba594bb64750"],
    start: "2025-10-29",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Bitget Wallet.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Bitget Wallet.",
      Revenue: "Builder code fees collected by Bitget Wallet from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Bitget Wallet from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "hyperlink-perps": {
    // HyperLink prime broker (https://www.hyperlink.xyz), routes its clients' orders from one account and charges almost no builder fee; address labelled HyperLink on https://www.flowscan.xyz/builders
    addresses: ["0xe66eafbfe28155cc735170317ae5d0bf818f68ef"],
    start: "2026-06-06",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through HyperLink.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through HyperLink.",
      Revenue: "Builder code fees collected by HyperLink from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by HyperLink from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "borsa-perps": {
    // Borsa trading terminal (https://www.borsa.cc); address labelled Borsa on https://www.flowscan.xyz/builders
    addresses: ["0x74c362cd3a141769f38c48d66ee51b1938ea4bd0"],
    start: "2026-02-09",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Borsa.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Borsa.",
      Revenue: "Builder code fees collected by Borsa from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Borsa from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "truenorth-perps": {
    // TrueNorth agentic brokerage (https://truenorth.xyz), charges a 0% builder fee; address labelled TrueNorth on https://www.flowscan.xyz/builders
    addresses: ["0x30599f69164b854a2c10ada95e5cd219b72d5216"],
    start: "2026-06-02",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through TrueNorth.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through TrueNorth.",
      Revenue: "Builder code fees collected by TrueNorth from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by TrueNorth from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "velo-data-perps": {
    // Velo data and trading terminal (https://velo.xyz); address labelled Velo on https://www.flowscan.xyz/builders
    addresses: ["0x5d3551942be7630a9b988a32208ac9c1d1a49ce6"],
    start: "2025-12-08",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Velo.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Velo.",
      Revenue: "Builder code fees collected by Velo from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Velo from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "slash-trade-perps": {
    // Slash Trade Telegram bot (https://slash.trade); address labelled Slash Trade on https://www.flowscan.xyz/builders
    addresses: ["0xaf69b1587b87c78409e5a20c3fd5f1ca386fd350"],
    start: "2025-03-19",
    deadFrom: "2026-05-02", // no builder fills since 2026-05-01
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Slash Trade.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Slash Trade.",
      Revenue: "Builder code fees collected by Slash Trade from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Slash Trade from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "topnod-perps": {
    // TopNod wallet (https://topnod.com); address labelled TopNod on https://www.flowscan.xyz/builders
    addresses: ["0x2c22225424e6e2bf39008c41be148e70cf8e0193"],
    start: "2026-04-01",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through TopNod.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through TopNod.",
      Revenue: "Builder code fees collected by TopNod from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by TopNod from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "aura-money-perps": {
    // Aura trading app (https://aura.money); address labelled Aura on https://www.flowscan.xyz/builders
    addresses: ["0xee41f05496bc30dbd29c96bc31283c7e9f062192"],
    start: "2025-07-08",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Aura.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Aura.",
      Revenue: "Builder code fees collected by Aura from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Aura from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "pocket-protector-perps": {
    // Pocket Protector Telegram bot (https://www.pocketprotector.xyz); address labelled Pocket Protector on https://www.flowscan.xyz/builders
    addresses: ["0x7151a036313eee8aa9bc45d0969ca0e1637aad3c"],
    start: "2025-03-20",
    deadFrom: "2025-08-02", // no builder fills since 2025-08-01, its perps bot moved to dYdX
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Pocket Protector.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Pocket Protector.",
      Revenue: "Builder code fees collected by Pocket Protector from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Pocket Protector from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "zerion-perps": {
    // Zerion wallet (https://zerion.io); address labelled Zerion on https://www.flowscan.xyz/builders
    addresses: ["0x0101fe18daad2b57359d89358a4cf069c7870162"],
    start: "2026-01-30",
    deadFrom: "2026-05-06", // no builder fills since 2026-05-05
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Zerion.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Zerion.",
      Revenue: "Builder code fees collected by Zerion from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Zerion from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "dapital-perps": {
    // Dapital social trading app (https://dapital.xyz); address labelled Dapital on https://www.flowscan.xyz/builders
    addresses: ["0x82466dfb172c7014c2987f00cf2539caed4c5909"],
    start: "2026-04-06",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Dapital.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Dapital.",
      Revenue: "Builder code fees collected by Dapital from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Dapital from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "purrps": {
    // Purrps trading frontend (https://purrps.trade); address labelled Purrps on https://www.flowscan.xyz/builders
    addresses: ["0x038a9e6803ba93d57d562e667efc35e6c0d2adef"],
    start: "2026-01-20",
    deadFrom: "2026-04-07", // no builder fills since 2026-04-06
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Purrps.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Purrps.",
      Revenue: "Builder code fees collected by Purrps from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Purrps from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "pluto-perps": {
    // Pluto mobile trading app by Ellipsoid Labs (https://tradepluto.com); address labelled Pluto on https://www.flowscan.xyz/builders
    addresses: ["0xcdde3cdada126e2dcb1faea51a1155e306c692f5"],
    start: "2025-05-26",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Pluto.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Pluto.",
      Revenue: "Builder code fees collected by Pluto from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Pluto from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "fan-app-perps": {
    // Fan App (https://docs.fan.fun); address labelled Fan App on https://www.flowscan.xyz/builders
    addresses: ["0xbbbbbbe4126c0bbc6a209faa60b67f17b10dea86"],
    start: "2025-08-21",
    deadFrom: "2026-04-09", // no builder fills since 2026-04-08
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Fan App.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Fan App.",
      Revenue: "Builder code fees collected by Fan App from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Fan App from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "sendai-perps": {
    // Sendai, matched by name only to SendAI (https://www.sendai.fun); address labelled Sendai on https://www.flowscan.xyz/builders
    addresses: ["0xd58ee5dc9cb03df60843c6234644aa535b08a8b9"],
    start: "2026-02-11",
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Sendai.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Sendai.",
      Revenue: "Builder code fees collected by Sendai from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Sendai from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "limits-perps": {
    // Limits smart limit orders (https://limits.trade); address labelled Limits on https://www.flowscan.xyz/builders
    addresses: ["0x746337a98821e1e38aa2bad0e77900d98b80609e"],
    start: "2025-08-21",
    deadFrom: "2026-02-01", // no builder fills since 2026-01-31
    methodology: {
      Volume: "Notional volume of Hyperliquid perps trades (including HIP-3 markets) placed through Limits.",
      Fees: "Builder code fees paid by users on Hyperliquid perps trades placed through Limits.",
      Revenue: "Builder code fees collected by Limits from Hyperliquid perps trades.",
      ProtocolRevenue: "Builder code fees collected by Limits from Hyperliquid perps trades.",
    },
    breakdownFees: true,
  },
  "truemarketsco-perps": {
    // True Markets (https://truemarkets.co), a non-custodial trading venue whose app routes
    // Hyperliquid orders (crypto perps, HIP-3 stock perps and spot) with this builder code on top of Hyperliquid's own fees.
    // Sampled fills show 0.05% on perps (incl. HIP-3) and 0.20% on spot.
    // Verifiable: builder field of True Markets orders; the address's Hyperliquid `referral` state (builderRewards).
    addresses: ["0x7bc2baaf2c79d9be1f5c327b5fb5325583604734"],
    // Earliest positive public archive: https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x7bc2baaf2c79d9be1f5c327b5fb5325583604734/20260713.csv.lz4
    start: "2026-07-13",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through True Markets with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through True Markets; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through True Markets, all kept by True Markets.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through True Markets, all kept by True Markets.",
    },
    breakdownFees: true,
  },
  "byte-perps": {
    // BYTE (https://beta.byte.bingo, https://x.com/bytebingo), a non-custodial venue for tokenized
    // securities and on-chain trading: token launches, bonding-curve/Uniswap V4 spot, and Hyperliquid
    // perps routed from the same account. Its Hyperliquid perp orders carry this builder code at 5 bps
    // (VITE_HL_BUILDER_FEE_BPS=5 in the app). Verifiable: the builder field of BYTE orders; the address's
    // Hyperliquid `referral` state (builderRewards). BYTE has no TVL; fees and volume only.
    addresses: ["0xCD967256c90B31baB12dfE6701e06C81B1284Bc5"],
    // first day with a builder_fills file for this address; Hyperliquid keeps roughly the last 15 days
    start: "2026-11-15",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through BYTE with its builder code.",
      Fees: "Builder code fees (5 bps) paid by users on Hyperliquid perpetual trades placed through BYTE; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through BYTE, all kept by BYTE.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through BYTE, all kept by BYTE.",
    },
    breakdownFees: true,
  },
  "whenly-perps": {
    // Whenly (https://whenly.trade, https://x.com/whenly_trade), a self-custodial Hyperliquid trading terminal with
    // automated trading rules. Users approve a builder fee of up to 0.05% to this address; terminal orders carry 0.025%
    // on top of Hyperliquid's own fees (spot: sells only).
    // Verifiable: the builder field of Whenly orders; the address's Hyperliquid `referral` state (builderRewards); it is
    // the builder address in the app's production bundle and is printed in its docs (https://whenly.trade/docs/enable-trading).
    addresses: ["0x1dfcd29ed6652e1ac7f445241aafb45430b7e423"],
    // first day with a builder_fills file for this address
    start: "2026-11-01",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Whenly with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Whenly; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through Whenly, paid to Whenly's builder address.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through Whenly, paid to Whenly's builder address.",
    },
    breakdownFees: true,
  },
  "together-fun": {
    // Together.fun (https://together.fun), a social trading app on Hyperliquid; the builder holds referral code TOGETHERFUN
    addresses: ["0xcbc3432b83f7e5b27f01315d5fbc335b93ec7fcc"],
    start: "2026-09-14",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through Together.fun with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Together.fun; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through Together.fun, all kept by Together.fun.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through Together.fun, all kept by Together.fun.",
    },
    breakdownFees: true,
  },
  "apexl4": {
    // ApexL4 (https://apexl4.trade, https://x.com/ApexL4Trade), a non-custodial Hyperliquid L1 whale orderflow terminal
    // and 1-click execution interface covering crypto perps and HIP-3 stock/macro perps. Users approve a builder fee cap
    // of 0.05% to this address; terminal orders carry 0.015%-0.05% on top of Hyperliquid's own fees.
    // Verifiable: public open-source signer (https://github.com/apexl4/client-signer), the address's Hyperliquid
    // `referral` state (builderRewards), and https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0x2336f2c972b41e12a76c2044d1b49c1f8d225117/20261207.csv.lz4
    addresses: ["0x2336f2c972b41e12a76c2044d1b49c1f8d225117"],
    start: "2026-12-07",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades (including HIP-3 markets) placed through ApexL4 with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through ApexL4; excludes Hyperliquid's own trading fees and HIP-3 deployer fees.",
      Revenue: "Builder code fees received by ApexL4's builder account on Hyperliquid perpetual trades, before any referral payouts.",
      ProtocolRevenue: "Builder code fees received by ApexL4's builder account on Hyperliquid perpetual trades, before any referral payouts.",
    },
    breakdownFees: true,
  },
  "kurai-perps": {
    // Kurai (https://kurai.trade), a self-custodial Hyperliquid trading terminal in the browser. Builder fee 0.025%.
    addresses: ["0x3de3b696fbb835d573d69e29f4050f6a987748ff"],
    // first day with a builder_fills file for this address
    start: "2026-11-12",
    methodology: {
      Volume: "Notional volume of Hyperliquid perpetual trades placed through Kurai with its builder code.",
      Fees: "Builder code fees paid by users on Hyperliquid perpetual trades placed through Kurai; excludes Hyperliquid's own trading fees.",
      Revenue: "Builder code fees on Hyperliquid perpetual trades placed through Kurai, paid to Kurai's builder address.",
      ProtocolRevenue: "Builder code fees on Hyperliquid perpetual trades placed through Kurai, paid to Kurai's builder address.",
    },
    breakdownFees: true,
  },
  "arkk-perps": {
    addresses: ["0x6846cd9c426054103eea9dac05ca5d620c4b5d29"],
    start: "2026-12-10",
    market: "perps",
    methodology: {
      Volume:
        "Notional volume of Hyperliquid perpetual trades routed through Arkk with its builder code.",
      Fees:
        "Builder code fees (0.05%) paid by users on Hyperliquid perpetual trades executed through Arkk; excludes Hyperliquid base trading fees.",
      Revenue:
        "Gross builder code fees collected by Arkk from Hyperliquid perpetual trades.",
      ProtocolRevenue:
        "Gross builder code fees collected by Arkk from Hyperliquid perpetual trades.",
    },
    breakdownFees: true,
  },
};


interface ValidatorConfig {
  addressesOrNames: string[];
  methodology?: any;
}

// Validators staking adapter configs: protocol name -> config
const validatorConfigs: Record<string, ValidatorConfig> = {
  "flowdex": {
    addressesOrNames: ['0x8f02ade62c1c1cf34daa855ccf1245aaf90d3056'],
  },
  "validao": {
    addressesOrNames: ['0x000000000056f99d36b6f2e0c51fd41496bbacb8'],
  },
  "hyper-foundation": {
    addressesOrNames: [
      '0x5ac99df645f3414876c816caa18b2d234024b487', // Hyper Foundation 1
      '0xa82fe73bbd768bc15d1ef2f6142a21ff8bd762ad', // Hyper Foundation 2
      '0x80f0cd23da5bf3a0101110cfd0f89c8a69a1384d', // Hyper Foundation 3
      '0xdf35aee8ef5658686142acd1e5ab5dbcdf8c51e8', // Hyper Foundation 4
      '0x66be52ec79f829cc88e5778a255e2cb9492798fd', // Hyper Foundation 5
    ],
  },
  "purrposeful": {
    addressesOrNames: ['0xf8efb4cb844a8458114994203d7b0bfe2422a288'],
  },
  "Kinetiq-Hyperion": {
    addressesOrNames: ['0xeeee86f718f9da3e7250624a460f6ea710e9c006'], // Kinetiq x Hyperion validator (previously duplicated Purrposeful's 0xf8efb4… address)
  },
  "Nansen-HypurrCollective": {
    addressesOrNames: ['0xb8f45222a3246a2b0104696a1df26842007c5bc5'],
  },
  "LiquidSpirit-Hydromancer-RektGang": {
    addressesOrNames: ['0xb00c116f72eb55f52ca80196b63014a42cc72de1'],
  },
  "axsn": {
    addressesOrNames: ['0xe45c96a6a32318e5df7347477963bf0de38ff7ff'],
  },
  "galaxy-digital": {
    addressesOrNames: ['0xc75a3fc98b0e1af7a95b6a720adf2e23806d2c7b'],
  },
  "cp0x": {
    addressesOrNames: ['0xc56d0c8ae0c387b439226387c54dbedb0aededfb'],
  },
  "red-pond": {
    addressesOrNames: ['0xb01934de2e25e57a6a91b3411a7544be2e06f392'],
  },
  "hypurrscanning": {
    addressesOrNames: ['0xabcdeff4b3727b83a23697500eef089020df2cd2'],
  },
  "infinitefieldxyz": {
    addressesOrNames: ['0xa23b4556090260828ff3f939d2dbdd4f318b5f1f'],
  },
  "hyperstake": {
    addressesOrNames: ['0x8b8c3966870321866e7b7091c382308a6a97e9b1'],
  },
  "Imperator-HypeRPC": {
    addressesOrNames: ['0x8a5dbdf69b282bf2e8fb9f29fd34891f79c5dfd4'],
  },
  "HyperCN-hlscan": {
    addressesOrNames: ['0x68e6b8995d0ea3ebe829bd66e9437eaf536aff9c'],
  },
  "hypurr-corea": {
    addressesOrNames: ['0x65baa675fa9e5f6c7ae4541ebdb16c526de06f1f'],
  },
  "cmi-hype-staking": {
    addressesOrNames: ['0x4e256d24da830290d10f425b44f3e9439394385a'],
  },
  "Hyperbeat-P2P-Hypio": {
    addressesOrNames: ['0x497beec89958848126c2ea65934ce430e1410ad2'],
  },
  "USDT0-Luganodes": {
    addressesOrNames: ['0x48f1da3e3ec2814fbb3dcf57125001089b067402'],
  },
  "anchorage-by-figment": {
    addressesOrNames: ['0x420a4ed7b6bb361da586868adec2f2bb9ab75e66'],
  },
  "alphaticks": {
    addressesOrNames: ['0x3e5b2598a32ebf003ad5a7254faa3d04ff41d9fe'],
  },
  "bitwise-hl-staking": {
    addressesOrNames: ['0x30c66ebc7f5ef4f340b424a26e4d944f60129815'],
  },
  "b-harvest": {
    addressesOrNames: ['0x15458aed3c7a49b215fbfa863c6ff550c31e1a31'],
  },
  "meria": {
    addressesOrNames: [
      '0x950f8dd5e5030e1fa6ad2cdc4295809d185925d0', // Meria
      '0x914d7f841b5ee14d1cd3852c7b2601b6ff6a8c52', // Enigma-Hypedexer-Meria-HypurrFi
    ],
  },
  "hyperliquid-strategies-staking": {
    // "Hyperliquid Strategies x Unit" validator, run by Hyperliquid Strategies Inc
    // (NASDAQ: PURR) — the largest publicly listed HYPE treasury company — with Unit Labs.
    // Largest HYPE validator not yet tracked by any staking adapter (~22.5M HYPE).
    addressesOrNames: ['0xd6a72f04b9868d5d6050376d5d7b729f47305cec'],
  },
}

// HIP3 deployer dex configs: protocol name -> { dexId, start, methodology }
const hip3DexConfigs: Record<string, { dexId: string; start: string; deadFrom?: string; methodologyName: string; note?: string }> = {
  // Tether-backed Dreamcash kept its main frontend but retired the CASH
  // HIP-3 market once USDC became the dominant Hyperliquid quote asset,
  // making a USDT-quoted deployer market unviable. Last fees 2026-07-02.
  "dreamcash-markets": { dexId: "cash", start: "2026-01-20", deadFrom: "2026-07-03", methodologyName: "Dreamcash" },
  "entropy": { dexId: "io", start: "2026-08-19", methodologyName: "Entropy" },
  // Felix, the first HIP-3 platform on Hyperliquid, announced its shutdown
  // on 2026-06-19 with all perp markets liquidated (Felix's CDP/Vaults/USDhl
  // products are unrelated and still live).
  "felix-perp": { dexId: "flx", start: "2025-11-13", deadFrom: "2026-06-20", methodologyName: "Felix protocol" },
  "hyena": { dexId: "hyna", start: "2025-12-01", methodologyName: "Based and Ethena teams" },
  // "kinetiq-markets" fees/volume is handled by the standalone dexs/kinetiq-markets.ts (HIP-3 dex "mkts");
  // its builder codes are in the standalone dexs/kinetiq-interface.ts (perps) and dexs/kinetiq-interface-spot.ts
  "tradexyz": { dexId: "xyz", start: "2025-11-01", methodologyName: "Trade.xyz", note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data." },
  // Ventuals shut down 2026-06-19, halting all HIP-3 markets (incl. its
  // OPENAI/ANTHROPIC pre-IPO perps) and settling every open position.
  "ventuals": { dexId: "vntl", start: "2025-11-13", deadFrom: "2026-06-20", methodologyName: "Ventuals" },
  "paragon": { dexId: "para", start: "2026-03-30", methodologyName: "Paragon" },
};

// HIP3 deployer OI configs: protocol name -> dexId
const hip3OiConfigs: Record<string, string> = {
  "dreamcash-markets-oi": "cash",
  "entropy-oi": "io",
  "felix-perp-oi": "flx",
  "hyena-oi": "hyna",
  "kinetiq-markets-oi": "mkts",
  "tradexyz-oi": "xyz",
  "ventuals-oi": "vntl",
  "paragon-oi": "para",
};

function hip3Methodology(name: string) {
  return {
    Fees: `Trading fees paid by users on Hyperliquid markets deployed by ${name}.`,
    Revenue: 'Half of the fees goes to the protocol and rest to hyperliquid',
    ProtocolRevenue: 'All the revenue goes to the protocol.',
  };
}

// Builders are split into one listing per market. Each builderConfigs entry is the builder's perps listing
// (its outcome listing for outcome-only builders); these are the builder's other markets, reusing its addresses
// and settings. Spot and perps listings start with the builder, outcome listings no earlier than HIP-4 (2026-05-02).
const builderMarketListings: Record<string, { builder: string; market: HyperliquidBuilderMarketV2; start: string; deadFrom?: string; note?: string }> = {
  "ditto-spot": { builder: "ditto-perps", market: "spot", start: "2026-09-30" },
  "alphapilot-spot": { builder: "alphapilot", market: "spot", start: "2025-08-01" },
  "aura-money-outcome": { builder: "aura-money-perps", market: "outcome", start: "2026-05-04" },
  "aura-money-spot": { builder: "aura-money-perps", market: "spot", start: "2026-03-24" },
  "based-app-spot": { builder: "based-app", market: "spot", start: "2025-07-08" },
  "based-app-outcome": { builder: "based-app", market: "outcome", start: "2026-05-02", deadFrom: "2026-11-04" }, // deprecated by the team, no longer maintained
  // first day with spot fills carrying the code
  "bitso-onchain-spot": { builder: "bitso-onchain-perps", market: "spot", start: "2026-07-28" },
  "blockchain-wallet-spot": { builder: "blockchain-wallet-perps", market: "spot", start: "2026-05-02" },
  "bloxwap-outcome": { builder: "bloxwap-perps", market: "outcome", start: "2026-05-02" },
  "borsa-outcome": { builder: "borsa-perps", market: "outcome", start: "2026-05-02" },
  "borsa-spot": { builder: "borsa-perps", market: "spot", start: "2026-02-08" },
  "bullpenfi-spot": { builder: "bullpenfi-perps", market: "spot", start: "2025-03-25" },
  "ccxt-spot": { builder: "ccxt-perps", market: "spot", start: "2025-07-16" },
  "cipher-spot": { builder: "cipher-perps", market: "spot", start: "2025-04-15" },
  "cipher-outcome": { builder: "cipher-perps", market: "outcome", start: "2026-05-02" },
  "coin98-spot": { builder: "coin98-perps", market: "spot", start: "2025-09-26" },
  // disabled, do not re-add: cro.trade's HIP-4 outcome product is now inactive and its builder code shows $0 outcome volume since launch (#10115)
  // "cro-trade-outcome": { builder: "cro-trade-perps", market: "outcome", start: "2026-05-02" },
  "defiapp-spot": { builder: "defiapp-perps", market: "spot", start: "2025-03-24" },
  "dexari-spot": { builder: "dexari", market: "spot", start: "2025-01-28" },
  "dexly-trade-spot": { builder: "dexly-trade", market: "spot", start: "2026-02-01" },
  "dexly-trade-outcome": { builder: "dexly-trade", market: "outcome", start: "2026-05-02" },
  "dreamcash-spot": { builder: "dreamcash", market: "spot", start: "2025-06-12" },
  "dreamcash-outcome": { builder: "dreamcash", market: "outcome", start: "2026-05-02" },
  "evplusai-spot": { builder: "evplusai-perps", market: "spot", start: "2025-02-23" },
  "fan-app-spot": { builder: "fan-app-perps", market: "spot", start: "2025-09-06" },
  "floatout-outcome": { builder: "floatout", market: "outcome", start: "2026-05-05" },
  "fomo-spot": { builder: "fomo-perps", market: "spot", start: "2025-08-01" },
  "fomo-outcome": { builder: "fomo-perps", market: "outcome", start: "2026-05-02" },
  "gdex-outcome": { builder: "gdex-perps", market: "outcome", start: "2026-05-05" },
  "gemwallet-spot": { builder: "gemwallet-perps", market: "spot", start: "2025-08-01" },
  "grider-spot": { builder: "grider-perps", market: "spot", start: "2026-03-08" },
  "gtr-trade-spot": { builder: "gtr-trade-perps", market: "spot", start: "2025-06-17" },
  "gtr-trade-outcome": { builder: "gtr-trade-perps", market: "outcome", start: "2026-05-02" },
  "hbank-spot": { builder: "hbank-perps", market: "spot", start: "2026-04-14" },
  "hbank-outcome": { builder: "hbank-perps", market: "outcome", start: "2026-05-02" },
  "hyperbeat-liquidbank-spot": { builder: "hyperbeat-liquidbank-perps", market: "spot", start: "2026-02-09" },
  "hyperbeat-liquidbank-outcome": { builder: "hyperbeat-liquidbank-perps", market: "outcome", start: "2026-05-02" },
  "hyperdash-spot": { builder: "hyperdash", market: "spot", start: "2025-01-05" },
  "hyperdash-outcome": { builder: "hyperdash", market: "outcome", start: "2026-05-02" },
  "hyperlink-spot": { builder: "hyperlink-perps", market: "spot", start: "2026-06-08" },
  "hypersight-spot": { builder: "hypersight", market: "spot", start: "2026-06-01" },
  "hypersight-outcome": { builder: "hypersight", market: "outcome", start: "2026-06-01" },
  "hyperx-spot": { builder: "hyperx-perps", market: "spot", start: "2025-04-17" },
  "hyprearn-spot": { builder: "hyprearn-perps", market: "spot", start: "2025-09-01" },
  "infinex-spot": { builder: "infinex-perps", market: "spot", start: "2025-08-18" },
  "infinex-outcome": { builder: "infinex-perps", market: "outcome", start: "2026-05-02" },
  "katoshi-spot": { builder: "katoshi-perps", market: "spot", start: "2025-08-01" },
  "legend-trade-spot": { builder: "legend-trade", market: "spot", start: "2026-01-29" },
  "liminal-spot": { builder: "liminal-perps", market: "spot", start: "2025-07-20" },
  "limits-spot": { builder: "limits-perps", market: "spot", start: "2025-12-09" },
  "liquid-spot": { builder: "liquid-perps", market: "spot", start: "2025-06-12" },
  "liquid-outcome": { builder: "liquid-perps", market: "outcome", start: "2026-05-02" },
  "liquidiction-perps": { builder: "liquidiction", market: "perps", start: "2026-05-02" },
  "lit-trade-spot": { builder: "lit-trade", market: "spot", start: "2025-08-01" },
  "lootbase-spot": { builder: "lootbase", market: "spot", start: "2025-02-05" },
  "metascalp-spot": { builder: "metascalp-perps", market: "spot", start: "2025-09-11" },
  "metascalp-outcome": { builder: "metascalp-perps", market: "outcome", start: "2026-05-02" },
  "midas-spot": { builder: "midas-perps", market: "spot", start: "2026-01-15" },
  // first day with spot fills carrying the code (sells only pay the builder fee)
  "mojo-spot": { builder: "mojo-perps", market: "spot", start: "2026-08-26" },
  "moonbot-spot": { builder: "moonbot", market: "spot", start: "2025-08-01" },
  "moonbot-outcome": { builder: "moonbot", market: "outcome", start: "2026-05-02" },
  "moontrader-spot": { builder: "moontrader-perps", market: "spot", start: "2025-09-01" },
  "nansen-outcome": { builder: "nansen-perps", market: "outcome", start: "2026-05-04" },
  "ohayo-spot": { builder: "ohayo-perps", market: "spot", start: "2026-03-15" },
  "okto-wallet-spot": { builder: "okto-wallet", market: "spot", start: "2024-10-28" },
  "omni-terminal-spot": { builder: "omni-terminal", market: "spot", start: "2026-02-26" },
  "omni-terminal-outcome": { builder: "omni-terminal", market: "outcome", start: "2026-05-02" },
  "onekey-spot": { builder: "onekey-perps", market: "spot", start: "2025-08-20" },
  "onyx-spot": { builder: "onyx-perps", market: "spot", start: "2025-08-29" },
  "onyx-outcome": { builder: "onyx-perps", market: "outcome", start: "2026-05-02" },
  "origami-tech-spot": { builder: "origami-tech-perps", market: "spot", start: "2025-11-07" },
  "outcome-xyz-perps": { builder: "outcome-xyz", market: "perps", start: "2026-05-02" },
  "outcome-xyz-spot": { builder: "outcome-xyz", market: "spot", start: "2026-05-02" },
  "owly-fi-spot": { builder: "owly-fi-perps", market: "spot", start: "2025-12-17" },
  "perpflow-spot": { builder: "perpflow", market: "spot", start: "2025-07-26" },
  "perpflow-outcome": { builder: "perpflow", market: "outcome", start: "2026-05-02" },
  "perpmate-spot": { builder: "perpmate", market: "spot", start: "2025-09-04" },
  "perpmate-outcome": { builder: "perpmate", market: "outcome", start: "2026-05-02" },
  "phantom-spot": { builder: "phantom-perps", market: "spot", start: "2025-07-08" },
  "phantom-outcome": { builder: "phantom-perps", market: "outcome", start: "2026-05-02" },
  "pluto-spot": { builder: "pluto-perps", market: "spot", start: "2025-05-26" },
  "pocket-universe-spot": { builder: "pocket-universe-perps", market: "spot", start: "2026-08-05" },
  "profunding-spot": { builder: "profunding", market: "spot", start: "2026-02-22" },
  "purrps-spot": { builder: "purrps", market: "spot", start: "2026-01-20" },
  "pvp-trade-spot": { builder: "pvp-trade", market: "spot", start: "2024-10-27" },
  "quote-spot": { builder: "quote", market: "spot", start: "2026-07-30" },
  // the day of RXN's first outcome fill carrying its builder code; outcome orders carry the same code as its perps
  "rxn-outcome": { builder: "rxn", market: "outcome", start: "2026-11-17" },
  "sendai-outcome": { builder: "sendai-perps", market: "outcome", start: "2026-05-02" },
  "sendai-spot": { builder: "sendai-perps", market: "spot", start: "2026-04-15" },
  "silhouette-naked-spot": { builder: "silhouette-naked", market: "spot", start: "2026-01-16" },
  "splashos-spot": { builder: "splashos-perps", market: "spot", start: "2025-06-04" },
  "stablejack-spot": { builder: "stablejack-perps", market: "spot", start: "2026-06-17" },
  "stratium-perps": { builder: "stratium", market: "perps", start: "2026-05-08" },
  "stratium-spot": { builder: "stratium", market: "spot", start: "2026-05-08" },
  "supercexy-spot": { builder: "supercexy", market: "spot", start: "2025-07-12" },
  "superstack-spot": { builder: "superstack", market: "spot", start: "2025-10-28" },
  "superx-spot": { builder: "superx", market: "spot", start: "2025-04-15" },
  "supurr-spot": { builder: "supurr-perps", market: "spot", start: "2025-09-19" },
  "supurr-outcome": { builder: "supurr-perps", market: "outcome", start: "2026-05-02" },
  "sushi-spot": { builder: "sushi-perps", market: "spot", start: "2025-03-30" },
  "tradoor-outcome": { builder: "tradoor-perps", market: "outcome", start: "2026-05-02" },
  "tria-spot": { builder: "tria-perps", market: "spot", start: "2026-01-27" },
  "truemarketsco-spot": { builder: "truemarketsco-perps", market: "spot", start: "2026-07-13" },
  "truenorth-outcome": { builder: "truenorth-perps", market: "outcome", start: "2026-08-29" },
  "truenorth-spot": { builder: "truenorth-perps", market: "spot", start: "2026-06-02" },
  "unigox-spot": { builder: "unigox-perps", market: "spot", start: "2025-09-01" },
  "valiant-outcome": { builder: "valiant-perps", market: "outcome", start: "2026-05-02" },
  "velo-data-spot": { builder: "velo-data-perps", market: "spot", start: "2025-12-19" },
  "vergex-spot": { builder: "vergex-perps", market: "spot", start: "2025-11-14" },
  "wunder-spot": { builder: "wunder-perps", market: "spot", start: "2025-10-19" },
  "arkk-spot": { builder: "arkk-perps", market: "spot", start: "2026-12-23" },
};

// Build dexs protocols (builder + HIP3 dex)
const dexsProtocols: Record<string, any> = {};
for (const [name, config] of Object.entries(builderConfigs)) {
  dexsProtocols[name] = exportBuilderAdapterV2(config.addresses, {
    start: config.start,
    deadFrom: config.deadFrom,
    methodology: config.methodology,
    extraReturnFields: config.extraReturnFields,
    breakdownFees: config.breakdownFees,
    market: config.market ?? "perps",
    revenueToHolders: config.revenueToHolders,
  });
  if (config.note) dexsProtocols[name].note = config.note;
}
for (const [name, listing] of Object.entries(builderMarketListings)) {
  const builder = builderConfigs[listing.builder];
  dexsProtocols[name] = exportBuilderAdapterV2(builder.addresses, {
    start: listing.start,
    deadFrom: listing.deadFrom ?? builder.deadFrom,
    extraReturnFields: builder.extraReturnFields,
    breakdownFees: builder.breakdownFees,
    market: listing.market,
    revenueToHolders: builder.revenueToHolders,
  });
  if (listing.note) dexsProtocols[name].note = listing.note;
}
for (const [name, config] of Object.entries(hip3DexConfigs)) {
  dexsProtocols[name] = exportHIP3DeployerAdapter(config.dexId, {
    type: "dexs",
    start: config.start,
    deadFrom: config.deadFrom,
    methodology: hip3Methodology(config.methodologyName),
  });
  if (config.note) dexsProtocols[name].note = config.note;
}

// Build fees protocols (validators staking fees)
const feesValidators: Record<string, any> = {};
for (const [name, config] of Object.entries(validatorConfigs)) {
  feesValidators[name] = exportValidatorStakingAdapter(config);
}

// Build OI protocols (HIP3 OI)
const oiProtocols: Record<string, any> = {};
for (const [name, dexId] of Object.entries(hip3OiConfigs)) {
  oiProtocols[name] = exportHIP3DeployerAdapter(dexId, { type: "oi" });
}

// Default export: dexs (builder dexs + HIP3 dexs). Builders are also reached
// for the fees adapter type through this same default export, see the
// `factory/registry.ts` fees list which keeps `'hyperliquid'` as a fallback.
export const { protocolList, getAdapter } = createFactoryExports(dexsProtocols);
// Named export: validatorsFees (validator staking fees only)
export const validatorFees = createFactoryExports(feesValidators);
// Named export: oi (HIP3 open interest)
export const oi = createFactoryExports(oiProtocols);
