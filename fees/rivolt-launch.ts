import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

// Rivolt Launch: tokens are launched straight into Uniswap v4 pools. The hook takes the fee of every swap in the
// pool's quote asset and emits SwapFeesV2. Volume is not reported here: the pools are Uniswap v4's.
// Addresses: https://rivolt.cc/api/config ("generations")
const GENERATIONS = [
  { factory: "0x7C351E329AEf2B4ECdf9531d1Ab7939620D00a2e", hook: "0x9510E2fA4e56bdB0dd8771389A25c10E62dF20Cc", fromBlock: 100401625 }, // 2026-11-15
  { factory: "0x9a4631713292794c9d0C2cDC029419cB753CB946", hook: "0x72c32e404e2Ada34D08E71eAb57E2D0DDDe8E8cc", fromBlock: 103840113 }, // 2026-12-22
];

// $RIVOLT, launched on Rivolt Launch by the team: its 0.5% creator fee is the project's own income
const RIVOLT = "0x25A8722C428943784F2942F1cc9CD7D5e392f568".toLowerCase();

// Platform fees paid in USDC or WAVAX go to the flywheel, which shares them by constants of its contract:
// 60% buys $RIVOLT back (half burned, half to stakers), 40% stays with the protocol (vault, team, operations).
// Platform fees in any other quote asset go to the treasury.
const FLYWHEEL = "0x1cCC13a7Fc3b58d183a3017CB445A9ccdC549Ea5";
const FLYWHEEL_ASSETS = [ADDRESSES.avax.USDC, ADDRESSES.avax.WAVAX].map((a) => a.toLowerCase());
const PROTOCOL_PERCENT_OF_FLYWHEEL = 40n;

const abi = {
  launched: "event LaunchedV2(address indexed token, address indexed creator, address indexed quote, address vault, bytes32 poolId, bytes32 metadataHash, (uint8 mode, uint16 buyFeeBps, uint16 sellFeeBps, uint16 creatorBps, uint16 holderBps, uint16 buybackBps, uint16 liquidityBps) policy, uint160 sqrtPriceX96)",
  swapFees: "event SwapFeesV2(bytes32 indexed poolId, address indexed token, bool buy, uint256 platform, uint256 tokenFees)",
  buyback: "event Buyback(uint256 wavaxSpent, uint256 rivoltBought, uint256 burned, uint256 toStakers)",
};

const LABELS = {
  platform: "Platform Swap Fees",
  token: "Token Swap Fees",
  platformToProtocol: "Platform Swap Fees To Protocol",
  platformToBuybacks: "Platform Swap Fees To RIVOLT Buybacks",
  rivoltToProtocol: "RIVOLT Creator Fees To Protocol",
  creators: "Token Swap Fees To Creators",
  holders: "Token Swap Fees To Launched Token Holders",
  buyback: "Token Swap Fees To Launched Token Buybacks",
  liquidity: "Token Swap Fees To Launched Token Liquidity",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const { factory, hook, fromBlock } of GENERATIONS) {
    const swaps = await options.getLogs({ target: hook, eventAbi: abi.swapFees });
    if (!swaps.length) continue;

    // the quote asset and the fee policy of a token are fixed at launch
    const launches = await options.getLogs({ target: factory, eventAbi: abi.launched, fromBlock, cacheInCloud: true });
    const byToken = new Map<string, any>(launches.map((log: any) => [log.token.toLowerCase(), log]));

    for (const { token, platform, tokenFees } of swaps) {
      const launch = byToken.get(token.toLowerCase());
      if (!launch) throw new Error(`Rivolt Launch: no launch found for ${token}`);
      const { quote, policy } = launch;

      dailyFees.add(quote, platform, LABELS.platform);
      dailyFees.add(quote, tokenFees, LABELS.token);

      const platformFee = BigInt(platform);
      const toProtocol = FLYWHEEL_ASSETS.includes(quote.toLowerCase()) ? (platformFee * PROTOCOL_PERCENT_OF_FLYWHEEL) / 100n : platformFee;
      dailyRevenue.add(quote, toProtocol, LABELS.platformToProtocol);
      dailyRevenue.add(quote, platformFee - toProtocol, LABELS.platformToBuybacks);
      dailyProtocolRevenue.add(quote, toProtocol, LABELS.platformToProtocol);

      const fee = BigInt(tokenFees);
      const holders = (fee * BigInt(policy.holderBps)) / 10000n;
      const buyback = (fee * BigInt(policy.buybackBps)) / 10000n;
      const liquidity = (fee * BigInt(policy.liquidityBps)) / 10000n;
      const creator = fee - holders - buyback - liquidity;

      if (token.toLowerCase() === RIVOLT) {
        dailyRevenue.add(quote, creator, LABELS.rivoltToProtocol);
        dailyProtocolRevenue.add(quote, creator, LABELS.rivoltToProtocol);
      } else {
        dailySupplySideRevenue.add(quote, creator, LABELS.creators);
      }
      dailySupplySideRevenue.add(quote, holders, LABELS.holders);
      dailySupplySideRevenue.add(quote, buyback, LABELS.buyback);
      dailySupplySideRevenue.add(quote, liquidity, LABELS.liquidity);
    }
  }

  // counted when the buyback happens, which can be on another day than the fees that paid for it
  const buybacks = await options.getLogs({ target: FLYWHEEL, eventAbi: abi.buyback });
  buybacks.forEach((log: any) => dailyHoldersRevenue.add(ADDRESSES.avax.WAVAX, log.wavaxSpent, METRIC.TOKEN_BUY_BACK));

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const FEES = {
  [LABELS.platform]: "The 1% Rivolt takes on every buy and sell of a launched token.",
  [LABELS.token]: "The token's own fee on every buy and sell, set by its creator at launch.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.AVAX],
  start: "2026-11-24", // first trade
  methodology: {
    Fees: "All fees paid on swaps of tokens launched on Rivolt: the 1% platform fee and the token's own fee.",
    UserFees: "All fees paid on swaps of tokens launched on Rivolt: the 1% platform fee and the token's own fee.",
    Revenue: "The 1% platform fee, and the creator fee of $RIVOLT, the project's own token.",
    ProtocolRevenue: "40% of the platform fees paid in USDC or WAVAX, all platform fees paid in other assets, and the creator fee of $RIVOLT.",
    HoldersRevenue: "WAVAX spent buying $RIVOLT back on the market. Half of what is bought is burned, half goes to $RIVOLT stakers.",
    SupplySideRevenue: "The token's own fee, shared between its creator, its holders, its buybacks and its liquidity as set at launch.",
  },
  breakdownMethodology: {
    Fees: FEES,
    UserFees: FEES,
    Revenue: {
      [LABELS.platformToProtocol]: "40% of the platform fees paid in USDC or WAVAX, and all platform fees paid in other assets.",
      [LABELS.platformToBuybacks]: "60% of the platform fees paid in USDC or WAVAX, set aside to buy $RIVOLT back.",
      [LABELS.rivoltToProtocol]: "The 0.5% creator fee on swaps of $RIVOLT, which the team launched.",
    },
    ProtocolRevenue: {
      [LABELS.platformToProtocol]: "The part of the platform fee that is not set aside for $RIVOLT buybacks.",
      [LABELS.rivoltToProtocol]: "The 0.5% creator fee on swaps of $RIVOLT, which the team launched.",
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: "WAVAX spent by the flywheel contract buying $RIVOLT back.",
    },
    SupplySideRevenue: {
      [LABELS.creators]: "Part of the token fees paid to the creators of launched tokens.",
      [LABELS.holders]: "Part of the token fees paid to the holders of launched tokens.",
      [LABELS.buyback]: "Part of the token fees used to buy back and burn launched tokens.",
      [LABELS.liquidity]: "Part of the token fees added to the liquidity of launched tokens.",
    },
  },
};

export default adapter;
