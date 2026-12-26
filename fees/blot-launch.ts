import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Blot Launch (https://blot.wtf/launch, https://blot.wtf/docs/launch): Blot's launchpad on Ink. Every coin opens in its own 1%
// Uniswap V3 or BlotSwap V3 pool with the whole supply locked in the Locker. There is no bonding curve, so fees only: the
// volume belongs to the exchange that holds the pool.
// Contracts: https://blot.wtf/docs/integrations#contracts (live from Ink block 64679000, 2026-12-25)
const LAUNCHPAD = "0x951e1e67bd02ea59a75146A5B35Dca3dfA8dC197";
const LOCKER = "0x4c3C7aA0a14Cd0a4A12e628Ac4C11c09DbF105C2"; // holds every coin's positions and pays out what they earned
const BLOT_SAFE = "0x1c4c243e15F712219c60E529b613eFfe5305d18F"; // house().team on the launchpad, receives the launch fee, e.g. https://explorer.inkonchain.com/tx/0xcca025b7105900d181c4d7d62bb022ab73d16d0687833fee153101987f56b2be

// One per payout of a coin's pool fees, amounts in the token the coin trades against. `burned` is the coin side (the 1% of
// sales): it is destroyed and not counted.
const CLAIMED = "event Claimed(address indexed coin, address indexed maker, uint256 toMaker, uint256 toHolders, uint256 toStakers, uint256 toTeam, uint256 toVault, uint256 burned)";
// the Safe's own log of ETH paid in; the launchpad pays it nothing but the launch fee
const SAFE_RECEIVED = "event SafeReceived(address indexed sender, uint256 value)";

const LABELS = {
  POOL: "Coin Pool Fees",
  LAUNCH: "Launch Fees",
  POOL_TO_BLOT: "Coin Pool Fees To Blot",
  LAUNCH_TO_BLOT: "Launch Fees To Blot",
  TO_STAKERS: "Coin Pool Fees To BLOT Stakers",
  TO_CREATORS: "Coin Pool Fees To Creators",
  TO_HOLDERS: "Coin Pool Fees To Coin Holders",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const claims = await options.getLogs({ target: LOCKER, eventAbi: CLAIMED });
  const coins = [...new Set<string>(claims.map((log: any) => log.coin.toLowerCase()))];
  const pairs = await options.api.multiCall({ abi: "address:pair", calls: coins });
  const pairOf = Object.fromEntries(coins.map((coin, i) => [coin, pairs[i]]));

  for (const log of claims) {
    const pair = pairOf[log.coin.toLowerCase()];
    const toBlot = log.toTeam + log.toVault;
    dailyFees.add(pair, log.toMaker + log.toHolders + log.toStakers + toBlot, LABELS.POOL);
    dailyRevenue.add(pair, toBlot, LABELS.POOL_TO_BLOT);
    dailyProtocolRevenue.add(pair, toBlot, LABELS.POOL_TO_BLOT);
    dailyRevenue.add(pair, log.toStakers, LABELS.TO_STAKERS);
    dailyHoldersRevenue.add(pair, log.toStakers, LABELS.TO_STAKERS);
    dailySupplySideRevenue.add(pair, log.toMaker, LABELS.TO_CREATORS);
    dailySupplySideRevenue.add(pair, log.toHolders, LABELS.TO_HOLDERS);
  }

  const received = await options.getLogs({ target: BLOT_SAFE, eventAbi: SAFE_RECEIVED });
  for (const log of received) {
    if (log.sender.toLowerCase() !== LAUNCHPAD.toLowerCase()) continue;
    dailyFees.addGasToken(log.value, LABELS.LAUNCH);
    dailyRevenue.addGasToken(log.value, LABELS.LAUNCH_TO_BLOT);
    dailyProtocolRevenue.addGasToken(log.value, LABELS.LAUNCH_TO_BLOT);
  }

  return { dailyFees, dailyUserFees: dailyFees.clone(), dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const poolFees = "The 1% paid on every buy in the pools of coins launched on Blot, counted when the Locker pays it out. The 1% of sales is burned and not counted.";
const launchFees = "The ETH fee paid to launch a coin (0.0015 ETH).";
const toBlot = "Blot's part of the coin pool fees (10%).";
const toStakers = "The part of the coin pool fees paid to people staking BLOT (20%).";

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-25",
  doublecounted: true, // the pools sit on Uniswap V3 and BlotSwap V3, which count the same swap fees
  methodology: {
    Fees: "The 1% paid on every buy of a coin launched on Blot, counted when it is paid out, plus the ETH fee for launching a coin.",
    UserFees: "The 1% paid on every buy of a coin launched on Blot, counted when it is paid out, plus the ETH fee for launching a coin.",
    Revenue: "Blot's part (10%) and the BLOT stakers' part (20%) of the coin pool fees, plus all launch fees.",
    ProtocolRevenue: "Blot's part (10%) of the coin pool fees, plus all launch fees.",
    HoldersRevenue: "The part of the coin pool fees paid to people staking BLOT (20%).",
    SupplySideRevenue: "The rest of the coin pool fees (70%), paid to each coin's creator and to the holders of that coin, as the creator chose.",
  },
  breakdownMethodology: {
    Fees: { [LABELS.POOL]: poolFees, [LABELS.LAUNCH]: launchFees },
    UserFees: { [LABELS.POOL]: poolFees, [LABELS.LAUNCH]: launchFees },
    Revenue: { [LABELS.POOL_TO_BLOT]: toBlot, [LABELS.TO_STAKERS]: toStakers, [LABELS.LAUNCH_TO_BLOT]: launchFees },
    ProtocolRevenue: { [LABELS.POOL_TO_BLOT]: toBlot, [LABELS.LAUNCH_TO_BLOT]: launchFees },
    HoldersRevenue: { [LABELS.TO_STAKERS]: toStakers },
    SupplySideRevenue: {
      [LABELS.TO_CREATORS]: "What a coin's creator keeps of the pool fees.",
      [LABELS.TO_HOLDERS]: "What a coin's creator passes on to the holders of that coin.",
    },
  },
};

export default adapter;
