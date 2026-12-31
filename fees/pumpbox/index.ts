import type { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from '../../helpers/coreAssets.json';
import { PHYSICAL_CARD_COSTS } from "../../helpers/physicalCards";
import { SCRIPTED_WALLETS } from "./scriptedWallets";

type PumpBoxChainConfig = {
  checkout: string;
  paymentToken: string;
  start: string;
};

const CONFIG: Record<string, PumpBoxChainConfig> = {
  [CHAIN.BASE]: {
    // PumpBox checkout contract on Base:
    // https://basescan.org/address/0x64FEeB41A17Dd29b9BAF6d45Ca2d359aE55d8C68
    checkout: "0x64FEeB41A17Dd29b9BAF6d45Ca2d359aE55d8C68",
    paymentToken: ADDRESSES.base.USDC,
    start: "2026-06-01",
  },
  [CHAIN.ROBINHOOD]: {
    // PumpBox checkout contract on Robinhood Chain:
    // https://robinhoodchain.blockscout.com/address/0x641c14BB5DeBE0a5e22546f48292c388e42459db
    checkout: "0x641c14BB5DeBE0a5e22546f48292c388e42459db",
    paymentToken: ADDRESSES.robinhood.USDG,
    start: "2026-08-13",
  },
};

const OPEN_BOX_REQUESTED =
  "event OpenBoxRequested(address indexed user, bytes32 indexed boxId, uint256 indexed requestId, uint32 quantity, uint256 paidAmount, uint256 clientEntropy)";

const BUYBACK_EXECUTED = "event BuybackExecuted(address indexed seller, uint256 indexed tokenId, uint256 buybackPrice)";

const isRealUser = (wallet: string) => !SCRIPTED_WALLETS.has(wallet.toLowerCase());

const fetch = async (options: FetchOptions) => {
  const { getLogs, createBalances } = options;
  const config = CONFIG[options.chain];
  if (!config) throw new Error(`Unsupported chain: ${options.chain}`);

  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyVolume = createBalances();

  const boxOpenedLogs = await getLogs({
    target: config.checkout,
    eventAbi: OPEN_BOX_REQUESTED,
  });

  const buybackLogs = await getLogs({
    target: config.checkout,
    eventAbi: BUYBACK_EXECUTED,
  });

  for (const log of boxOpenedLogs.filter((log) => isRealUser(log.user))) {
    dailyVolume.add(config.paymentToken, log.paidAmount);
    dailyFees.add(config.paymentToken, log.paidAmount, "Box Opening Fees");
    dailyRevenue.add(config.paymentToken, log.paidAmount, "Box Opening Fees");
  }

  for (const log of buybackLogs.filter((log) => isRealUser(log.seller))) {
    dailyFees.add(config.paymentToken, -1 * Number(log.buybackPrice), "Buyback Spends");
    dailyRevenue.add(config.paymentToken, -1 * Number(log.buybackPrice), "Buyback Spends");
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  };
};

const methodology = {
  Volume: "What users pay to open mystery boxes. Excludes boxes opened by automated wallets, most of them funded from PumpBox's own treasury.",
  Fees: "What users pay to open mystery boxes, minus what PumpBox pays to buy prizes back. Excludes automated wallets, most of them funded from PumpBox's own treasury, and PumpDaily subscriptions, which were almost entirely paid by those wallets.",
  Revenue: "What users pay to open mystery boxes, minus what PumpBox pays to buy prizes back, all kept by PumpBox. Excludes automated wallets, most of them funded from PumpBox's own treasury, and PumpDaily subscriptions, which were almost entirely paid by those wallets.",
  ProtocolRevenue: "What users pay to open mystery boxes, minus what PumpBox pays to buy prizes back, all sent to PumpBox's treasury. Excludes automated wallets, most of them funded from PumpBox's own treasury, and PumpDaily subscriptions, which were almost entirely paid by those wallets.",
};

const breakdownMethodology = {
  Fees: {
    "Box Opening Fees": "What users pay to open mystery boxes, excluding automated wallets.",
    "Buyback Spends": "What PumpBox pays users to buy prizes back, excluding automated wallets.",
  },
  Revenue: {
    "Box Opening Fees": "What users pay to open mystery boxes, excluding automated wallets.",
    "Buyback Spends": "What PumpBox pays users to buy prizes back, excluding automated wallets.",
  },
  ProtocolRevenue: {
    "Box Opening Fees": "What users pay to open mystery boxes, excluding automated wallets.",
    "Buyback Spends": "What PumpBox pays users to buy prizes back, excluding automated wallets.",
  },
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: CONFIG,
  methodology,
  breakdownMethodology,
  unknownBreakdownMethodology: PHYSICAL_CARD_COSTS,
  allowNegativeValue: true, // Buyback spends can exceed box opening fees in a window
};

export default adapter;
