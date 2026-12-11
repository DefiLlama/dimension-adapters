import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import PromisePool from "@supercharge/promise-pool";
import { blockAtOrAfter, getStarknetEvents, starknetCall, STARKNET_TRANSFER_SELECTOR } from "../helpers/starknet";

// QPad launches every token straight into an Ekubo pool and locks the whole supply there as
// liquidity owned by the launchpad contract. Public mainnet deployments; the contracts and the
// events they emit can be checked on Voyager or Starkscan.
const CORE = "0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b"; // Ekubo Core
const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const QPAD = "0x78e5bcd922780a7b44cf6a607c7711ca2f62528d39cbc77f0a84e9cb055ee71";
// Earlier treasury wallet, and the buyback vault that replaced it. Once a day the vault spends half
// of the STRK it received on QPAD, which then stays in the vault for good (it has no function that
// moves a token out), and forwards the other half to the team.
const TREASURY = "0x7b30ba577ef594439ef8c2ba2a6279a02a5aa68f779345122a72fcd309c8376";
const VAULT = "0x84055da301d180dbc7d13b4def06efee3663f1c89f19f9c796d14dd1200e1";
const VAULT_PAD = "0x4df86e62ecfafa60be9bb57411b67f0d29aa1b1077e6dbb73bc77f483149c35";
const VAULT_FROM_BLOCK = 19153243; // the block that made the vault this launchpad's treasury

// Launchpads that hold tokens. On the newer ones the creator picks the pool fee (1, 2, 3, 5 or 10%)
// and the protocol takes 0.3% of the trade, which is 3 / (8 * fee percent) of what the position
// collects. The first one had a fixed 1% fee and kept 70% of what the position collected.
const LAUNCHPADS = [
  { address: VAULT_PAD, pickedFee: true },
  { address: "0x303260f2624cb8b2d6bde321a06832cc069a26f5f34d469d0b173cab5e17104", pickedFee: true },
  { address: "0x48ad8539d0560d6955cd849c7ac4049e6b24e9a2b8f18790ab4557450182c7b", pickedFee: true },
  { address: "0x6a9c8a3d94dfdd39b2960a6d2f8cc4a3a651257e151ef80f26f7d7c98a126d6", pickedFee: false },
];

// Starknet selectors: the Swapped (Ekubo Core) and Launched (launchpad) events, and the
// token_count, token_at and fee_percent views of the launchpad.
const SELECTORS = {
  swapped: "0x157717768aca88da4ac4279765f09f4d0151823d573537fbbeb950cdbd9a870",
  launched: "0x17b82d412a5152195545bf11821b5e90723e2341eb3c7af3d98c34dbb171cc5",
  tokenCount: "0x391a3b125df72f01b84bdf1599d98c56501132f1132e0d4e2662d67322255df",
  tokenAt: "0x1da572021700c75e5899086e943119ed9dbaa7a16118ae369f9d9ab3cbd9fbc",
  feePercent: "0x1e4a854330241c0b215d0bbd9eb12e5d1060f46f2a506bb30c57e730109b770",
};

const LABELS = {
  creation: "Token Creation Fees",
  protocolShare: "Swap Fees To Protocol",
  buyback: "Swap Fees To QPAD Buyback",
  creationBuyback: "Token Creation Fees To QPAD Buyback",
  creationProtocol: "Token Creation Fees To Protocol",
  creators: "Swap Fees To Creators And Token Holders",
  ekubo: "Swap Fees To Ekubo",
  locked: "Swap Fees To Protocol Locked In Vault",
};

const Q128 = 1n << 128n;
// Every launch pool uses this tick spacing, set in the launchpad contract.
const TICK_SPACING = 19802n;
const same = (a: string, b: string) => BigInt(a) === BigInt(b);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const view = (address: string, selector: string, calldata: string[] = []) =>
  starknetCall("starknet_call", [{ contract_address: address, entry_point_selector: selector, calldata }, "latest"]);

type Launch = { launchpad: string; feePercent: bigint; pickedFee: boolean };

/** The blocks of the fetch window. `toTimestamp` is the last second of the window and is included. */
async function blockRange(options: FetchOptions) {
  const fromBlock = await blockAtOrAfter(options.fromTimestamp);
  const toBlock = await blockAtOrAfter(options.toTimestamp + 1, fromBlock) - 1;
  return { fromBlock, toBlock };
}

/** Every token the launchpads created, with its pool fee, read from the launchpads' own views. */
async function launchedTokens() {
  const tokens = new Map<bigint, Launch>();
  const slots: { pad: (typeof LAUNCHPADS)[number]; index: number }[] = [];
  for (const pad of LAUNCHPADS) {
    const count = Number(BigInt((await view(pad.address, SELECTORS.tokenCount))[0]));
    for (let index = 0; index < count; index++) slots.push({ pad, index });
  }
  const { errors } = await PromisePool.withConcurrency(5).for(slots).process(async ({ pad, index }) => {
    const token = (await view(pad.address, SELECTORS.tokenAt, [`0x${index.toString(16)}`]))[0];
    const feePercent = pad.pickedFee ? BigInt((await view(pad.address, SELECTORS.feePercent, [token]))[0]) : 1n;
    tokens.set(BigInt(token), { launchpad: pad.address, feePercent, pickedFee: pad.pickedFee });
  });
  if (errors.length) throw errors[0];
  return tokens;
}

/** Swap fees of the Ekubo pools QPad opened. Reported apart because Ekubo already counts these swaps. */
export const fetchPoolFees = async (options: FetchOptions) => {
  const { fromBlock, toBlock } = await blockRange(options);
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const tokens = await launchedTokens();
  const swaps = await getStarknetEvents({ fromBlock, toBlock, keys: [[SELECTORS.swapped]], address: CORE });

  for (const event of swaps) {
    const d = event.data;
    if (d.length < 16) continue;
    // Swapped: locker, pool key (token0, token1, fee, tick spacing, extension), params, delta (amount0, amount1 as magnitude + sign).
    const token0 = d[1], token1 = d[2];
    const tokenIs0 = same(token1, STRK);
    if (!tokenIs0 && !same(token0, STRK)) continue;
    const token = tokenIs0 ? token0 : token1;
    const launch = tokens.get(BigInt(token));
    // The launch pool: the fee chosen at launch, the launchpad's tick spacing and no extension.
    // Any other pool of the same pair is not QPad's and is left out.
    if (!launch || BigInt(d[5]) !== 0n || BigInt(d[4]) !== TICK_SPACING || BigInt(d[3]) !== Q128 * launch.feePercent / 100n) continue;

    const amount0 = BigInt(d[12]), amount1 = BigInt(d[14]);
    const sign0 = BigInt(d[13]), sign1 = BigInt(d[15]);
    if (!amount0 || !amount1 || sign0 === sign1) continue;
    // A positive delta is what the trader pays in.
    const in0 = sign0 === 0n;
    const amountIn = in0 ? amount0 : amount1, amountOut = in0 ? amount1 : amount0;
    const buy = in0 !== tokenIs0; // STRK goes in
    // Ekubo takes the fee from the input and does not emit it, so it is recomputed from the input
    // and the pool's fee with Ekubo's rounding; a swap that crosses ticks can differ by a few units.
    const feeIn = ceilDiv(amountIn * BigInt(d[3]), Q128);
    if (!buy && amountIn <= feeIn) continue;
    // A sell pays its fee in the launched token, which has no price feed: it is valued in STRK at the rate of that swap.
    const fee = buy ? feeIn : feeIn * amountOut / (amountIn - feeIn);

    // Ekubo keeps a fifth of the pool fee; the launchpad's position collects the rest.
    const ekubo = fee * 20n / 100n;
    const collected = fee - ekubo;
    const protocol = launch.pickedFee ? collected * 3n / (8n * launch.feePercent) : collected * 70n / 100n;
    const creators = collected - protocol;

    dailyFees.add(STRK, fee.toString(), METRIC.SWAP_FEES);
    dailyUserFees.add(STRK, fee.toString(), METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(STRK, ekubo.toString(), LABELS.ekubo);
    dailySupplySideRevenue.add(STRK, creators.toString(), LABELS.creators);

    const toVault = same(launch.launchpad, VAULT_PAD) && event.block_number >= VAULT_FROM_BLOCK;
    if (!toVault) {
      dailyRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
      dailyProtocolRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
    } else if (buy) {
      // STRK in the vault: half buys QPAD, half goes to the team.
      const buyback = protocol / 2n;
      dailyRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
      dailyHoldersRevenue.add(STRK, buyback.toString(), LABELS.buyback);
      dailyProtocolRevenue.add(STRK, (protocol - buyback).toString(), LABELS.protocolShare);
    } else if (same(token, QPAD)) {
      // QPAD paid as the fee on its own sells stays in the vault for good, like the QPAD it buys.
      dailyRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
      dailyHoldersRevenue.add(STRK, protocol.toString(), LABELS.buyback);
    } else {
      // Any other token paid as a fee is QPad's share as well, but it stays in the vault for good:
      // it is reported under its own label so it can be told apart from what the team receives.
      dailyRevenue.add(STRK, protocol.toString(), LABELS.locked);
      dailyProtocolRevenue.add(STRK, protocol.toString(), LABELS.locked);
    }
  }

  return { dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

/** The launch fee: STRK paid to the treasury in the transaction that creates a token. */
const fetch = async (options: FetchOptions) => {
  const { fromBlock, toBlock } = await blockRange(options);
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const launches = (await Promise.all(LAUNCHPADS.map((pad) =>
    getStarknetEvents({ fromBlock, toBlock, keys: [[SELECTORS.launched]], address: pad.address })))).flat();

  if (launches.length) {
    const launchTransactions = new Set(launches.map((event) => event.transaction_hash));
    const transfers = await getStarknetEvents({ fromBlock, toBlock,
      keys: [[STARKNET_TRANSFER_SELECTOR], [], [TREASURY, VAULT]], address: STRK });
    for (const event of transfers) {
      if (!launchTransactions.has(event.transaction_hash) || event.keys.length < 3) continue;
      const amount = BigInt(event.data[0]) + (BigInt(event.data[1]) << 128n);
      dailyFees.add(STRK, amount.toString(), LABELS.creation);
      dailyUserFees.add(STRK, amount.toString(), LABELS.creation);
      dailyRevenue.add(STRK, amount.toString(), LABELS.creation);
      // Paid to the vault: half buys QPAD, half goes to the team.
      const buyback = same(event.keys[2], VAULT) ? amount / 2n : 0n;
      if (buyback) dailyHoldersRevenue.add(STRK, buyback.toString(), LABELS.creationBuyback);
      dailyProtocolRevenue.add(STRK, (amount - buyback).toString(), LABELS.creationProtocol);
    }
  }

  return { dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const methodology = {
  Fees: "The launch fee paid in STRK when a token is created. Swap fees of the Ekubo pools QPad opens are reported separately under QPad Pools.",
  UserFees: "The launch fee paid by the creator of a token.",
  Revenue: "All launch fees.",
  ProtocolRevenue: "Launch fees paid to the treasury wallet, and the half of the launch fees paid to the buyback vault that the vault forwards to the team.",
  HoldersRevenue: "The half of the launch fees paid to the buyback vault that the vault spends on QPAD. The QPAD it buys stays in the vault for good.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.creation]: "STRK transferred to the QPad treasury or buyback vault in a transaction that launches a token.",
  },
  UserFees: {
    [LABELS.creation]: "STRK paid by the creator in the transaction that launches a token.",
  },
  Revenue: {
    [LABELS.creation]: "STRK transferred to the QPad treasury or buyback vault in a transaction that launches a token.",
  },
  ProtocolRevenue: {
    [LABELS.creationProtocol]: "Launch fees paid to the treasury wallet, and half of the launch fees paid to the buyback vault.",
  },
  HoldersRevenue: {
    [LABELS.creationBuyback]: "Half of the launch fees paid to the buyback vault, which the vault spends on QPAD and keeps for good.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.STARKNET],
  start: "2026-12-07",
  fetch,
  methodology,
  breakdownMethodology,
};

export const POOL_LABELS = LABELS;

export default adapter;
