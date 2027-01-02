import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Contracts from https://docs.rysk.finance/resources/important-contracts
// Fee formula published for market makers: MIN(0.01 * UnderlyingPrice, 0.125 * OptionPrice) * Quantity
// https://docs.rysk.finance/rysk-v12-earn/protocol-and-product/makers-how-to-integrate-in-the-rfq
// Verified implementations:
// HyperEVM: https://repo.sourcify.dev/999/0x19F1E31395d6Bea34bB8ace81B5d7861aA8B1C76
// Ethereum: https://repo.sourcify.dev/1/0xeedb88400b1b14380192b217aa226004705863d0
const INITIAL_FEE_RECIPIENT = "0xfb69f38eae27705720eb4aabb04be9edbec5b555";

const chainConfig: Record<string, { rysk: string; mMarket: string; start: string; feeRecipientFromBlock?: number }> = {
  [CHAIN.HYPERLIQUID]: {
    rysk: "0x8C8bcb6D2c0E31c5789253EcC8431cA6209B4E35",
    mMarket: "0x691a5fc3a81a144e36c6C4fBCa1fC82843c80d0d",
    start: "2025-08-07",
    // feeRecipient() is not set before block 21891256 (2025-12-15 08:06:22 UTC);
    // until then fees were sent to INITIAL_FEE_RECIPIENT.
    feeRecipientFromBlock: 21891256,
  },
  [CHAIN.ETHEREUM]: {
    rysk: "0x7A3dDEac7A0AE6dfA9391C764499A3564F3c2AAd",
    mMarket: "0xc01c9EF5de5862354adD9501a29e8765cFF01c32",
    start: "2026-06-25",
  },
};

const INTERNAL_TRANSFER_INCREASE =
  "event InternalTransferIncrease(address indexed asset, address indexed user, uint256 amount)";
const TRANSFER_TO_USER =
  "event TransferToUser(address indexed asset, address indexed account, address indexed recipient, uint256 amount)";

const REVENUE_LABEL = "Trading Fees To Protocol";

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const { rysk, mMarket, feeRecipientFromBlock } = chainConfig[options.chain];
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  // only trades move balances inside MMarket; other withdrawals are not option trades
  const tradeLogs = await options.getLogs({ target: mMarket, eventAbi: INTERNAL_TRANSFER_INCREASE, onlyArgs: false });
  const tradeTxs = new Set(tradeLogs.map((log: any) => log.transactionHash.toLowerCase()));

  const toBlock = await options.getToBlock();
  const feeRecipient = feeRecipientFromBlock && toBlock < feeRecipientFromBlock
    ? INITIAL_FEE_RECIPIENT
    : (await options.api.call({ target: rysk, abi: "address:feeRecipient" })).toLowerCase();

  const withdrawals = await options.getLogs({ target: mMarket, eventAbi: TRANSFER_TO_USER, onlyArgs: false });
  withdrawals.forEach((log: any) => {
    if (!tradeTxs.has(log.transactionHash.toLowerCase()) || log.args.recipient.toLowerCase() !== feeRecipient) return;
    dailyFees.add(log.args.asset, log.args.amount, METRIC.TRADING_FEES);
    dailyRevenue.add(log.args.asset, log.args.amount, REVENUE_LABEL);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue: 0 };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Fees: "Trading fees sent to the Rysk feeRecipient on Rysk V12 option trades. Excludes option premiums paid to sellers and seller gas reimbursements sent to gasFeeRecipient.",
    Revenue: "All trading fees go to the Rysk feeRecipient.",
    ProtocolRevenue: "All trading fees go to the Rysk feeRecipient.",
    SupplySideRevenue: "Trades do not split the fee with option sellers or liquidity providers; option premiums go to sellers and are not counted as fees.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: "Trading fees on Rysk V12 covered call and cash-secured put trades.",
    },
    Revenue: {
      [REVENUE_LABEL]: "All trading fees go to the Rysk feeRecipient.",
    },
    ProtocolRevenue: {
      [REVENUE_LABEL]: "All trading fees go to the Rysk feeRecipient.",
    },
  },
};

export default adapter;
