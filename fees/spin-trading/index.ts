import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { fetchBuilderCodeRevenue } from "../../helpers/hyperliquid";

// Spin (spin.trading): AI trading agents. Each Spinner NFT has its own ERC-6551 wallet, and its agent
// trades through the Spin guard, which takes a 0.5% fee on each trade. The guard's fees go to the
// FeeSplitter: its burn share to a wallet that buys $SPIN and burns it, the rest to the treasury.
// A holder pays an activation fee in $SPIN to start a Spinner's agent: part of it is burned, the rest
// goes to the treasury. Spinners are minted for $SPIN, paid to the treasury. Agents' perps trades on
// Hyperliquid carry Spin's builder code. $SPIN launched on Torch, whose fee router turns each buy's tax
// into ETH and pays the token creator's share (Spin's) on claim.

const SPINNERS = "0xcdbCe79E9a7C6815E7E2926F410A92ab666FDFB5";
const GUARDS = [
  "0xC82694a63cCf7b65d911d2Ad132159f8506d439b", // SpinBotGuard
  "0x70c16Ad7CEB4c16826e6679793Dec747100ae5f8", // SpinBotGuardV2
];
// The FeeSplitter's burn share, and the collection's mint and activation token and treasury: each set
// once and never changed (BurnShareSet, PriceSet, ActivationSet; no TreasurySet). Constants, because
// the chain's public RPCs keep no state older than a few weeks.
const BURN_BPS = 7000n;
const TREASURY = "0x6d5dc628dAf2C6608D9DE1C9Af19564D36f46Fbf";
const HYPERLIQUID_BUILDER = "0x01cdf3f5e76e72eac2b634535c281ae680696b26";
// $SPIN is priced by its CoinGecko id, not by its Robinhood Chain address.
const SPIN = "0x4497957bacc03d67012dec81b27faece952b1111";
const SPIN_COINGECKO_ID = "spin-2";
const TORCH_FEE_ROUTER = "0x340278A0eF7c7e83418771504871619453bd0fA6";

const TRADED = "event Traded(address indexed account, address indexed venue, int256 ethDelta, uint256 fee, uint256 gasRefund)";
const ACTIVATED = "event Activated(uint256 indexed tokenId, address indexed holder, uint256 fee, uint256 burned)";
const NFT_TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)";
const TOKEN_TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
const SETTLED = "event Settled(address indexed token, uint256 tokensIn, uint256 ethOut, uint256 torchEth, uint256 creatorEth, uint256 holdersEth, uint256 liqEth)";
const SETTLED_TOPIC = "0x2fc4244f080390d49097358640c955944eb61b72a62b04d67d1ded60d274d95e";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ZERO = "0x0000000000000000000000000000000000000000";

const TRADING_FEES = METRIC.TRADING_FEES;
const ACTIVATION_FEES = "Agent Activation Fees";
const MINT_FEES = "Spinner Mint Fees";
const BUILDER_FEES = "Hyperliquid Builder Code Fees";
const CREATOR_FEES = "SPIN Token Creator Fees";
const TRADING_TO_BURN = "Trading Fees To SPIN Buy Back And Burn";
const TRADING_TO_TREASURY = "Trading Fees To Treasury";
const ACTIVATION_BURNED = "Activation Fees Burned";
const ACTIVATION_TO_TREASURY = "Activation Fees To Treasury";
const MINT_TO_TREASURY = "Mint Fees To Treasury";
const BUILDER_TO_TREASURY = "Builder Code Fees To Treasury";
const CREATOR_TO_TREASURY = "SPIN Creator Fees To Treasury";

const pad = (address: string) => "0x" + address.toLowerCase().slice(2).padStart(64, "0");

const addToken = (balances: ReturnType<FetchOptions["createBalances"]>, token: string, amount: bigint, label: string) => {
  if (token.toLowerCase() === SPIN) balances.addCGToken(SPIN_COINGECKO_ID, Number(amount) / 1e18, label);
  else balances.add(token, amount, label);
};

const fetchRobinhood = async (options: FetchOptions) => {
  const { createBalances, getLogs } = options;
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();

  // The guard's 0.5% fee on each trade, in ETH, sent to the FeeSplitter.
  const traded = await getLogs({ targets: GUARDS, eventAbi: TRADED });
  for (const log of traded) {
    const fee = BigInt(log.fee);
    const toBurn = (fee * BURN_BPS) / 10_000n;
    dailyFees.addGasToken(fee, TRADING_FEES);
    dailyRevenue.addGasToken(fee, TRADING_FEES);
    dailyHoldersRevenue.addGasToken(toBurn, TRADING_TO_BURN);
    dailyProtocolRevenue.addGasToken(fee - toBurn, TRADING_TO_TREASURY);
  }

  // The activation fee of a Spinner's agent, in $SPIN: `burned` goes to the dead address, the rest to the treasury.
  const activated = await getLogs({ target: SPINNERS, eventAbi: ACTIVATED });
  for (const log of activated) {
    const fee = BigInt(log.fee);
    const burned = BigInt(log.burned);
    if (fee === 0n) continue;
    addToken(dailyFees, SPIN, fee, ACTIVATION_FEES);
    addToken(dailyRevenue, SPIN, fee, ACTIVATION_FEES);
    addToken(dailyHoldersRevenue, SPIN, burned, ACTIVATION_BURNED);
    addToken(dailyProtocolRevenue, SPIN, fee - burned, ACTIVATION_TO_TREASURY);
  }

  // A mint's price goes from the minter to the treasury in the mint's own transaction.
  const minted = await getLogs({ target: SPINNERS, eventAbi: NFT_TRANSFER, topics: [TRANSFER_TOPIC, pad(ZERO)], entireLog: true });
  const mintTxs = new Set(minted.map((log: any) => log.transactionHash.toLowerCase()));
  if (mintTxs.size) {
    const paid = await getLogs({
      target: SPIN,
      eventAbi: TOKEN_TRANSFER,
      topics: [TRANSFER_TOPIC, null as any, pad(TREASURY)],
      entireLog: true,
    });
    for (const log of paid) {
      if (!mintTxs.has(log.transactionHash.toLowerCase())) continue;
      const value = BigInt(log.args.value);
      addToken(dailyFees, SPIN, value, MINT_FEES);
      addToken(dailyRevenue, SPIN, value, MINT_FEES);
      addToken(dailyProtocolRevenue, SPIN, value, MINT_TO_TREASURY);
    }
  }

  // $SPIN's buy tax on Torch, once the fee router has turned it into ETH: the creator's share is Spin's.
  const settled = await getLogs({ target: TORCH_FEE_ROUTER, eventAbi: SETTLED, topics: [SETTLED_TOPIC, pad(SPIN)] });
  for (const log of settled) {
    if (log.token.toLowerCase() !== SPIN) continue;
    const creatorEth = BigInt(log.creatorEth);
    dailyFees.addGasToken(creatorEth, CREATOR_FEES);
    dailyRevenue.addGasToken(creatorEth, CREATOR_FEES);
    dailyProtocolRevenue.addGasToken(creatorEth, CREATOR_TO_TREASURY);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const fetchHyperliquid = async (options: FetchOptions) => {
  const { dailyFees: builderFees } = await fetchBuilderCodeRevenue({ options, builder_address: HYPERLIQUID_BUILDER });
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  dailyFees.addBalances(builderFees, BUILDER_FEES);
  dailyProtocolRevenue.addBalances(builderFees, BUILDER_TO_TREASURY);
  const dailyHoldersRevenue = options.createBalances();
  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
  };
};

const methodology = {
  Fees: "The 0.5% fee the Spin guard takes on each trade of an agent, the $SPIN activation fee of a Spinner's agent, the $SPIN price of a Spinner mint, Spin's builder code fee on agents' Hyperliquid perps trades, and Spin's creator share of the $SPIN buy tax on Torch.",
  UserFees: "Every fee is paid by a Spinner's holder, from a Spinner's agent wallet, or by a buyer of $SPIN.",
  Revenue: "All fees go to Spin: none is paid out to liquidity providers or other suppliers.",
  ProtocolRevenue: "The treasury's share: 30% of trading fees and of activation fees, and all mint fees, builder code fees and $SPIN creator fees.",
  HoldersRevenue: "$SPIN burned: 70% of trading fees go to a wallet that buys $SPIN and burns it, and 70% of each activation fee is burned.",
};

const breakdownMethodology = {
  Fees: {
    [TRADING_FEES]: "The 0.5% fee the Spin guard takes on the ETH of each trade of an agent.",
    [ACTIVATION_FEES]: "The $SPIN fee a holder pays to activate a Spinner's agent.",
    [MINT_FEES]: "The $SPIN price of a Spinner mint, paid to the treasury.",
    [BUILDER_FEES]: "Spin's builder code fee on agents' perps trades on Hyperliquid.",
    [CREATOR_FEES]: "Spin's creator share of the $SPIN buy tax on Torch (the token creator's share after Torch's own cut), in ETH.",
  },
  UserFees: {
    [TRADING_FEES]: "The 0.5% fee the Spin guard takes on the ETH of each trade of an agent.",
    [ACTIVATION_FEES]: "The $SPIN fee a holder pays to activate a Spinner's agent.",
    [MINT_FEES]: "The $SPIN price of a Spinner mint, paid to the treasury.",
    [BUILDER_FEES]: "Spin's builder code fee on agents' perps trades on Hyperliquid.",
    [CREATOR_FEES]: "Paid by buyers of $SPIN on Torch.",
  },
  Revenue: {
    [TRADING_FEES]: "All trading fees go to the FeeSplitter.",
    [ACTIVATION_FEES]: "All activation fees go to the burn and the treasury.",
    [MINT_FEES]: "All mint fees go to the treasury.",
    [BUILDER_FEES]: "All builder code fees go to the treasury.",
    [CREATOR_FEES]: "All of Spin's creator fees go to the treasury.",
  },
  ProtocolRevenue: {
    [TRADING_TO_TREASURY]: "The FeeSplitter's treasury share of trading fees (30%).",
    [ACTIVATION_TO_TREASURY]: "The part of each activation fee that is not burned (30%).",
    [MINT_TO_TREASURY]: "All mint fees.",
    [BUILDER_TO_TREASURY]: "All builder code fees.",
    [CREATOR_TO_TREASURY]: "All of Spin's $SPIN creator fees.",
  },
  HoldersRevenue: {
    [TRADING_TO_BURN]: "The FeeSplitter's burn share of trading fees (70%), which buys $SPIN and burns it.",
    [ACTIVATION_BURNED]: "The part of each activation fee sent to the dead address (70%).",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  adapter: {
    [CHAIN.ROBINHOOD]: { fetch: fetchRobinhood, start: "2026-10-31" },
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-11-20" },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
