import { ethers } from "ethers";
import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addTokensReceived } from "../../helpers/token";

const FEE_RECIPIENT = "0x6A80f57ac54123cB71e6c79B3935A381b87B4308";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

// The fee recipient is an EOA that also swaps its own balance (e.g. BSC tx
// 0xcba14fa23157441a5eadabe202619506bc71a39d5ad4180acf51bf736099b183 sells BTCB for ETH).
// Tokens it gets back in a tx where it also sends tokens out are swap proceeds, not new fees.
export async function getTradeFees(options: FetchOptions) {
  const sentLogs = await options.getLogs({
    noTarget: true,
    eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
    topics: [TRANSFER_TOPIC, ethers.zeroPadValue(FEE_RECIPIENT, 32)],
    entireLog: true,
  });
  const ownSwapTxs = new Set(sentLogs.map((log: any) => log.transactionHash.toLowerCase()));

  return addTokensReceived({
    options,
    target: FEE_RECIPIENT,
    logFilter: (log: any) => !ownSwapTxs.has(log.transactionHash.toLowerCase()),
  });
}

const configs: Record<string, any> = {
  [CHAIN.BSC]: {
    start: "2026-03-17",
    messageContract: "0x0b3e65149C84A0aB56B199DeA3C48965a0569225",
  },
  [CHAIN.BASE]: {
    start: "2026-04-22",
    messageContract: "0xf3e05a607c97006b37d2b2789e17c3a832ba56f0",
  },
  [CHAIN.ETHEREUM]: {
    start: "2026-05-05",
    messageContract: "0xd33f10222a9783d30cb3a4dab51fed1a045c81e0",
  },
  // No message-purchase contract on these chains: swap fees only.
  [CHAIN.ROBINHOOD]: {
    start: "2026-09-17",
  },
  [CHAIN.ARBITRUM]: {
    start: "2026-10-13",
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyTradeFees = await getTradeFees(options);

  const dailyFees = options.createBalances();

  dailyFees.add(dailyTradeFees, 'Trading Fees');

  const messageContract = configs[options.chain].messageContract;
  if (messageContract) {
    const dailyMessageFees = await addTokensReceived({
      options,
      target: messageContract,
    });
    dailyFees.add(dailyMessageFees, 'Message Fees');
  }
  
  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: configs,
  methodology: {
    Fees: 'Swap fees: 0.25% of every swap output collected + Chat-message fees: user payments to the AlloX message-purchase',
    Revenue: 'Swap fees: 0.25% of every swap output collected + user payments to the AlloX message-purchase',
    ProtocolRevenue: 'Swap fees: 0.25% of every swap output collected + user payments to the AlloX message-purchase',
  },
  breakdownMethodology: {
    Fees: {
      'Trading Fees': 'Swap fees: 0.25% of every swap output collected',
      'Message Fees': 'Chat-message fees: user payments to the AlloX message-purchase',
    },
    Revenue: {
      'Trading Fees': 'Swap fees: 0.25% of every swap output collected',
      'Message Fees': 'Chat-message fees: user payments to the AlloX message-purchase',
    },
  }
};

export default adapter;
