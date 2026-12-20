import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://krakt.fun/api/v1/contracts
const hook = "0xdbb6eae350374ab9c6b5fc65f00b8f3532cd60cc";
const feeVault = "0x95f8227c06157cc136b573f3827e6b340ee1dd77";

const buyEvent = "event Buy(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 quoteIn, uint256 tokensOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)";
const sellEvent = "event Sell(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 tokensIn, uint256 quoteOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)";
const referralCreditedEvent = "event ReferralCredited(address indexed token, address indexed trader, address indexed referrer, address quote, uint256 amount)";
const poolConfigAbi = "function poolConfig(bytes32) view returns (address token, address quote, address adapter)";

const TRADING_FEES = "Trading Fees";
const TRADING_FEES_TO_CREATORS = "Trading Fees To Creators And Holders";
const TRADING_FEES_TO_REFERRERS = "Trading Fees To Referrers";
const TRADING_FEES_TO_TREASURY = "Trading Fees To Treasury";

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  const [buys, sells, referralCredits] = await Promise.all([
    options.getLogs({ target: hook, eventAbi: buyEvent }),
    options.getLogs({ target: hook, eventAbi: sellEvent }),
    options.getLogs({ target: feeVault, eventAbi: referralCreditedEvent }),
  ]);
  const trades = [...buys, ...sells];
  const marketIds = [...new Set<string>(trades.map(trade => trade.marketId))];
  const pools = await options.api.multiCall({ abi: poolConfigAbi, calls: marketIds.map(id => ({ target: hook, params: [id] })) });
  const quoteByMarket = new Map<string, string>(marketIds.map((id, i) => [id, pools[i].quote]));

  for (const trade of trades) {
    const quote = quoteByMarket.get(trade.marketId)!;
    dailyFees.add(quote, trade.platformFee, TRADING_FEES);
    dailyFees.add(quote, trade.projectFee, TRADING_FEES);
    dailyRevenue.add(quote, trade.platformFee, TRADING_FEES_TO_TREASURY);
    dailySupplySideRevenue.add(quote, trade.projectFee, TRADING_FEES_TO_CREATORS);
  }
  for (const credit of referralCredits) {
    dailyRevenue.subtractToken(credit.quote, credit.amount, TRADING_FEES_TO_TREASURY);
    dailySupplySideRevenue.add(credit.quote, credit.amount, TRADING_FEES_TO_REFERRERS);
  }

  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-16",
  methodology: {
    Fees: "Trading fees paid by traders on every buy and sell in Krakt launchpad markets: 1% to 4% of the quote amount, a platform fee (0-1%) plus a creator fee (0-3%), fixed per market at launch.",
    SupplySideRevenue: "Creator fees paid to token creators and their holder reward modules, plus the share of platform fees credited to referrers.",
    Revenue: "Platform fees kept by the Krakt treasury after referral credits.",
    ProtocolRevenue: "Platform fees kept by the Krakt treasury after referral credits.",
  },
  breakdownMethodology: {
    Fees: {
      [TRADING_FEES]: "Platform fee (0-1%) plus creator fee (0-3%) charged on the quote side of every buy and sell.",
    },
    SupplySideRevenue: {
      [TRADING_FEES_TO_CREATORS]: "Creator fee (0-3%) paid to the token's creator and its holder reward module.",
      [TRADING_FEES_TO_REFERRERS]: "Share of the platform fee credited to referrers, up to 50% of the platform fee.",
    },
    Revenue: {
      [TRADING_FEES_TO_TREASURY]: "Platform fee (0-1%) kept by the Krakt treasury after referral credits.",
    },
    ProtocolRevenue: {
      [TRADING_FEES_TO_TREASURY]: "Platform fee (0-1%) kept by the Krakt treasury after referral credits.",
    },
  },
};

export default adapter;
