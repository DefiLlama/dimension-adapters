import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { addTokensReceived, getETHReceived, getSolanaReceived } from "../helpers/token";

// From its first transaction (2026-05-28 06:19 UTC) to 2026-07-14 ~10:00 UTC the per-swap SOL fee went to this wallet
// instead of 3kxSQy...; after that it only gets occasional plain transfers, which are not swap fees
const FEE_WALLET_2026 = '4DGMLhJqTBAB9xs1FodvXrfbdo5YqPSfDRaK1KZFXd1V';
const FEE_WALLET_2026_END = 1784073600; // 2026-07-15 00:00 UTC

const fetch: any = async (options: FetchOptions) => {
  const targets = [
    "3kxSQybWEeQZsMuNWMRJH4TxrhwoDwfv41TNMLRzFP5A",
    "BS3CyJ9rRC4Tp8G7f86r6hGvuu3XdrVGNVpbNM9U5WRZ",
    "4Lpvp1q69SHentfYcMBUrkgvppeEx6ovHCSYjg4UYXiq"
  ];
  if (options.startTimestamp < FEE_WALLET_2026_END) targets.push(FEE_WALLET_2026);

  const excludedWallets = [
    '3kxSQybWEeQZsMuNWMRJH4TxrhwoDwfv41TNMLRzFP5A',
    'BS3CyJ9rRC4Tp8G7f86r6hGvuu3XdrVGNVpbNM9U5WRZ',
    FEE_WALLET_2026,
  ];

  const dailyFees = await getSolanaReceived({
    // Exclude MevX fee wallets as senders, signers, and tx senders so self-swaps (including counterparty/relayer-paid txs) are not counted as fees
    blacklists: excludedWallets,
    blacklist_signers: excludedWallets,
    blacklist_tx_senders: excludedWallets,
    options,
    targets,
  });
  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

// BSC fee wallets, as in dexs/mevx.ts: each MevX bot trade pays its fee to 0xE22B05... (0x0422B4... from 2026-05-28 to 2026-07-14)
// inside the swap transaction
const BSC_FEE_WALLETS = ['0xE22B05eEBfd497adF4f54c033e028500e5AC19d8', '0x0422B4799A2ea25E9bd72210daA87F2B03CeF18B'];
// the fee is sent by MevX's routers (all deployed by 0x2803e6...) or, on four.meme sells, by four.meme's TokenManager2 to the
// recipient the router names; the wallets also get one-off BNB, USDT and USDC from EOAs and exchanges, which are not fees
const BSC_FEE_SENDERS = [
  '0x9fa542b958413481b0d595a12844f7d1ee324400', // MevX router, e.g. tx 0x0fe9204b6cb304147695509c1aabda87c31b368bfc09d5c7a76c242db7b243ae (2025-03-28)
  '0xc968e39374fe0c4843ead126cdc8fc56c70d4b61', // MevX router, e.g. tx 0xbfe1da410b976682d00a0be63aac70bf68bc92db907d3d3e849522d866f09518 (2025-04-15)
  '0x799da7d46a88f4366717d0dcc9244cae7543a144', // MevX router, e.g. tx 0xf9280eec79a58f0cd53fd2fa4dcd295bdfba8745556e39789b3243c666701e1f (2025-04-15)
  '0x1cf66baf5e3b6e7ea53b036ad465152850f62967', // MevX router, e.g. tx 0x3fea52b2bd3b4959d7b00897e978e08b4404da484b2def81cf9ee3c13d4ec43d (2025-04-15)
  '0xe6263384decd98de4a5fe22ef488f85de8ac4dac', // MevX router, e.g. tx 0x768ba6de5c4915e51d20c09707c75229f134ec48bba5c96d48ece81b039421ff (2025-10-07)
  '0x922f6138184bfebd38fa6b9a64a001473102d865', // MevX router, e.g. tx 0xb493e686d8510569601ee8ec7e912e2a5e3384473b6a6d9160414819794f306e (2026-01-25)
  '0xa331fde028e6f17425ab9333c39ae43722340d24', // MevX router, e.g. tx 0x0a23f2ee5f73bd0400c2d420879b4f6f6359edb491888c98350548ce33de1bfa (2026-11-26)
  '0x5c952063c7fc8610ffdb798152d69f0b9550762b', // four.meme TokenManager2, e.g. tx 0xeae98256dd68da5349040d55229138e29e7b4de2a229421d435956c15bb3931a (2026-12-07)
];

const fetchBsc: any = async (options: FetchOptions) => {
  const dailyFees = await getETHReceived({ options, targets: BSC_FEE_WALLETS, fromSenders: BSC_FEE_SENDERS });
  await addTokensReceived({ options, balances: dailyFees, targets: BSC_FEE_WALLETS, fromAdddesses: BSC_FEE_SENDERS, tokens: [ADDRESSES.bsc.USDT, ADDRESSES.bsc.USD1] });
  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.SOLANA]: {
      fetch: fetch,
      start: '2024-07-27',
    },
    [CHAIN.BSC]: {
      fetch: fetchBsc,
      start: '2025-03-28', // first fee from router 0x9fa542... (deployed 2025-03-27)
    },
  },
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Fees: "All trading fees paid by users while using Mevx bot.",
    Revenue: "Trading fees are collected by Mevx protocol.",
    ProtocolRevenue: "Trading fees are collected by Mevx protocol.",
  }
};

export default adapter;
