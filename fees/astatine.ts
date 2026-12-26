import { ChainApi } from "@defillama/sdk";
import asyncRetry from "async-retry";
import { id } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { httpGet } from "../utils/fetchURL";

// https://github.com/Jecta-ai/astatine-miner/blob/main/deployments/mainnet.toml
const MINERS = [
  "0xf92D6980087347032ED6a86AD557EC83bF76891d",
  "0xBAFeb47635ff1A9B92Fc3121CC993ae0ecb399f7",
  "0x9ef27bc7048D9b59B00057fdF8cDbD792Fa43e44",
  "0x7C827530eDE8fa5d0C38501ce1bAbE2B48Cfbd69",
  "0x596B7d46ea015fb70Dd1bc0125F2eb0A03cE9CF4",
  "0x3ef5b4a5588c9A955e8d8B32CbaD52668dcfD3DA",
  "0x0876fE93935efF7F37bF425DC326da8c06e065dA",
  "0x64A8b8a513635a7F09AF797B76c25AA099c8F5ee",
  "0xb48bc5f57B352f008baE6044B1A9116C10647536",
];

// revenueRecipient() of every miner. Phase 0 sends all fees to the protocol, later phases use the split below.
const REVENUE_CONTROLLER = "0xdbB1dE4ad73f68dBbE9990F3B670017Cf2776d8C";
// TREASURY_BPS() and STAKING_BPS() of the controller, the remaining 30% is BUYBACK_BPS()
const TREASURY_BPS = 3000n;
const STAKING_BPS = 4000n;

// https://www.multicall3.com/deployments
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE_ABI = "function aggregate(tuple(address target, bytes callData)[] calls) payable returns (uint256 blockNumber, bytes[] returnData)";
const TOTAL_FEES_CALLDATA = id("totalFeesCollected()").slice(0, 10);
const PHASE_CALLDATA = id("phase()").slice(0, 10);

const LABELS = {
  fees: "Submission Fees",
  protocol: "Submission Fees To Protocol",
  stakers: "Submission Fees To AST Stakers",
  buybacks: "Submission Fees To AST Buybacks",
};

const getFeeState = async (chain: string, timestamp: number): Promise<{ totalFees: bigint; phase: bigint }> => {
  const { height } = await httpGet(`https://coins.llama.fi/block/${chain}/${timestamp}`);
  if (!height) throw new Error(`Astatine: no injective block for timestamp ${timestamp}`);
  const api = new ChainApi({ chain, block: height });
  const calls: any = [...MINERS.map((miner) => [miner, TOTAL_FEES_CALLDATA]), [REVENUE_CONTROLLER, PHASE_CALLDATA]];
  // Injective RPCs sometimes answer a historical call with the latest state
  return asyncRetry(async () => {
    const { blockNumber, returnData } = await api.call({ target: MULTICALL3, abi: AGGREGATE_ABI, params: [calls] });
    if (Number(blockNumber) !== Number(height)) throw new Error(`Astatine: RPC returned block ${blockNumber} instead of ${height}`);
    const values: bigint[] = returnData.map((data: string) => BigInt(data));
    const totalFees = values.slice(0, MINERS.length).reduce((sum, fees) => sum + fees, 0n);
    return { totalFees, phase: values[MINERS.length] };
  }, { retries: 4, minTimeout: 500 });
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const before = await getFeeState(options.chain, options.startTimestamp);
  const after = await getFeeState(options.chain, options.endTimestamp);

  const fees = after.totalFees - before.totalFees;
  const isSplitActive = after.phase !== 0n;
  const protocolFees = isSplitActive ? (fees * TREASURY_BPS) / 10_000n : fees;
  const stakerFees = isSplitActive ? (fees * STAKING_BPS) / 10_000n : 0n;
  const buybackFees = fees - protocolFees - stakerFees;

  dailyFees.addGasToken(fees, LABELS.fees);
  dailyProtocolRevenue.addGasToken(protocolFees, LABELS.protocol);
  dailyHoldersRevenue.addGasToken(stakerFees, LABELS.stakers);
  dailyHoldersRevenue.addGasToken(buybackFees, LABELS.buybacks);
  dailyRevenue.add(dailyProtocolRevenue);
  dailyRevenue.add(dailyHoldersRevenue);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "INJ paid by miners for each proof they submit to the nine Astatine mining contracts (0.003 INJ per proof), including proofs that do not win. Network gas is excluded.",
  Revenue: "All proof submission fees. Miners are rewarded in AST from a pre-funded reserve, not from these fees.",
  ProtocolRevenue: "All proof submission fees while the protocol collects its first 350 INJ to seed the AST/INJ liquidity pool, then the 30% treasury share.",
  HoldersRevenue: "Nothing while the protocol collects its first 350 INJ for the AST/INJ liquidity pool, then 40% of submission fees paid to AST stakers and 30% used to buy back AST.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.fees]: "0.003 INJ paid by miners for each proof submitted, including proofs that do not win.",
  },
  Revenue: {
    [LABELS.protocol]: "Submission fees that seed the AST/INJ liquidity pool (100% of fees at first), then the 30% treasury share.",
    [LABELS.stakers]: "40% of submission fees, paid to AST stakers once the liquidity pool is funded.",
    [LABELS.buybacks]: "30% of submission fees, used to buy back AST once the liquidity pool is funded.",
  },
  ProtocolRevenue: {
    [LABELS.protocol]: "Submission fees that seed the AST/INJ liquidity pool (100% of fees at first), then the 30% treasury share.",
  },
  HoldersRevenue: {
    [LABELS.stakers]: "40% of submission fees, paid to AST stakers once the liquidity pool is funded.",
    [LABELS.buybacks]: "30% of submission fees, used to buy back AST once the liquidity pool is funded.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INJECTIVE],
  start: "2026-12-16",
  methodology,
  breakdownMethodology,
};

export default adapter;
