import { ethers } from "ethers";
import { evmToTronAddress } from "@defillama/sdk/build/generalUtil";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { timeFilter } from "../helpers/alliumSolanaEvents";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { getWindowTransactions } from "../helpers/getTxReceipts";

// rhino.fi pays users out of one liquidity-holding bridge contract per chain, so a transfer is a deposit into the source
// chain's contract and a payout from the destination chain's contract.
// Contract list: https://api.rhino.fi/bridge/configs, source: https://github.com/rhinofi/contracts_public
//
// Funds enter the bridge in two ways:
//  1. depositWithId and its variants, which emit BridgedDepositWithId.
//  2. Smart Deposit Addresses (https://docs.rhino.fi/get-started/sda): the user sends tokens to their own address and rhino.fi
//     sweeps it into the bridge. A sweep is a plain token transfer and the bridge emits nothing, e.g. on Base
//     0x7a177637822bd939ddb98acf864a30eed2c0d1fc8815cbb973612ae19a5fefdc. Sweeps are identified by the wallet that sends them,
//     so treasury top-ups (CCTP, exchanges, other bridges), which also arrive as plain transfers, are not counted.
const DEPOSIT = "event BridgedDepositWithId(address sender, address origin, address token, uint256 amount, uint256 commitmentId)";
const WITHDRAWAL = "event BridgedWithdrawal(address user, address token, uint256 amount, string withdrawalId)";
const WITHDRAWAL_WITH_NATIVE = "event BridgedWithdrawalWithNative(address user, address token, uint256 amountToken, uint256 amountNative)";
const WITHDRAWAL_WITH_DATA = "event BridgedWithdrawalWithData(address token, uint256 amountToken, uint256 amountNative, bytes ref)";
const TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");

// sends every Smart Deposit Address sweep, same address on all EVM chains
const EVM_SWEEPER = "0x90502666e33d71483302f81c8349a6185572db42";
// Collateral management signers. They move liquidity between chains with withdrawWithData, which emits the same event as a
// payout, e.g. 58,972 USDe sent through Ethena's OFT in 0xa4cf88341856acabb7362bb95a53dec4d1668ee91dd411b6a5d36dbc1c9a2184
const EVM_TREASURY = [
  "0x51497124089abdec0d3749d6db082f66ca03750a", // since 2026-08
  "0x05d9f7a3d68f70ac571bafd3665ceda76a492f26", // until 2026-08
];

type ChainConfig = {
  /** Bridge contract, or program on Solana */
  bridge: string;
  /** Omitted where the first date is not confirmed */
  start?: string;
  /** Tokens accepted by Smart Deposit Addresses on the chain. Omitted where they are not offered. */
  sdaTokens?: string[];
  /** Tron: wallet that activates Smart Deposit Addresses */
  sdaActivator?: string;
  /** Solana: fee payer of every Smart Deposit Address sweep */
  sweeper?: string;
  /** Solana: operators that sign user payouts */
  payoutSigners?: string[];
  /** Solana: mint -> owner of the pool's token account */
  poolAuthorities?: Record<string, string>;
};

const USDE_OFT = "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34"; // same address on every chain but ethereum
const WBTC_OFT = "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c";
const ZCHF_CCIP = "0xD4dD9e2F021BB459D5A5f6c24C12fE09c5D45553";

const chainConfig: Record<string, ChainConfig> = {
  [CHAIN.ETHEREUM]: {
    bridge: "0xbca3039a18c0d2f2f84ba8a028c67290bc045afa", start: "2025-01-26",
    sdaTokens: [
      ADDRESSES.ethereum.USDC, ADDRESSES.ethereum.USDT, ADDRESSES.ethereum.WBTC,
      "0x57e114b691db790c35207b2e685d4a43181e6061", // ENA
      "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c", // EURC
      "0x5f7827fdeb7c20b443265fc2f40845b715385ff2", // EURCV
      "0x39b8b6385416f4ca36a20319f70d28621895279d", // EURe
      "0x6c3ea9036406852006290770bedfcaba0e23a0e8", // PYUSD
      "0x07041776f5007aca2a54844f50503a18a72a8b68", // USAT
      "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d", // USD1
      "0xe343167631d89b6ffc58b88d6b7fb0228795491d", // USDG
      "0xdc035d45d973e3ec169d2276ddab16f1e407384f", // USDS
      "0x4c9edd5852cd905f086c759e8383e09bff1e68b3", // USDe
      "0xb58e61c3098d85632df34eecfb899a1ed80921cb", // ZCHF
      "0x72dfb2e44f59c5ad2bafe84314e5b99a7cd5075e", // cirBTC
    ],
  },
  [CHAIN.ARBITRUM]: {
    bridge: "0x10417734001162Ea139e8b044DFe28DbB8B28ad0", start: "2023-09-18",
    sdaTokens: [
      ADDRESSES.arbitrum.USDC_CIRCLE, ADDRESSES.arbitrum.USDT, USDE_OFT,
      "0x46850ad61c2b7d64d08c9c754f45254596696984", // PYUSD
      "0x004b506865409877c9fa29bfb1eba929984b9bbc", // USDG
      "0x6491c05a82219b8d1479057361ff1654749b876b", // USDS
    ],
  },
  [CHAIN.BSC]: {
    bridge: "0xb80a582fa430645a043bb4f6135321ee01005fef", start: "2023-09-18",
    sdaTokens: [
      ADDRESSES.bsc.USDC, ADDRESSES.bsc.USDT, ADDRESSES.bsc.ETH, USDE_OFT, WBTC_OFT,
      "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d", // USD1
    ],
  },
  [CHAIN.POLYGON]: {
    bridge: "0xBA4EEE20F434bC3908A0B18DA496348657133A7E", start: "2023-09-18",
    sdaTokens: [
      ADDRESSES.polygon.USDC_CIRCLE, ADDRESSES.polygon.USDT, ADDRESSES.polygon.WETH_1,
      "0x99af3eea856556646c98c8b9b2548fe815240750", // PYUSD
    ],
  },
  [CHAIN.OPTIMISM]: {
    bridge: "0x0bca65bf4b4c8803d2f0b49353ed57caaf3d66dc", start: "2023-09-18",
    sdaTokens: [
      ADDRESSES.optimism.USDC_CIRCLE, ADDRESSES.optimism.USDT, USDE_OFT, ZCHF_CCIP,
      "0x01bff41798a0bcf287b996046ca68b395dbc1071", // USDT0
      "0xdcb612005417dc906ff72c87df732e5a90d49e11", // EURC
      "0x4200000000000000000000000000000000000006", // WETH
    ],
  },
  [CHAIN.BASE]: {
    bridge: "0x2f59e9086ec8130e21bd052065a9e6b2497bb102", start: "2023-09-18",
    sdaTokens: [
      ADDRESSES.base.USDC, ADDRESSES.base.USDT, USDE_OFT, WBTC_OFT, ZCHF_CCIP,
      "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42", // EURC
      "0xb2000000000000000000002feb517dfec7415344", // OUSD
      "0x820c137fa70c8691f0e44dc420a5e53c168921dc", // USDS
    ],
  },
  [CHAIN.MANTLE]: {
    bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2024-06-20",
    sdaTokens: [
      ADDRESSES.mantle.USDC, USDE_OFT,
      "0xdeaddeaddeaddeaddeaddeaddeaddeaddead1111", // WETH
      "0x779ded0c9e1022225f8e0630b35a9b54be713736", // USDT0
    ],
  },
  [CHAIN.ARC]: {
    bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2026-09-20",
    sdaTokens: [
      "0x3600000000000000000000000000000000000000", // USDC
      "0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1", // EURC
      "0x128cc466b61f542da60c70e3aa11c10e19b84edb", // WETH.e
      "0x171a4217b86a807a64eb94757db6849fb4bdbaa0", // cirBTC
    ],
  },
  [CHAIN.CELO]: {
    bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2025-03-26",
    sdaTokens: [
      "0xceba9300f2b948710d2653dd7b07f33a8b32118c", // USDC
      "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e", // USDT
    ],
  },
  [CHAIN.XDAI]: {
    bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1",
    sdaTokens: [
      ADDRESSES.xdai.USDC, ADDRESSES.xdai.USDT,
      "0x2a22f9c3b484c3629090feed35f17ff8f88f76f0", // USDC.e
      "0x420ca0f9b9b604ce0fd9c18ef134c705e5fa3430", // EURe
    ],
  },
  [CHAIN.KLAYTN]: {
    bridge: "0x92650ddc467ed628868bdba23cf81eafaab60175",
    sdaTokens: ["0xd077a400968890eacc75cdc901f0356c943e4fdb"], // USDT
  },
  [CHAIN.PLASMA]: {
    bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2025-09-25",
    sdaTokens: [
      USDE_OFT,
      "0x2d661c89d812261039af9764eceaaee884f5f67f", // USDC
      "0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb", // USDT0
    ],
  },
  [CHAIN.ROBINHOOD]: {
    bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1",
    sdaTokens: [USDE_OFT, "0x5fc5360d0400a0fd4f2af552add042d716f1d168"], // USDG
  },
  [CHAIN.TEMPO]: {
    bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1",
    sdaTokens: [
      "0x20c000000000000000000000b9537d11c60e8b50", // USDC.e
      "0x20c00000000000000000000014f22ca97301eb73", // USDT0
      "0x20c0000000000000000000006a37da5c996874be", // OUSD
    ],
  },
  // avalanche has Smart Deposit Addresses but no EIP-7702, so its sweeps are not sent by EVM_SWEEPER and are not counted yet
  [CHAIN.AVAX]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2024-06-20" },
  [CHAIN.HYPERLIQUID]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2026-04-28" }, // HyperEVM
  [CHAIN.STABLE]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2025-12-08" },
  [CHAIN.INK]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2025-02-11" },
  [CHAIN.ERA]: { bridge: "0x1fa66e2b38d0cc496ec51f81c3e05e6a6708986f", start: "2023-09-18" },
  [CHAIN.POLYGON_ZKEVM]: { bridge: "0x65a4b8a0927c7fd899aed24356bf83810f7b9a3f", start: "2023-09-18" },
  [CHAIN.LINEA]: { bridge: "0xcf68a2721394dcf5dcf66f6265c1819720f24528", start: "2023-09-18" },
  [CHAIN.SCROLL]: { bridge: "0x87627c7e586441eef9ee3c28b66662e897513f33", start: "2023-10-19" },
  [CHAIN.MANTA]: { bridge: "0x2b4553122d960ca98075028d68735cc6b15deeb5", start: "2024-06-20" },
  [CHAIN.MODE]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2024-06-20" },
  [CHAIN.BLAST]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2024-06-20" },
  [CHAIN.XLAYER]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2024-06-20" },
  [CHAIN.TAIKO]: { bridge: "0x1df2de291f909baa50c1456c87c71edf9fb199d5", start: "2024-07-20" },
  [CHAIN.OP_BNB]: { bridge: "0x2b4553122d960ca98075028d68735cc6b15deeb5", start: "2024-11-02" },
  [CHAIN.ZIRCUIT]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2025-01-15" },
  [CHAIN.SONIC]: { bridge: "0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1", start: "2025-02-10" },
  [CHAIN.TRON]: {
    bridge: "TT3kgJohTQJNKDUWwTxtRDMHNNWNvNG3i4",
    // On Tron each Smart Deposit Address signs its own sweep, so the sender is different every time. This wallet activates an
    // address with a 1 sun TRX transfer before its first sweep, which is what tells these addresses from any other sender.
    sdaActivator: "TSF6tq1yqfKbsaU1VyyU1fhV7VRRPi1YNN",
  },
  [CHAIN.SOLANA]: {
    bridge: "FCW1uBM3pZ7fQWvEL9sxTe4fNiH41bu9DWX4ErTZ6aMq",
    sweeper: "J3Xa63xLyBJ9kY3q5FV48sgU8cyAC7GDzB2kM2eahZGg",
    payoutSigners: ["Rhi6uMjPU4h1QYgDzmg4oHjtwp5BYFQP7D4147Nh7AG", "RhiPo2W6qLxFsRkZka4vxtvn9uXLc8ET8JhhRrmTyU6"],
    // PDA of [bridge, mint, "authority"] for each supported mint, bridge being the PDA of ["rhino_bridge"]
    poolAuthorities: {
      "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr": "CVcsSs5KizRbLWAGwpDBVsXwGF5PBASa4VT3L5VESxBk", // EURC
      "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "4tqcXWrksQzJG2jYNgyGTWKKvDz77gbry12A2a2yPaHk", // PYUSD
      "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB": "5t7FAn6b39PkArfKf6fawMNoViPK33PZvz88x9SgCBs8", // USD1
      "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "5syTZbCnfXPbAAFFSjUJ7HRn7nLfyitfscgaARxMhAsi", // USDC
      "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH": "GQeLLaeUSm9Mw2xYDXSkxsqjUc1ZpvX3eEB2k7ugw5St", // USDG
      "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA": "AcARaLpKbTap33vF9FB82f3gQbb8PnzrW9whTjRvVu6t", // USDS
      "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": "8VjFPbQQ2R1WdFDPv8wjQ9W9j9JZknEKpN4yDDRyXt28", // USDT
      "DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT": "EqAbGk4SNzBPggvm7uwGKzQAm5S5TR87aUNNE2Md8BUh", // USDe
    },
  },
  // apechain (0x5e023c31e1d3dcd08a1b3e8c96f6ef8aa8fcacd1), cronos_zkevm (0xdd6a084b563731be8ed039df29fa73bebdaaea2c): no recorded volume
  // starknet, paradex, ton, stellar, bitcoin: non-EVM, need their own source
};

// Solana anchor discriminators, sha256("global:<name>")[0..8]; both take the u64 amount as their first argument
const DEPOSIT_WITH_ID = "df4896c2bef5f58f"; // accounts: bridge, pool, pool authority, depositor, mint, ...
const WITHDRAW = "b712469c946da122"; // accounts: bridge, pool, pool authority, operator storage, recipient, operator, mint, ...

const pad = (address: string) => ethers.zeroPadValue(address.toLowerCase(), 32);

// tx hash -> sender, both lowercase
async function getSenders(options: FetchOptions, logs: any[]): Promise<Map<string, string>> {
  const hashes = [...new Set(logs.map((log) => log.transactionHash.toLowerCase()))];
  const senders = new Map<string, string>();
  if (!hashes.length) return senders;
  for (const tx of await getWindowTransactions(options, hashes)) {
    const hash = tx?.hash ?? tx?.transaction_hash;
    const from = tx?.from ?? tx?.from_address;
    if (hash && from) senders.set(hash.toLowerCase(), from.toLowerCase());
  }
  const missing = hashes.filter((hash) => !senders.has(hash));
  if (missing.length) throw new Error(`rhino-fi: no sender for ${missing.length} ${options.chain} txs, e.g. ${missing[0]}`);
  return senders;
}

const fetchEvm = async (options: FetchOptions) => {
  const { bridge, sdaTokens } = chainConfig[options.chain];
  const dailyOutgoingVolume = options.createBalances();
  const dailyIncomingVolume = options.createBalances();
  let dailyOutgoingTxCount = 0;
  let dailyIncomingTxCount = 0;
  const addOutgoing = (token: string, amount: any) => { dailyOutgoingVolume.add(token, amount); dailyOutgoingTxCount++; };
  const addIncoming = (token: string, amount: any) => { dailyIncomingVolume.add(token, amount); dailyIncomingTxCount++; };

  for (const log of await options.getLogs({ target: bridge, eventAbi: DEPOSIT })) addOutgoing(log.token, log.amount);
  for (const log of await options.getLogs({ target: bridge, eventAbi: WITHDRAWAL })) addIncoming(log.token, log.amount);
  // the native gas drop on top of the token is not bridged value, only amountToken counts
  for (const log of await options.getLogs({ target: bridge, eventAbi: WITHDRAWAL_WITH_NATIVE })) addIncoming(log.token, log.amountToken);

  // payouts that swap or call another contract on arrival
  const withData: any[] = await options.getLogs({ target: bridge, eventAbi: WITHDRAWAL_WITH_DATA, onlyArgs: false });
  const withDataSenders = await getSenders(options, withData);
  for (const log of withData) {
    if (EVM_TREASURY.includes(withDataSenders.get(log.transactionHash.toLowerCase())!)) continue;
    const { token, amountToken, amountNative } = log.args;
    addIncoming(token, token === ADDRESSES.null ? amountNative : amountToken);
  }

  // Smart Deposit Address sweeps. One transaction empties many addresses, each transfer is one deposit
  if (sdaTokens) {
    const transfers: any[] = await options.getLogs({ targets: sdaTokens, eventAbi: TRANSFER, topics: [TRANSFER_TOPIC, null as any, pad(bridge)], onlyArgs: false });
    const senders = await getSenders(options, transfers);
    for (const log of transfers) {
      if (senders.get(log.transactionHash.toLowerCase()) !== EVM_SWEEPER) continue;
      addOutgoing(log.address, log.args.value);
    }
  }

  return { dailyOutgoingVolume, dailyIncomingVolume, dailyOutgoingTxCount, dailyIncomingTxCount };
};

// Allium lags the chain and each table on its own: a window that any source table has not reached yet must fail, not be stored as zero
const indexedCheck = (table: string, end: number) => `
  SELECT '${table}' AS source, MAX(block_timestamp) >= TO_TIMESTAMP_NTZ(${end}) AS indexed
  FROM ${table}
  WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${end - 600}) AND block_timestamp < TO_TIMESTAMP_NTZ(${end + 600})`;

async function assertIndexed(options: FetchOptions, tables: string[]) {
  const rows: { source: string; indexed: boolean | null }[] = await queryAllium(tables.map((table) => indexedCheck(table, options.endTimestamp)).join("\n  UNION ALL"));
  const behind = tables.filter((table) => !rows.find((row) => row.source === table)?.indexed);
  if (behind.length) throw new Error(`rhino-fi: ${behind.join(", ")} not indexed up to ${options.endTimestamp} yet`);
}

const fetchTron = async (options: FetchOptions) => {
  const { bridge, sdaActivator } = chainConfig[options.chain];
  await assertIndexed(options, ["tron.raw.logs", "tron.assets.trc20_token_transfers", "tron.assets.trx_token_transfers"]);
  const dailyOutgoingVolume = options.createBalances();
  const dailyIncomingVolume = options.createBalances();
  let dailyOutgoingTxCount = 0;
  let dailyIncomingTxCount = 0;

  // same contract and events as on EVM chains
  const iface = new ethers.Interface([DEPOSIT, WITHDRAWAL, WITHDRAWAL_WITH_NATIVE]);
  const topics = ["BridgedDepositWithId", "BridgedWithdrawal", "BridgedWithdrawalWithNative"].map((name) => `'${iface.getEvent(name)!.topicHash}'`);
  const logs: { topic0: string; data: string }[] = await queryAllium(`
    SELECT topic0, data
    FROM tron.raw.logs
    WHERE ${timeFilter(options)}
      AND address = '${bridge}'
      AND topic0 IN (${topics.join(", ")})
  `);
  for (const { topic0, data } of logs) {
    const { name, args } = iface.parseLog({ topics: [topic0], data })!;
    // events carry hex token addresses, tron prices are keyed by base58; the zero address stays the gas token
    const token = args.token === ADDRESSES.null ? args.token : evmToTronAddress(args.token);
    if (name === "BridgedDepositWithId") {
      dailyOutgoingVolume.add(token, args.amount);
      dailyOutgoingTxCount++;
    } else {
      dailyIncomingVolume.add(token, name === "BridgedWithdrawal" ? args.amount : args.amountToken);
      dailyIncomingTxCount++;
    }
  }

  const sweeps: { token: string; amount: string; txs: number }[] = await queryAllium(`
    SELECT token_address AS token, SUM(raw_amount)::VARCHAR AS amount, COUNT(*) AS txs
    FROM tron.assets.trc20_token_transfers
    WHERE ${timeFilter(options)}
      AND to_address = '${bridge}'
      AND token_address = '${ADDRESSES.tron.USDT}'
      AND from_address IN (
        SELECT to_address FROM tron.assets.trx_token_transfers
        WHERE from_address = '${sdaActivator}' AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      )
    GROUP BY 1
  `);
  for (const { token, amount, txs } of sweeps) {
    dailyOutgoingVolume.add(token, amount);
    dailyOutgoingTxCount += Number(txs);
  }

  return { dailyOutgoingVolume, dailyIncomingVolume, dailyOutgoingTxCount, dailyIncomingTxCount };
};

// little-endian u64 right after the 8-byte discriminator
const AMOUNT = `TO_NUMBER(${[15, 14, 13, 12, 11, 10, 9, 8].map((byte) => `SUBSTR(data_hex, ${2 * byte + 1}, 2)`).join(" || ")}, 'XXXXXXXXXXXXXXXX')`;
const toList = (values: string[]) => values.map((value) => `'${value}'`).join(", ");

const fetchSolana = async (options: FetchOptions) => {
  const { bridge, sweeper, payoutSigners, poolAuthorities } = chainConfig[options.chain];
  await assertIndexed(options, ["solana.raw.instructions", "solana.raw.inner_instructions", "solana.assets.transfers"]);
  const dailyOutgoingVolume = options.createBalances();
  const dailyIncomingVolume = options.createBalances();
  let dailyOutgoingTxCount = 0;
  let dailyIncomingTxCount = 0;

  // deposits can be made through a smart wallet, so the program is called at the top level or by another program
  const calls = ["solana.raw.instructions", "solana.raw.inner_instructions"].map((table) => `
      SELECT data_hex_first16 AS kind, accounts[4]::STRING AS deposit_mint, accounts[5]::STRING AS operator, accounts[6]::STRING AS withdraw_mint, ${AMOUNT} AS amount
      FROM ${table}
      WHERE ${timeFilter(options)}
        AND program_id = '${bridge}'
        AND parent_tx_success
        AND data_hex_first16 IN ('${DEPOSIT_WITH_ID}', '${WITHDRAW}')`).join("\n      UNION ALL");
  const rows: { direction: string; token: string; amount: string; txs: number }[] = await queryAllium(`
    WITH calls AS (${calls}
    )
    SELECT 'outgoing' AS direction, deposit_mint AS token, SUM(amount)::VARCHAR AS amount, COUNT(*) AS txs
    FROM calls WHERE kind = '${DEPOSIT_WITH_ID}' GROUP BY 2
    UNION ALL
    SELECT 'incoming', withdraw_mint, SUM(amount)::VARCHAR, COUNT(*)
    FROM calls WHERE kind = '${WITHDRAW}' AND operator IN (${toList(payoutSigners!)}) GROUP BY 2
    UNION ALL
    SELECT 'outgoing', mint, SUM(raw_amount)::VARCHAR, COUNT(*)
    FROM solana.assets.transfers
    WHERE ${timeFilter(options)}
      AND signer = '${sweeper}'
      AND to_address IN (${toList(Object.values(poolAuthorities!))})
      AND mint IN (${toList(Object.keys(poolAuthorities!))})
    GROUP BY 2
  `);
  for (const { direction, token, amount, txs } of rows) {
    if (direction === "outgoing") {
      dailyOutgoingVolume.add(token, amount);
      dailyOutgoingTxCount += Number(txs);
    } else {
      dailyIncomingVolume.add(token, amount);
      dailyIncomingTxCount += Number(txs);
    }
  }

  return { dailyOutgoingVolume, dailyIncomingVolume, dailyOutgoingTxCount, dailyIncomingTxCount };
};

const fetch = async (options: FetchOptions) => {
  if (options.chain === CHAIN.TRON) return fetchTron(options);
  if (options.chain === CHAIN.SOLANA) return fetchSolana(options);
  return fetchEvm(options);
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    OutgoingVolume: "Value deposited into the rhino.fi bridge contract on each chain: direct deposits plus sweeps of users' Smart Deposit Addresses, which are dated by the sweep. Liquidity added by rhino.fi is excluded.",
    IncomingVolume: "Value paid out to users by the rhino.fi bridge contract on each chain, including payouts that swap or call another contract on arrival. Liquidity moved by rhino.fi's collateral management wallets is excluded.",
    OutgoingTxCount: "Number of direct deposits plus Smart Deposit Address sweeps on each chain. Several deposits to one address can be swept together and then count once.",
    IncomingTxCount: "Number of payouts on each chain.",
  },
};

export default adapter;
