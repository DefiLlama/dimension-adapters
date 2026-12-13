import * as sdk from "@defillama/sdk";
import { Chain, FetchResultV2 } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { Adapter, Dependencies, FetchOptions } from "../adapters/types";
import { formatAddress, sleep } from "../utils/utils";
import { getDefaultDexTokensBlacklisted } from "../helpers/lists";
import { queryAllium } from "../helpers/allium";

type IConfig = {
  [s: string | Chain]: {
    routerAddress: string;
    getTrasnactionLimit: number;
    start: string;
    feeWallets?: string[];
    gaslessFeeWallet?: string;
  };
}

export const configs: IConfig = {
  [CHAIN.ETHEREUM]: {
    routerAddress: '0x881d40237659c251811cec9c364ef91dc08d300c',
    getTrasnactionLimit: 5000,
    start: '2023-01-01',
  },
  [CHAIN.POLYGON]: {
    routerAddress: '0x1a1ec25dc08e98e5e93f1104b5e5cdd298707d31',
    getTrasnactionLimit: 5000,
    start: '2023-01-01',
  },
  [CHAIN.BSC]: {
    routerAddress: '0x1a1ec25dc08e98e5e93f1104b5e5cdd298707d31',
    getTrasnactionLimit: 5000,
    start: '2023-01-01',
  },
  [CHAIN.ARBITRUM]: {
    routerAddress: '0x9dda6ef3d919c9bc8885d5560999a3640431e8e6',
    getTrasnactionLimit: 10000,
    start: '2023-01-01',
  },
  [CHAIN.OPTIMISM]: {
    routerAddress: '0x9dda6ef3d919c9bc8885d5560999a3640431e8e6',
    getTrasnactionLimit: 10000,
    start: '2023-01-01',
  },
  [CHAIN.BASE]: {
    routerAddress: '0x9dda6ef3d919c9bc8885d5560999a3640431e8e6',
    getTrasnactionLimit: 5000,
    start: '2023-11-18',
  },
  [CHAIN.LINEA]: {
    routerAddress: '0x9dda6ef3d919c9bc8885d5560999a3640431e8e6',
    getTrasnactionLimit: 10000,
    start: '2023-10-03',
    // MetaMask's swap fee wallets on Linea; 0xe3478b0b is the gasless wallet (fee plus gas)
    feeWallets: ['0x1f3c3f0243d06a0353abcb066be9140747aeb8c9', '0x4acb6c4321253548a7d4bb9c84032cc4ee04bfd7', '0xe3478b0bb1a5084567c319096437924948be1964'],
    gaslessFeeWallet: '0xe3478b0bb1a5084567c319096437924948be1964',
  },
  [CHAIN.AVAX]: {
    routerAddress: '0x1a1ec25dc08e98e5e93f1104b5e5cdd298707d31',
    getTrasnactionLimit: 10000,
    start: '2023-01-01',
  },
  [CHAIN.MONAD]: {
    routerAddress: '0x962287c9d5b8a682389e61edae90ec882325d08b',
    getTrasnactionLimit: 10000,
    start: '2025-10-01',
  },
  [CHAIN.HYPERLIQUID]: {
    routerAddress: '0xb165c4d4b8044d4a9276c3d75f08cd6a2874a3b2',
    getTrasnactionLimit: 10000,
    start: '2026-01-13',
  },
  // MetaMask's Bridge API (bridge.api.cx.metamask.io/getQuote, chain 4663) quotes swaps with trade.to = this router,
  // selector 0x5f575529 and an 87.5 bps fee to 0x932B4d3D0261f907cf94Be547ccBDC0e8B6be90A
  [CHAIN.ROBINHOOD]: {
    routerAddress: '0xf5307745c61de69bf033edfe6a8771256275a323',
    getTrasnactionLimit: 10000,
    start: '2026-07-10',
  },
  // Bridge API quotes on chain 324 use this router, same selector and fee recipient as Robinhood; first swap 2023-09-08
  [CHAIN.ERA]: {
    routerAddress: '0xf504c1fe13d14df615e66dcd0abf39e60c697f34',
    getTrasnactionLimit: 10000,
    start: '2023-09-08',
  },
}

// MetaMask's Solana fee wallets (extension, mobile). A swap pays one of them in the same transaction, which is
// how fees/metamask.ts already identifies MetaMask activity on Solana - the volume side simply had
// no Solana leg, so the chain reports fees while reporting no swap volume at all.
// On 2026-09-30 (15:21-15:31 UTC) the fees moved from the first pair to the second, which was also MetaMask's
// fee pair before 2025-08-12. Source: `feeData.metabridge.recipient` in MetaMask's Bridge API quotes (87.5 bps).
// Sample fees: 24NJ4BtLQcxHPhQ1r7euLr4ZCiBvTs45haGiKoCSM8r5uZZmuEiDMkohWPYiPTmmfySbCXASiK46P7swXoBUMKqA (4cLUBQ),
// 3dRLkN3JyKrTqDsAhixDfCbaTx6dTpQtvvD8gk2vnBB1MCMVUt91wDzVNYk3LupRr9uzLjiHSw7Uikej6m4AVigQ (8ZCzZn).
export const SOLANA_FEE_WALLETS = [
  '47YRE7eLAdYzvGqSH1XLg2o8xUtywk7sS5BKv1oR4Y7i', // extension, until 2026-09-30
  'HbBHuvgWoChfztoqz2izLRF5mSoLKQXfU68kueBmhcmL', // mobile, until 2026-09-30
  '4cLUBQKZgCv2AqGXbh8ncGhrDRcicUe3WSDzjgPY2oTA', // extension, from 2026-09-30
  '8ZCzZnSxhbZp2oBGYYUeXMwqHCsAweXdgvyqNrAzGHWV', // mobile, from 2026-09-30
];

// Only transactions that also carry a decoded swap count. The same wallets collect bridge fees,
// and a bridge has no swap notional behind it. Transactions signed by a fee wallet are excluded:
// until 2026-09-30 the first pair swept its fees to the second every day at 22:00 UTC with Jupiter
// swaps it signed itself, and those are not user swaps.
export const fetchSolana = async (options: FetchOptions): Promise<FetchResultV2> => {
  const wallets = SOLANA_FEE_WALLETS.map((wallet) => `'${wallet}'`).join(', ');
  const query = `
    WITH metamask_txs AS (
      SELECT DISTINCT txn_id
      FROM solana.assets.transfers
      WHERE to_address IN (${wallets})
        AND signer NOT IN (${wallets})
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    ),
    hop_dedup AS (
      SELECT t.usd_amount
      FROM solana.dex.trades t
      INNER JOIN metamask_txs m ON t.txn_id = m.txn_id
      WHERE t.block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND t.block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY t.txn_id, t.instruction_index
        ORDER BY t.usd_amount DESC
      ) = 1
    )
    SELECT COALESCE(SUM(usd_amount), 0) AS volume
    FROM hop_dedup
  `;

  const data = await queryAllium(query);
  return { dailyVolume: data[0]?.volume ?? 0 };
}

async function retry(params: Record<string, any>): Promise<Array<any>> {
  for (let i = 0; i < 5; i++) {
    try {
      return (await sdk.indexer.getTransactions(params)) as Array<any>;
    } catch (e: any) {
      if (i === 4) {
        throw e;
      }
    }
    await sleep(5000); // sleep 5 secs
  }

  return [];
}

const SWAP_EVENT = 'event Swap(string indexed aggregatorId, address indexed sender)'
// MetaMask smart accounts (EIP-7702 EOAs delegated to 0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B) swap by calling execute(bytes32,bytes)
// on their own address, so the router call is internal, e.g. Arbitrum 0x3d718d4c7b384e59b8b47cdeda3d0ceb62eaa9e201174e46a744d6178b0670c2
const EXECUTE_SELECTOR = '0xe9ae5c53'
// Gasless swaps: a relayer calls redeemDelegations(bytes[],bytes32[],bytes[]) on MetaMask's DelegationManager (same address on
// every chain), which has the user's account call the router, e.g. Base 0xd5b7ff47031a7bc0cffdd14c7f9298d28a5ae072d364339ed8649da7afb271cc
const DELEGATION_MANAGER = '0xdb9b1e94b5b69df7e401ddbede43491141047db3'
const REDEEM_DELEGATIONS_SELECTOR = '0xcef6d209'
// swap(string,address,uint256,bytes) selector followed by the offset word of its string argument
const EMBEDDED_SWAP = '5f575529' + '80'.padStart(64, '0')
// longer hash lists hit HTTP 414 on the indexer
const INDEXER_HASH_BATCH = 50

// The data argument of swap(string,address,uint256,bytes) starts with (tokenFrom, tokenTo, amount, minReturn, offset, fee,
// feeWallet, feeOnOutput): the fee the swap pays MetaMask, in tokenFrom or in tokenTo when feeOnOutput is 1.
// Linea 0x00aa423b31223c8cf5ae87973f27c52a4ceff3d58d5e2a9ee3f91684d2efd008 sells 11180.370584 USDT with fee 8.944296 USDT (8 bps).
// Only the gasless wallet's fee is capped at MetaMask's standard 0.875%, since its amount includes the network gas (for an
// output-side fee the cap is on minReturn plus the fee, the least the swap returns). A fee naming another
// wallet is not MetaMask's (46 small swaps on Linea in 2025-10 and 2025-11 name other wallets).
const addSwapFee = (options: FetchOptions, dailyFees: sdk.Balances, blacklistTokens: Array<string>, args: string, amount: bigint) => {
  const feeWallets = configs[options.chain].feeWallets
  if (!feeWallets) return
  const word = (i: number) => args.slice(i * 64, (i + 1) * 64)
  const dataWord = Number(BigInt('0x' + word(3)) / 32n) + 1
  const field = (i: number) => word(dataWord + i)
  const wallet = '0x' + field(6).slice(24)
  const feeOnOutput = BigInt('0x' + field(7))
  if (feeOnOutput > 1n) throw new Error(`metamask: unknown fee side ${feeOnOutput} in a ${options.chain} swap`)
  if (!feeWallets.includes(wallet)) return
  const fee = BigInt('0x' + field(5))
  const token = '0x' + field(feeOnOutput ? 1 : 0).slice(24)
  const cap = wallet === configs[options.chain].gaslessFeeWallet ? (feeOnOutput ? BigInt('0x' + field(3)) + fee : amount) * 875n / 100000n : fee
  if (!blacklistTokens.includes(formatAddress(token))) dailyFees.add(token, fee < cap ? fee : cap)
}

const addSmartAccountSwaps = async (options: FetchOptions, dailyVolume: sdk.Balances, dailyFees: sdk.Balances, blacklistTokens: Array<string>, routerTxs: Set<string>) => {
  const logs = await options.getLogs({ target: configs[options.chain].routerAddress, eventAbi: SWAP_EVENT, entireLog: true })
  const swapsPerTx: Record<string, number> = {}
  for (const log of logs) {
    const hash = log.transactionHash.toLowerCase()
    if (!routerTxs.has(hash)) swapsPerTx[hash] = (swapsPerTx[hash] ?? 0) + 1
  }

  const hashes = Object.keys(swapsPerTx)
  const [from_block, to_block] = await Promise.all([options.getFromBlock(), options.getToBlock()])
  const txs: Array<any> = []
  for (let i = 0; i < hashes.length; i += INDEXER_HASH_BATCH)
    txs.push(...(await retry({ chain: options.chain, from_block, to_block, transaction_hashes: hashes.slice(i, i + INDEXER_HASH_BATCH) }) ?? []))
  if (txs.length !== hashes.length) throw new Error(`metamask: indexer returned ${txs.length} of ${hashes.length} ${options.chain} swap txs`)

  for (const tx of txs) {
    const to = tx.to?.toLowerCase()
    const selfExecute = to === tx.from.toLowerCase() && tx.input.startsWith(EXECUTE_SELECTOR)
    const redeemDelegations = to === DELEGATION_MANAGER && tx.input.startsWith(REDEEM_DELEGATIONS_SELECTOR)
    if (!selfExecute && !redeemDelegations) continue
    const input = tx.input.toLowerCase()
    let found = 0
    for (let i = input.indexOf(EMBEDDED_SWAP); i !== -1 && found < swapsPerTx[tx.hash.toLowerCase()]; i = input.indexOf(EMBEDDED_SWAP, i + 8)) {
      const args = input.slice(i + 8)
      const tokenAddress = '0x' + args.slice(64 + 24, 128)
      const amount = BigInt('0x' + args.slice(128, 192))
      found++
      if (!blacklistTokens.includes(formatAddress(tokenAddress))) dailyVolume.add(tokenAddress, amount)
      addSwapFee(options, dailyFees, blacklistTokens, args, amount)
    }
  }
}

export const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()

  const blacklistTokens: Array<string> = getDefaultDexTokensBlacklisted(options.chain)
  
  const limit = configs[options.chain].getTrasnactionLimit
  const routerTxs = new Set<string>()
  let blockNumber = Number(await options.getFromBlock());

  for (blockNumber; blockNumber <= Number(options.toApi.block); blockNumber += limit + 1) {
    const toBlock = blockNumber + limit > Number(options.toApi.block) ? Number(options.toApi.block) : blockNumber + limit;
    const transactions = await retry({ chain: options.chain, from_block: blockNumber, to_block: toBlock, transactionType: 'to', addresses: [configs[options.chain].routerAddress] });

    if (!transactions) continue; // no transactions found

    for (const transaction of transactions) routerTxs.add(transaction.hash.toLowerCase())
    for (const transaction of transactions.filter(tx => tx.status === 1)) {
      if (!transaction.input?.startsWith('0x5f575529') || transaction.input.length < 202) continue;
      const data = transaction.input.replace('0x5f575529', '');
      const address = data.slice(64, 128);
      const amount = Number('0x' + data.slice(128, 192));
      const tokenAddress = '0x' + address.slice(24, address.length);
      
      if (!blacklistTokens.includes(formatAddress(tokenAddress))) {
        dailyVolume.add(tokenAddress, amount);
      }
      addSwapFee(options, dailyFees, blacklistTokens, data, BigInt('0x' + data.slice(128, 192)));
    }
  }

  await addSmartAccountSwaps(options, dailyVolume, dailyFees, blacklistTokens, routerTxs)

  // Where the fee wallets are listed (Linea), the fee is what each swap's calldata pays MetaMask (addSwapFee): MetaMask
  // reduces or waives it for some programs and promotions. Elsewhere it is still MetaMask's standard 87.5 bps of the swap
  // amount, the same `amount` booked as volume above.
  // https://support.metamask.io/trade/metamask-fees/
  // Arbitrum 0xf913d20314991095fcae3b3c0c4066027a54c9dfcd5a3f11dd7b7e2e967262a8: 10000000 USDC in, 87500 to the fee wallet.
  // Ethereum 0xbdd6ced98097fc96c39ee3a40cd83d78398bf82a4e587e0c3b16424c3fa400e6: taken from the output, 475840 of 54316129 USDC.
  if (!configs[options.chain].feeWallets) dailyFees.addBalances(dailyVolume.clone(0.00875))

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    ...configs,
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: '2025-08-12' },
  },
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
}

export default adapter;
