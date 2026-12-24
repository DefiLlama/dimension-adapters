import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Contracts: https://github.com/meridianxfun/meridian-protocol
const FACTORY = "0x7c504193ce1aC4Ae4C54187CB7ce526c135c88bc";
const STAKING = "0xc2842f9e1a65c846cdb362d55fdb2e65a100577a";
const BUYBACK_ENGINE = "0x0Aaf8e4D6748D168995EbC7664470251A6F22769";
// factory.treasury(), also the creator fee recipient of MRDN
const TREASURY = "0xDbd24cDeDc947B820b23ac47BD7B66A81C2Bf171";
const MRDN = "0xe7d95AF2A587407fCEfc732c8755c3A693bf37E6";
const MRDN_WETH_POOL = "0x5555457620132D1f6ed8F33A9931a7a773EfEFe7";
const WETH = ADDRESSES[CHAIN.INK].WETH;

// 20% protocol / 80% creator split hardcoded in MeridianV3Factory.collectFees
const PROTOCOL_BPS = 2_000n;
const BPS = 10_000n;

const abis = {
  feesCollected: "event FeesCollected(address indexed token, uint256 anchorFees, uint256 tokenFeesBurned)",
  rewardStreamFunded: "event RewardStreamFunded(address indexed caller, uint256 amount, uint256 duration, uint256 rewardRate)",
  buybackExecuted: "event AutonomousBuybackExecuted(address indexed caller, uint256 totalWethIn, uint256 keeperBounty, uint256 wethStreamedToStakers, uint256 mrdnBought, uint256 mrdnBurned, uint256 mrdnStreamedToStakers, uint256 timestamp)",
  tokenIndexPlusOne: "function tokenIndexPlusOne(address) view returns (uint256)",
  allTokens: "function allTokens(uint256) view returns (address token, address pool, address anchorToken, address creator, string name, string symbol, string imageURI, string description, string socials, uint256 createdAt, uint256 totalSupply, uint16 tradeFeeBps, uint8 feeMode, bool antiSnipe, uint256 lpTokenId, int24 initTick)",
  tokenFeeRecipients: "function tokenFeeRecipients(address, uint256) view returns (address)",
  tokenFeeSharesBps: "function tokenFeeSharesBps(address, uint256) view returns (uint16)",
  slot0: "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
};

const LABELS = {
  FEES: "LP Trading Fees",
  TREASURY: "LP Trading Fees To Treasury",
  CREATORS: "LP Trading Fees To Creators",
  BURN: "MRDN LP Fees Burned",
  STAKERS: "Staking Rewards To MRDN Stakers",
};

const getTokenConfigs = async (options: FetchOptions, tokens: string[]) => {
  const indexes = await options.api.multiCall({ target: FACTORY, abi: abis.tokenIndexPlusOne, calls: tokens });
  const infos = await options.api.multiCall({ target: FACTORY, abi: abis.allTokens, calls: indexes.map((index) => Number(index) - 1) });
  const firstRecipientCalls = tokens.map((token) => ({ params: [token, 0] }));
  const recipients = await options.api.multiCall({ target: FACTORY, abi: abis.tokenFeeRecipients, calls: firstRecipientCalls });
  const shares = await options.api.multiCall({ target: FACTORY, abi: abis.tokenFeeSharesBps, calls: firstRecipientCalls });

  return new Map(tokens.map((token, i) => [token, {
    anchorToken: infos[i].anchorToken as string,
    treasuryShareBps: recipients[i].toLowerCase() === TREASURY.toLowerCase() ? BigInt(shares[i]) : 0n,
  }]));
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();

  const collections = await options.getLogs({ target: FACTORY, eventAbi: abis.feesCollected });
  const rewardStreams = await options.getLogs({ target: STAKING, eventAbi: abis.rewardStreamFunded });
  const buybacks = await options.getLogs({ target: BUYBACK_ENGINE, eventAbi: abis.buybackExecuted });

  const tokenConfigs = await getTokenConfigs(options, [...new Set<string>(collections.map((log) => log.token))]);
  let mrdnBurned = 0;

  for (const { token, anchorFees, tokenFeesBurned } of collections) {
    const { anchorToken, treasuryShareBps } = tokenConfigs.get(token)!;
    const protocolCut = (anchorFees * PROTOCOL_BPS) / BPS;
    const creatorCut = anchorFees - protocolCut;
    const treasuryCreatorCut = (creatorCut * treasuryShareBps) / BPS;
    const treasuryTotal = protocolCut + treasuryCreatorCut;

    dailyFees.add(anchorToken, anchorFees, LABELS.FEES);
    dailyRevenue.add(anchorToken, treasuryTotal, LABELS.TREASURY);
    dailyProtocolRevenue.add(anchorToken, treasuryTotal, LABELS.TREASURY);
    dailySupplySideRevenue.add(anchorToken, creatorCut - treasuryCreatorCut, LABELS.CREATORS);

    if (token.toLowerCase() === MRDN.toLowerCase()) mrdnBurned += Number(tokenFeesBurned);
  }

  if (mrdnBurned > 0) {
    // MRDN has no price feed, so burned fees are valued in WETH at the pool price (WETH is token0)
    const { sqrtPriceX96 } = await options.api.call({ target: MRDN_WETH_POOL, abi: abis.slot0 });
    const mrdnPerWeth = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
    const burnedInWeth = mrdnBurned / mrdnPerWeth;

    dailyFees.add(WETH, burnedInWeth, LABELS.FEES);
    dailyRevenue.add(WETH, burnedInWeth, LABELS.BURN);
    dailyHoldersRevenue.add(WETH, burnedInWeth, LABELS.BURN);
  }

  for (const { amount } of rewardStreams) {
    dailyHoldersRevenue.add(WETH, amount, LABELS.STAKERS);
    dailyProtocolRevenue.subtractToken(WETH, amount, LABELS.TREASURY);
  }

  for (const { totalWethIn, keeperBounty, wethStreamedToStakers } of buybacks) {
    const wethToHolders = totalWethIn - keeperBounty;
    dailyHoldersRevenue.add(WETH, wethStreamedToStakers, LABELS.STAKERS);
    dailyHoldersRevenue.add(WETH, wethToHolders - wethStreamedToStakers, METRIC.TOKEN_BUY_BACK);
    dailyProtocolRevenue.subtractToken(WETH, wethToHolders, LABELS.TREASURY);
  }

  return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyHoldersRevenue, dailyProtocolRevenue };
};

const methodology = {
  Fees: "1% Uniswap V3 LP fees paid by traders on Meridian launchpad pools, counted when collected. Includes the quote-token side (WETH, USDC, xStocks) of all pools and the MRDN side of the MRDN pool. Other launched tokens collected as fees are burned and not counted.",
  Revenue: "20% of collected quote-token fees, plus the 80% creator share on tokens whose fee recipient is the Meridian treasury (including MRDN), plus MRDN fees that are burned.",
  ProtocolRevenue: "20% of collected quote-token fees, plus the 80% creator share on tokens whose fee recipient is the Meridian treasury (including MRDN), minus WETH the treasury spends on MRDN staking rewards and buybacks.",
  HoldersRevenue: "MRDN fees burned on collection, WETH rewards the treasury funds for MRDN stakers, and WETH spent on MRDN buybacks. Rewards paid in the treasury's own MRDN are not counted.",
  SupplySideRevenue: "80% of collected quote-token fees, paid to third-party token creators and their chosen fee recipients.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.FEES]: "1% LP fees paid by traders: the quote-token side of all launchpad pools and the MRDN side of the MRDN pool.",
  },
  Revenue: {
    [LABELS.TREASURY]: "20% of quote-token fees, plus the 80% creator share on tokens whose fee recipient is the treasury.",
    [LABELS.BURN]: "MRDN collected as LP fees and sent to the dead address, valued at the MRDN/WETH pool price.",
  },
  ProtocolRevenue: {
    [LABELS.TREASURY]: "20% of quote-token fees, plus the 80% creator share on tokens whose fee recipient is the treasury, minus WETH spent on MRDN staking rewards and buybacks.",
  },
  HoldersRevenue: {
    [LABELS.BURN]: "MRDN collected as LP fees and sent to the dead address, valued at the MRDN/WETH pool price.",
    [LABELS.STAKERS]: "WETH rewards for MRDN stakers, counted when the treasury or the buyback engine funds them.",
    [METRIC.TOKEN_BUY_BACK]: "WETH spent by the buyback engine to buy MRDN, which is burned or given to stakers.",
  },
  SupplySideRevenue: {
    [LABELS.CREATORS]: "80% of quote-token fees, paid to third-party token creators and their chosen fee recipients.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // staking rewards and buybacks can exceed the fees collected in the same hour
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-17",
  methodology,
  breakdownMethodology,
};

export default adapter;
