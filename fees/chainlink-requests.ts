import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const topic0 = '0xd8d7ecc4800d25fa53ce0372f13a416d98907a7ef3d8d3bdd79cf4fe75529c65'
const request = "event OracleRequest(bytes32 indexed specId, address requester, bytes32 requestId, uint256 payment, address callbackAddr, bytes4 callbackFunctionId, uint256 cancelExpiration, uint256 dataVersion, bytes data)"

// Overtime oracles paid in OTP (no price) instead of LINK
const otpPaidOracles: Record<string, string> = {
  [CHAIN.OPTIMISM]: '0x8318b56352db3cf696bafef4bb0f71eed910acca',
  [CHAIN.ARBITRUM]: '0x739347344c4f2101f7bea345307fcd619956cbc0',
}

const getTotalPaymentFromLogs = async (fromBlock: number, toBlock: number, getLogs: FetchOptions['getLogs'], chain: string) => {
  const BATCH_SIZE = 10_000;
  let totalParsedAmount = 0n;

  for (let start = fromBlock; start <= toBlock; start += BATCH_SIZE + 1) {
    const end = Math.min(start + BATCH_SIZE, toBlock);

    const logs = await getLogs({
      noTarget: true,
      fromBlock: start,
      toBlock: end,
      topics: [topic0],
      eventAbi: request,
      onlyArgs: false,
    });

    for (const log of logs) {
      if (log.address.toLowerCase() === otpPaidOracles[chain]) continue;
      totalParsedAmount += log.args.payment;
    }
  }

  return totalParsedAmount;
};

const fetch = async ({ getFromBlock, getToBlock, createBalances, getLogs, chain }: FetchOptions) => {
  const [fromBlock, toBlock] = await Promise.all([getFromBlock(), getToBlock()])
  const dailyFees = createBalances()
  const amount = await getTotalPaymentFromLogs(fromBlock, toBlock, getLogs, chain)

  dailyFees.addCGToken('chainlink', Number(amount) / 1e18)
  return { dailyFees, dailySupplySideRevenue: dailyFees }
}

const methodology = {
  Fees: "LINK payments recorded in OracleRequest events. Excludes the Overtime oracles on Optimism and Arbitrum, which are paid in OTP.",
  SupplySideRevenue: "All LINK payments go directly to the oracle node operators who fulfill the requests.",
}

const adapter: SimpleAdapter = {
  methodology,
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM, CHAIN.BSC, CHAIN.POLYGON, CHAIN.OPTIMISM, CHAIN.ARBITRUM, CHAIN.AVAX],
  start: '2023-02-03',
  isExpensiveAdapter: true,
}
export default adapter;
