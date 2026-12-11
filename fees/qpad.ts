import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import PromisePool from "@supercharge/promise-pool";
import { getStarknetBlockRange, getStarknetEvents, starknetCall, STARKNET_TRANSFER_SELECTOR } from "../helpers/starknet";

const CORE = "0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b"; // Ekubo Core
const STRK = ADDRESSES.starknet.STRK;
const QPAD = "0x78e5bcd922780a7b44cf6a607c7711ca2f62528d39cbc77f0a84e9cb055ee71";
const TREASURY = "0x7b30ba577ef594439ef8c2ba2a6279a02a5aa68f779345122a72fcd309c8376"; // treasury() of the older pads, beneficiary() of the vault
// Buyback vault: spends half its STRK on QPAD and forwards half to TREASURY; it has no function that moves tokens out
const VAULT = "0x84055da301d180dbc7d13b4def06efee3663f1c89f19f9c796d14dd1200e1";
const VAULT_PAD = "0x4df86e62ecfafa60be9bb57411b67f0d29aa1b1077e6dbb73bc77f483149c35";
const VAULT_FROM_BLOCK = 19153243; // first block where VAULT_PAD.treasury() is VAULT

// Picked-fee pads: creator picks 1/2/3/5/10%, protocol takes 0.3% of the trade = 3 / (8 * fee%) of what the position collects.
// The first pad had a fixed 1% fee and kept 70% of what the position collected.
const LAUNCHPADS = [
  { address: VAULT_PAD, pickedFee: true },
  { address: "0x303260f2624cb8b2d6bde321a06832cc069a26f5f34d469d0b173cab5e17104", pickedFee: true },
  { address: "0x48ad8539d0560d6955cd849c7ac4049e6b24e9a2b8f18790ab4557450182c7b", pickedFee: true },
  { address: "0x6a9c8a3d94dfdd39b2960a6d2f8cc4a3a651257e151ef80f26f7d7c98a126d6", pickedFee: false },
];

const SELECTORS = {
  swapped: "0x157717768aca88da4ac4279765f09f4d0151823d573537fbbeb950cdbd9a870",
  launched: "0x17b82d412a5152195545bf11821b5e90723e2341eb3c7af3d98c34dbb171cc5",
  tokenCount: "0x391a3b125df72f01b84bdf1599d98c56501132f1132e0d4e2662d67322255df",
  tokenAt: "0x1da572021700c75e5899086e943119ed9dbaa7a16118ae369f9d9ab3cbd9fbc",
  feePercent: "0x1e4a854330241c0b215d0bbd9eb12e5d1060f46f2a506bb30c57e730109b770",
};

export const LABELS = {
  creation: "Token Creation Fees",
  protocolShare: "Swap Fees To Protocol",
  buyback: "Swap Fees To QPAD Buyback",
  creationBuyback: "Token Creation Fees To QPAD Buyback",
  creationProtocol: "Token Creation Fees To Protocol",
  creators: "Swap Fees To Creators And Token Holders",
  ekubo: "Swap Fees To Ekubo",
  locked: "Swap Fees Locked In Vault",
  qpadHolders: "QPAD Pool Swap Fees To QPAD Holders",
};

const Q128 = 1n << 128n;
const TICK_SPACING = 19802n; // set by the launchpads for every launch pool
const same = (a: string, b: string) => BigInt(a) === BigInt(b);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const view = (address: string, selector: string, calldata: string[] = []) =>
  starknetCall("starknet_call", [{ contract_address: address, entry_point_selector: selector, calldata }, "latest"]);

type Launch = { launchpad: string; feePercent: bigint; pickedFee: boolean };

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

export const fetchPoolFees = async (options: FetchOptions) => {
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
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
    // Swapped data: locker, token0, token1, fee, tick spacing, extension, ..., amount0, sign0, amount1, sign1
    const token0 = d[1], token1 = d[2];
    const tokenIs0 = same(token1, STRK);
    if (!tokenIs0 && !same(token0, STRK)) continue;
    const token = tokenIs0 ? token0 : token1;
    const launch = tokens.get(BigInt(token));
    if (!launch || BigInt(d[5]) !== 0n || BigInt(d[4]) !== TICK_SPACING || BigInt(d[3]) !== Q128 * launch.feePercent / 100n) continue;

    const amount0 = BigInt(d[12]), amount1 = BigInt(d[14]);
    const sign0 = BigInt(d[13]), sign1 = BigInt(d[15]);
    if (!amount0 || !amount1 || sign0 === sign1) continue;
    const in0 = sign0 === 0n;
    const amountIn = in0 ? amount0 : amount1, amountOut = in0 ? amount1 : amount0;
    const buy = in0 !== tokenIs0; // STRK goes in
    // Ekubo doesn't emit the fee: recomputed from the input with its rounding (tick-crossing swaps can differ by a few units)
    const feeIn = ceilDiv(amountIn * BigInt(d[3]), Q128);
    if (!buy && amountIn <= feeIn) continue;
    // sell fees are paid in the unpriced launched token, valued at the swap's rate
    const fee = buy ? feeIn : feeIn * amountOut / (amountIn - feeIn);

    // Ekubo Positions keeps 20% of collected fees
    const ekubo = fee * 20n / 100n;
    const collected = fee - ekubo;
    const protocol = launch.pickedFee ? collected * 3n / (8n * launch.feePercent) : collected * 70n / 100n;
    const creators = collected - protocol;

    dailyFees.add(STRK, fee.toString(), METRIC.SWAP_FEES);
    dailyUserFees.add(STRK, fee.toString(), METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(STRK, ekubo.toString(), LABELS.ekubo);
    // QPAD was launched by the team with its whole creator share set to QPAD holders
    if (same(token, QPAD)) {
      dailyRevenue.add(STRK, creators.toString(), LABELS.qpadHolders);
      dailyHoldersRevenue.add(STRK, creators.toString(), LABELS.qpadHolders);
    } else dailySupplySideRevenue.add(STRK, creators.toString(), LABELS.creators);

    const toVault = same(launch.launchpad, VAULT_PAD) && event.block_number >= VAULT_FROM_BLOCK;
    if (!toVault) {
      dailyRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
      dailyProtocolRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
    } else if (buy) {
      const buyback = protocol / 2n;
      dailyRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
      dailyHoldersRevenue.add(STRK, buyback.toString(), LABELS.buyback);
      dailyProtocolRevenue.add(STRK, (protocol - buyback).toString(), LABELS.protocolShare);
    } else if (same(token, QPAD)) {
      dailyRevenue.add(STRK, protocol.toString(), LABELS.protocolShare);
      dailyHoldersRevenue.add(STRK, protocol.toString(), LABELS.buyback);
    } else {
      // other launched tokens are stuck in the vault: not revenue
      dailySupplySideRevenue.add(STRK, protocol.toString(), LABELS.locked);
    }
  }

  return { dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const fetch = async (options: FetchOptions) => {
  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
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

export default adapter;
