import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { fetchBuilderCodeRevenue } from "../../helpers/hyperliquid";

const SPINNERS = "0xcdbCe79E9a7C6815E7E2926F410A92ab666FDFB5";
const GUARDS = [
  "0xC82694a63cCf7b65d911d2Ad132159f8506d439b", // SpinBotGuard
  "0x70c16Ad7CEB4c16826e6679793Dec747100ae5f8", // SpinBotGuardV2
];
// Guards' fee recipient: sends burnBps (7000 since deploy) to a SPIN buy-and-burn wallet, the rest to the treasury
const FEE_SPLITTER = "0xFbaE53BC7969b229F0aA46AD144dd2Eb5A23C9a0";
// Spinners collection treasury, receives mint payments
const TREASURY = "0x6d5dc628dAf2C6608D9DE1C9Af19564D36f46Fbf";
const HYPERLIQUID_BUILDER = "0x01cdf3f5e76e72eac2b634535c281ae680696b26";
// $SPIN is priced by its CoinGecko id only, not by its Robinhood address
const SPIN = "0x4497957bacc03d67012dec81b27faece952b1111";

const TRADED = "event Traded(address indexed account, address indexed venue, int256 ethDelta, uint256 fee, uint256 gasRefund)";
const ACTIVATED = "event Activated(uint256 indexed tokenId, address indexed holder, uint256 fee, uint256 burned)";
const NFT_TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)";
const TOKEN_TRANSFER = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const TRADING_FEES = METRIC.TRADING_FEES;
const ACTIVATION_FEES = "Agent Activation Fees";
const MINT_FEES = "Spinner Mint Fees";
const BUILDER_FEES = "Hyperliquid Builder Code Fees";
const TRADING_TO_BURN = "Trading Fees To SPIN Buy Back And Burn";
const TRADING_TO_TREASURY = "Trading Fees To Treasury";
const ACTIVATION_BURNED = "Activation Fees Burned";
const ACTIVATION_TO_TREASURY = "Activation Fees To Treasury";
const MINT_TO_TREASURY = "Mint Fees To Treasury";
const BUILDER_TO_TREASURY = "Builder Code Fees To Treasury";

const pad = (address: string) => "0x" + address.toLowerCase().slice(2).padStart(64, "0");

const addSpin = (balances: ReturnType<FetchOptions["createBalances"]>, amount: bigint, label: string) =>
  balances.addCGToken("spin-2", Number(amount) / 1e18, label);

const fetchRobinhood = async (options: FetchOptions) => {
  const { createBalances, getLogs, api } = options;
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();

  const burnBps = BigInt(await api.call({ target: FEE_SPLITTER, abi: "uint16:burnBps" }));
  const traded = await getLogs({ targets: GUARDS, eventAbi: TRADED });
  for (const log of traded) {
    const fee = BigInt(log.fee);
    const toBurn = (fee * burnBps) / 10_000n;
    dailyFees.addGasToken(fee, TRADING_FEES);
    dailyRevenue.addGasToken(fee, TRADING_FEES);
    dailyHoldersRevenue.addGasToken(toBurn, TRADING_TO_BURN);
    dailyProtocolRevenue.addGasToken(fee - toBurn, TRADING_TO_TREASURY);
  }

  const activated = await getLogs({ target: SPINNERS, eventAbi: ACTIVATED });
  for (const log of activated) {
    const fee = BigInt(log.fee);
    const burned = BigInt(log.burned);
    addSpin(dailyFees, fee, ACTIVATION_FEES);
    addSpin(dailyRevenue, fee, ACTIVATION_FEES);
    addSpin(dailyHoldersRevenue, burned, ACTIVATION_BURNED);
    addSpin(dailyProtocolRevenue, fee - burned, ACTIVATION_TO_TREASURY);
  }

  const minted = await getLogs({ target: SPINNERS, eventAbi: NFT_TRANSFER, topics: [TRANSFER_TOPIC, pad(ADDRESSES.null)], entireLog: true });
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
      addSpin(dailyFees, value, MINT_FEES);
      addSpin(dailyRevenue, value, MINT_FEES);
      addSpin(dailyProtocolRevenue, value, MINT_TO_TREASURY);
    }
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
  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue,
    dailyHoldersRevenue: options.createBalances(),
  };
};

const methodology = {
  Fees: "The 0.5% fee the Spin guard takes on each trade of an agent, the $SPIN activation fee of a Spinner's agent, the $SPIN price of a Spinner mint, and Spin's builder code fee on agents' Hyperliquid perps trades.",
  UserFees: "Every fee is paid by a Spinner's holder or from a Spinner's agent wallet.",
  Revenue: "All fees go to Spin: none is paid out to liquidity providers or other suppliers.",
  ProtocolRevenue: "The treasury's share: 30% of trading fees and of activation fees, and all mint fees and builder code fees.",
  HoldersRevenue: "$SPIN burned: 70% of trading fees go to a wallet that buys $SPIN and burns it, and 70% of each activation fee is burned.",
};

const breakdownMethodology = {
  Fees: {
    [TRADING_FEES]: "The 0.5% fee the Spin guard takes on the ETH of each trade of an agent.",
    [ACTIVATION_FEES]: "The $SPIN fee a holder pays to activate a Spinner's agent.",
    [MINT_FEES]: "The $SPIN price of a Spinner mint, paid to the treasury.",
    [BUILDER_FEES]: "Spin's builder code fee on agents' perps trades on Hyperliquid.",
  },
  UserFees: {
    [TRADING_FEES]: "The 0.5% fee the Spin guard takes on the ETH of each trade of an agent.",
    [ACTIVATION_FEES]: "The $SPIN fee a holder pays to activate a Spinner's agent.",
    [MINT_FEES]: "The $SPIN price of a Spinner mint, paid to the treasury.",
    [BUILDER_FEES]: "Spin's builder code fee on agents' perps trades on Hyperliquid.",
  },
  Revenue: {
    [TRADING_FEES]: "All trading fees go to the FeeSplitter.",
    [ACTIVATION_FEES]: "All activation fees go to the burn and the treasury.",
    [MINT_FEES]: "All mint fees go to the treasury.",
    [BUILDER_FEES]: "All builder code fees go to the treasury.",
  },
  ProtocolRevenue: {
    [TRADING_TO_TREASURY]: "The FeeSplitter's treasury share of trading fees (30%).",
    [ACTIVATION_TO_TREASURY]: "The part of each activation fee that is not burned (30%).",
    [MINT_TO_TREASURY]: "All mint fees.",
    [BUILDER_TO_TREASURY]: "All builder code fees.",
  },
  HoldersRevenue: {
    [TRADING_TO_BURN]: "The FeeSplitter's burn share of trading fees (70%), which buys $SPIN and burns it.",
    [ACTIVATION_BURNED]: "The part of each activation fee sent to the dead address (70%).",
  },
};

const adapter: SimpleAdapter = {
  // Hyperliquid builder fees come from daily builder-fill files only
  version: 1,
  adapter: {
    [CHAIN.ROBINHOOD]: { fetch: fetchRobinhood, start: "2026-10-31" },
    [CHAIN.HYPERLIQUID]: { fetch: fetchHyperliquid, start: "2026-11-20" },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
