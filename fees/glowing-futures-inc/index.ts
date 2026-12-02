import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Glowing Futures Inc. (CAPS), a fund launched on the GlazeCorp Launchpad (launch 35).
// Every 30-minute mining shift is paid in USDG: 80% goes to the outgoing miner (a transfer between miners, not a
// fee, as in the GlazeCorp adapter), 17.5% to the fund, which buys assets for CAPS holders (CAPS can be redeemed for
// a pro-rata share of them), 2% creator fee and 0.5% GlazeCorp protocol fee.
const MINE = "0x01AFa96Afccde2039073039B00A9631b74aE7465";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const CAPS = "0xA8614a2307c7Abb82Db0AB5193391deD5Beb6eF9";
// The creator fee went to the team wallet until 29 Nov 2026, then to the FeeSplitter, which sends it to the Employee
// Pension (USDG streamed to CAPS stakers) and the Shift Jackpot (paid to a randomly drawn miner).
const FEE_SPLITTER = "0xF0B86628962695C6cb2d8c4f01e711E3fef3A264";
// CAPS/WETH Uniswap v4 pool (1% fee): 30% of swap fees to GlazeCorp, 70% to the fund's creator side
const POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
// poolId of launch 35, as returned by the Launchpad's getLaunch(35) (the PoolKey hash)
const POOL_ID = "0x6cd3a046a0c44dfd348c3874f4b4aac9f5eecb5f9034a3ac71f84dbdc4d6b560";
// keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)"), the PoolManager's Swap event
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const swapEvent = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";
const GLAZECORP_SWAP_SHARE_BPS = 3000n;

// The splitter starts at a 50% jackpot share; the owner can change it (0 to 50%), which emits JackpotShareChanged.
// Read from logs rather than state so it works without an archive node.
// A block shortly before the FeeSplitter was deployed (it first received the creator fee at block 126,043,386)
const FEE_SPLITTER_FROM_BLOCK = 126_000_000;
async function jackpotShareAt(options: FetchOptions): Promise<bigint> {
  const changes = await options.getLogs({
    target: FEE_SPLITTER,
    eventAbi: "event JackpotShareChanged(uint256 oldBps, uint256 newBps)",
    fromBlock: FEE_SPLITTER_FROM_BLOCK,
    toBlock: await options.getToBlock(),
  });
  return changes.length ? BigInt(changes[changes.length - 1].newBps) : 5000n;
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [protocolLogs, creatorLogs, fundLogs, swapLogs] = await Promise.all([
    options.getLogs({ target: MINE, eventAbi: "event ProtocolFeeAccrued(address indexed beneficiary, uint256 indexed epochId, uint256 amount)" }),
    options.getLogs({ target: MINE, eventAbi: "event CreatorFeeAccrued(address indexed beneficiary, uint256 indexed epochId, uint256 amount)" }),
    options.getLogs({ target: MINE, eventAbi: "event RevenueDeposited(uint256 indexed epochId, address indexed revenueRouter, uint256 amount)" }),
    options.getLogs({ target: POOL_MANAGER, eventAbi: swapEvent, topics: [SWAP_TOPIC, POOL_ID] as any }),
  ]);

  fundLogs.forEach((log: any) => {
    dailyFees.add(USDG, log.amount, "Mining Fees To The Fund");
    dailyRevenue.add(USDG, log.amount, "Mining Fees To The Fund For CAPS Holders");
    dailyHoldersRevenue.add(USDG, log.amount, "Mining Fees To The Fund For CAPS Holders");
  });

  protocolLogs.forEach((log: any) => {
    dailyFees.add(USDG, log.amount, "Mining Fees To GlazeCorp");
    dailySupplySideRevenue.add(USDG, log.amount, "Mining Fees To GlazeCorp");
  });

  let jackpotBps: bigint | undefined;
  for (const log of creatorLogs as any[]) {
    const amount = BigInt(log.amount);
    dailyFees.add(USDG, amount, "Mining Creator Fees");
    if (String(log.beneficiary).toLowerCase() === FEE_SPLITTER.toLowerCase()) {
      if (jackpotBps === undefined) jackpotBps = await jackpotShareAt(options);
      const toJackpot = amount * jackpotBps / 10_000n;
      dailySupplySideRevenue.add(USDG, toJackpot, "Mining Creator Fees To The Shift Jackpot");
      dailyRevenue.add(USDG, amount - toJackpot, "Mining Creator Fees To CAPS Stakers");
      dailyHoldersRevenue.add(USDG, amount - toJackpot, "Mining Creator Fees To CAPS Stakers");
    } else {
      dailyRevenue.add(USDG, amount, "Mining Creator Fees To The Team");
      dailyProtocolRevenue.add(USDG, amount, "Mining Creator Fees To The Team");
    }
  }

  // Swap fees counted at swap time, valued in WETH (currencies are ordered by address). The fee is charged on the
  // input token; amounts are from the swapper's side, so a negative WETH amount means WETH was paid in.
  // Fees are in hundredths of a bip: 1_000_000 is the Uniswap v4 fee denominator.
  const wethIsCurrency0 = WETH.toLowerCase() < CAPS.toLowerCase();
  swapLogs.forEach((log: any) => {
    const wethAmount = BigInt(wethIsCurrency0 ? log.amount0 : log.amount1);
    const feePips = BigInt(log.fee);
    const fee = wethAmount < 0n
      ? -wethAmount * feePips / 1_000_000n                     // WETH in: the fee is a share of the WETH paid
      : wethAmount * feePips / (1_000_000n - feePips);         // CAPS in: WETH out is net of the fee, so gross it up
    const toGlazeCorp = fee * GLAZECORP_SWAP_SHARE_BPS / 10_000n;
    dailyFees.add(WETH, fee, "CAPS Swap Fees");
    dailySupplySideRevenue.add(WETH, toGlazeCorp, "CAPS Swap Fees To GlazeCorp");
    dailyRevenue.add(WETH, fee - toGlazeCorp, "CAPS Swap Fees To The Team");
    dailyProtocolRevenue.add(WETH, fee - toGlazeCorp, "CAPS Swap Fees To The Team");
  });

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "Mining payments other than the 80% passed to the outgoing miner (the fund's 17.5%, the 2% creator fee and the 0.5% GlazeCorp fee), plus the 1% swap fee on the CAPS/WETH pool.",
  UserFees: "Mining payments and swap fees paid by users, excluding the 80% of each mining payment that goes to the outgoing miner.",
  Revenue: "The fund's share of each mining payment, the part of the creator fee kept by the team or paid to CAPS stakers, and 70% of swap fees.",
  ProtocolRevenue: "The creator fee while it went to the team wallet (until 29 Nov 2026) and 70% of swap fees on the CAPS/WETH pool.",
  HoldersRevenue: "The fund's 17.5% of each mining payment, used to buy assets that CAPS holders can redeem pro rata, and the creator fee streamed in USDG to CAPS stakers in the Employee Pension.",
  SupplySideRevenue: "The 0.5% GlazeCorp fee on mining payments, 30% of swap fees paid to GlazeCorp, and the share of the creator fee paid out by the Shift Jackpot to miners.",
};

const breakdownMethodology = {
  Fees: {
    "Mining Fees To The Fund": "17.5% of each mining payment, in USDG, sent to the fund (all of the payment above the fees when there is no outgoing miner).",
    "Mining Creator Fees": "The 2% creator fee on each mining payment, in USDG.",
    "Mining Fees To GlazeCorp": "The 0.5% GlazeCorp protocol fee on each mining payment.",
    "CAPS Swap Fees": "The 1% swap fee on the CAPS/WETH Uniswap v4 pool, counted when each swap happens, valued on the WETH side.",
  },
  UserFees: {
    "Mining Fees To The Fund": "Paid by miners and sent to the fund.",
    "Mining Creator Fees": "Paid by miners as the creator fee.",
    "Mining Fees To GlazeCorp": "Paid by miners as the GlazeCorp protocol fee.",
    "CAPS Swap Fees": "Paid by traders on the CAPS/WETH pool.",
  },
  Revenue: {
    "Mining Fees To The Fund For CAPS Holders": "17.5% of each mining payment, sent to the fund, which buys tokenized stocks, CAPS buybacks and CAPS/WETH liquidity held for CAPS holders.",
    "Mining Creator Fees To CAPS Stakers": "The pension's share of the creator fee (currently half), streamed in USDG to CAPS stakers.",
    "Mining Creator Fees To The Team": "The creator fee while it was paid to the team wallet (until 29 Nov 2026).",
    "CAPS Swap Fees To The Team": "70% of swap fees on the CAPS/WETH pool, paid to the fund's creator side.",
  },
  ProtocolRevenue: {
    "Mining Creator Fees To The Team": "The creator fee while it was paid to the team wallet (until 29 Nov 2026).",
    "CAPS Swap Fees To The Team": "70% of swap fees on the CAPS/WETH pool, paid to the fund's creator side.",
  },
  HoldersRevenue: {
    "Mining Fees To The Fund For CAPS Holders": "17.5% of each mining payment, sent to the fund, which buys assets CAPS holders can redeem pro rata.",
    "Mining Creator Fees To CAPS Stakers": "The pension's share of the creator fee (currently half), streamed in USDG to CAPS stakers.",
  },
  SupplySideRevenue: {
    "Mining Fees To GlazeCorp": "The 0.5% GlazeCorp protocol fee on each mining payment.",
    "Mining Creator Fees To The Shift Jackpot": "The jackpot's share of the creator fee (currently half), paid to a randomly drawn miner.",
    "CAPS Swap Fees To GlazeCorp": "30% of swap fees on the CAPS/WETH pool, paid to GlazeCorp.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-18",
  methodology,
  breakdownMethodology,
};

export default adapter;
