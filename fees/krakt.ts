import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://github.com/kraktdotfun/contracts
const hook = "0xdbb6eae350374ab9c6b5fc65f00b8f3532cd60cc";
const vault = "0x95f8227c06157cc136b573f3827e6b340ee1dd77";
const buy = "event Buy(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 quoteIn, uint256 tokensOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)";
const sell = "event Sell(address indexed token, address indexed trader, address indexed referrer, bytes32 marketId, uint256 tokensIn, uint256 quoteOut, uint256 platformFee, uint256 projectFee, uint160 sqrtPriceX96)";
const referral = "event ReferralCredited(address indexed token, address indexed trader, address indexed referrer, address quote, uint256 amount)";
const platform = "Platform fees", project = "Creator and holder fees", referrals = "Referral credits", treasury = "Treasury fees";

async function fetch(options: FetchOptions) {
  const [buys, sells, credits] = await Promise.all([
    options.getLogs({ target: hook, eventAbi: buy }),
    options.getLogs({ target: hook, eventAbi: sell }),
    options.getLogs({ target: vault, eventAbi: referral }),
  ]);
  const trades = [...buys, ...sells];
  const ids = Array.from(new Set<string>(trades.map(t => t.marketId)));
  const pools = ids.length ? await options.api.multiCall({
    abi: "function poolConfig(bytes32) view returns (address token, address quote, address adapter)",
    calls: ids.map(id => ({ target: hook, params: [id] })),
  }) : [];
  const byId = new Map(ids.map((id, i) => [id, pools[i]]));
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  const net = new Map<string, bigint>();
  for (const trade of trades) {
    const pool = byId.get(trade.marketId);
    if (!pool || pool[0].toLowerCase() !== trade.token.toLowerCase()) throw new Error("Unknown Krakt pool");
    const quote = pool[1].toLowerCase();
    const fee = BigInt(trade.platformFee);
    dailyFees.add(quote, fee, platform);
    dailyFees.add(quote, trade.projectFee, project);
    dailySupplySideRevenue.add(quote, trade.projectFee, project);
    net.set(quote, (net.get(quote) ?? 0n) + fee);
  }
  for (const credit of credits) {
    const quote = credit.quote.toLowerCase();
    dailySupplySideRevenue.add(quote, credit.amount, referrals);
    net.set(quote, (net.get(quote) ?? 0n) - BigInt(credit.amount));
  }
  for (const [quote, amount] of net) {
    if (amount < 0n) throw new Error("Krakt referral credits exceed platform fees");
    dailyRevenue.add(quote, amount, treasury);
  }
  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone() };
}

const netDescription = "Platform fees retained by the treasury after referral credits.";
const projectDescription = "Trading fees allocated to token creators and their holder reward modules.";
const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.INK],
  start: "2026-12-16",
  pullHourly: true,
  fetch,
  methodology: {
    Fees: "Platform and project fees paid on buys and sells across Krakt launchpad markets on Ink.",
    SupplySideRevenue: "Project fees for creators and holders plus referral credits.",
    Revenue: netDescription,
    ProtocolRevenue: netDescription,
  },
  breakdownMethodology: {
    Fees: { [platform]: "Platform fees before referral credits.", [project]: projectDescription },
    SupplySideRevenue: { [project]: projectDescription, [referrals]: "Platform fees credited to referrers." },
    Revenue: { [treasury]: netDescription },
    ProtocolRevenue: { [treasury]: netDescription },
  },
};

export default adapter;
