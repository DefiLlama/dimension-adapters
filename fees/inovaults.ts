import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const VAULT_GAME = "0x750dfb2ee21e9ceb361fdb7bae2c74ad8d427a51";
// the USDC VaultGame collects, not the Cronos USDC in coreAssets
const USDC = "0x3D7F2C478aAfdB65542BCB44bCeeC05849999d2D";

const TRY_PLAYED =
  "event TryPlayed(uint64 indexed vaultId, uint64 indexed seq, address indexed player, uint32 code, uint256 priceUsdc, uint256 feeUsdc, uint256 vaultBeforeUsdc, uint32 codesLeftAfter, bytes32 chain, uint8 payKind)";

// VaultGame.processValidated sends 10% of each try price (plus the try fee) to NftTicketRevenue
// 0x26b61f5395cd6e138c47c494829aa95d7d45c68c, whose distributeEcosystem splits it as below; the other 90% funds prizes
const TICKET_REVENUE_SHARE = 0.1;
const LIQUIDITY_SHARE = 0.04; // INO/WCRO and XTC/WBTC liquidity, LP tokens to the protocol
const OPERATIONS_SHARE = 0.05; // CRO to the two operating wallets
const XTC_STAKING_SHARE = 0.01; // XTC to the XitcoinVault staking contract

const METRIC = {
  TRY_FEES: "Try Fees",
  TICKET_SHARE: "Ticket Revenue Share",
  TO_LIQUIDITY: "Ticket Revenue Share To Protocol Liquidity",
  TO_OPERATIONS: "Ticket Revenue Share To Operations",
  TO_XTC_STAKERS: "Ticket Revenue Share To XTC Stakers",
} as const;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const tries = await options.getLogs({ target: VAULT_GAME, eventAbi: TRY_PLAYED });

  for (const { priceUsdc, feeUsdc } of tries) {
    const price = Number(priceUsdc);
    dailyFees.add(USDC, feeUsdc, METRIC.TRY_FEES);
    dailyFees.add(USDC, price * TICKET_REVENUE_SHARE, METRIC.TICKET_SHARE);
    dailyRevenue.add(USDC, feeUsdc, METRIC.TRY_FEES);
    dailyRevenue.add(USDC, price * LIQUIDITY_SHARE, METRIC.TO_LIQUIDITY);
    dailyRevenue.add(USDC, price * OPERATIONS_SHARE, METRIC.TO_OPERATIONS);
    dailySupplySideRevenue.add(USDC, price * XTC_STAKING_SHARE, METRIC.TO_XTC_STAKERS);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "The fee charged on each code tried, plus the 10% of each try price that leaves the prize vault. The 90% that funds the prizes goes back to players and is not counted.",
  UserFees: "The try fee and the 10% share of the try price, both paid by players on every code they try.",
  Revenue: "The try fee, which funds the gas tank that relays tries, plus 9% of each try price: 4% added as protocol-owned INO and XTC liquidity and 5% paid to the operating wallets.",
  ProtocolRevenue: "The try fee, sent to the protocol's gas tank, plus 9% of each try price kept by the protocol as INO and XTC liquidity (4%) and operating income (5%).",
  SupplySideRevenue: "1% of each try price, swapped to XTC and paid to the Xitcoin staking vault.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRY_FEES]: "Flat fee per code tried, charged on top of the try price.",
    [METRIC.TICKET_SHARE]: "10% of each try price, sent to the ticket revenue contract instead of the prize vault.",
  },
  UserFees: {
    [METRIC.TRY_FEES]: "Paid by players on each code tried.",
    [METRIC.TICKET_SHARE]: "Paid by players inside the try price.",
  },
  Revenue: {
    [METRIC.TRY_FEES]: "Try fee, sent to the protocol's gas tank that relays tries.",
    [METRIC.TO_LIQUIDITY]: "4% of each try price, added to INO/WCRO and XTC/WBTC liquidity whose LP tokens go to the protocol.",
    [METRIC.TO_OPERATIONS]: "5% of each try price, paid in CRO to the protocol's two operating wallets.",
  },
  ProtocolRevenue: {
    [METRIC.TRY_FEES]: "Try fee, sent to the protocol's gas tank that relays tries.",
    [METRIC.TO_LIQUIDITY]: "4% of each try price, added to INO/WCRO and XTC/WBTC liquidity whose LP tokens go to the protocol.",
    [METRIC.TO_OPERATIONS]: "5% of each try price, paid in CRO to the protocol's two operating wallets.",
  },
  SupplySideRevenue: {
    [METRIC.TO_XTC_STAKERS]: "1% of each try price, swapped to XTC and sent to the XitcoinVault staking contract.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.CRONOS],
  start: "2026-11-02",
  methodology,
  breakdownMethodology,
};

export default adapter;
