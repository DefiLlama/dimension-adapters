import { Adapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getPositionedLogArgs } from "../helpers/logs";

// ENS .eth registrar controllers, oldest -> newest. Verified against ENS's own Dune model
// (ethereumnameservice_ethereum.ETHRegistrarController_1..5) and the on-chain event schemas.
// NameRegistered comes in three shapes:
//   - controllers 1-3 (2019-2023): a single combined `cost`
//   - controller 4 (0x253553, 2023):    baseCost + premium
//   - controller 5 (0x59e16f, current): baseCost + premium + referrer (label/labelhash naming)
// NameRenewed is the classic 4-field event on controllers 1-4 and a 5-field (referrer) event on 5.
const controllers_cost = [
  "0xf0ad5cad05e10572efceb849f6ff0c68f9700455", // 1 - 2019 launch
  "0xb22c1c159d12461ea124b0deb4b5b93020e6ad16", // 2 - 2019
  "0x283af0b28c62c092c9727f1ee09c02ca627eb7f5", // 3 - 2020
];
const controller_premium = "0x253553366da8546fc250f225fe3d25d0c782303b"; // 4 - 2023
const controller_referrer = "0x59e16fccd424cc24e280be16e11bcd56fb0ce547"; // 5 - last v1 controller
const base_registrar = "0x57f1887a8bf19b14fc0df6fd9b2acc9af147ea85"; // .eth BaseRegistrarImplementation, holds name expiries
// chainlink eth/usd proxy: usdOracle() of 0x7542565191d074ce84fbfa92cae13acb84788ca9, the immutable prices() of 0x253553
const eth_usd_feed = "0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419";

// ENSv2 went live on 2026-10-27 and permanently disabled new registrations on the v1
// controllers above. Registrations now emit NameRegistered on the ENSv2 ETHRegistrar and are
// paid in the token the registrant chose (USDC on-chain today), and renewals for names that
// stayed on v1 are routed through ETHRenewerV1 - a direct v1 controller `renew()` reverts. Both
// surfaces must be read or ENS fees drop to zero from 2026-10-28 onward.
// Both addresses are from the canonical deployment list at docs.ens.domains/learn/deployments/
// (confirmed verified on a block explorer).
const ens_v2_registrar = "0xd6d8369e55c94ae8afa714e6cf7ab5be54d5cc81"; // ENSv2 ETHRegistrar
const ens_v2_renewer_v1 = "0x56c447f308f463a01121c41e72b0e7e7557fcb68"; // ENSv2 ETHRenewerV1

const registered_cost =
  "event NameRegistered(string name, bytes32 indexed label, address indexed owner, uint256 cost, uint256 expires)";
const registered_premium =
  "event NameRegistered(string name, bytes32 indexed label, address indexed owner, uint256 baseCost, uint256 premium, uint256 expires)";
const registered_referrer =
  "event NameRegistered(string label, bytes32 indexed labelhash, address indexed owner, uint256 baseCost, uint256 premium, uint256 expires, bytes32 referrer)";
const renewed =
  "event NameRenewed(string name, bytes32 indexed label, uint256 cost, uint256 expires)";
const renewed_referrer =
  "event NameRenewed(string label, bytes32 indexed labelhash, uint256 cost, uint256 expires, bytes32 referrer)";
// the base registrar logs every expiry change, whichever controller made it
const registrar_registered = "event NameRegistered(uint256 indexed id, address indexed owner, uint256 expires)";
const registrar_renewed = "event NameRenewed(uint256 indexed id, uint256 expires)";
const answer_updated = "event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)";

// ENSv2 emits the amount in the payment token, not the gas token. ETHRenewerV1 uses the same
// canonical signature for NameRenewed, so one ABI covers both v2 contracts.
const registered_v2 =
  "event NameRegistered(uint256 indexed tokenId, string label, address owner, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 indexed referrer, uint256 base, uint256 premium)";
const renewed_v2 =
  "event NameRenewed(uint256 indexed tokenId, string label, uint64 duration, uint64 newExpiry, address paymentToken, bytes32 indexed referrer, uint256 amount)";

const REGISTRATION = "Name registration fees";
const RENEWAL = "Name renewal fees";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();

  // Controllers 1-3: single combined cost.
  const costRegs = await options.getLogs({ targets: controllers_cost, eventAbi: registered_cost });
  costRegs.forEach((tx: any) => dailyFees.addGasToken(tx.cost, REGISTRATION));

  // Controllers 4 & 5: base cost + temporary Dutch-auction premium, both real treasury revenue,
  // counted in full. The premium is a legitimate auction price (a 21-day exponential decay from a
  // high start down to 0 on recently-expired names), not a data glitch, so there is nothing to cap.
  // Controller 5 also records a `referrer`, but the full baseCost + premium is collected by the
  // treasury (referralFee is 0 on-chain today); if a non-zero referral split is ever activated the
  // referred portion would need to move to supply-side revenue.
  const premiumRegs = await options.getLogs({ target: controller_premium, eventAbi: registered_premium });
  const referrerRegs = await options.getLogs({ target: controller_referrer, eventAbi: registered_referrer });
  [...premiumRegs, ...referrerRegs].forEach((tx: any) =>
    dailyFees.addGasToken(BigInt(tx.baseCost) + BigInt(tx.premium), REGISTRATION)
  );

  // Renewals. The 2019/2020 controllers and the current controller (0x59e16f) emit the renewal
  // price in ETH.
  const renewalsEth = await options.getLogs({ targets: controllers_cost, eventAbi: renewed });
  renewalsEth.forEach((tx: any) => dailyFees.addGasToken(tx.cost, RENEWAL));

  const referrerRenewals = await options.getLogs({ target: controller_referrer, eventAbi: renewed_referrer });
  referrerRenewals.forEach((tx: any) => dailyFees.addGasToken(tx.cost, RENEWAL));

  // the 2023 controller (0x253553) emits msg.value, the eth sent before the refund, so bulk
  // renewals that forward their whole balance overstate it. it keeps rentPrice(name, duration).base,
  // read one block before, where duration is how far the renewal moved the name's expiry.
  // ensv2 renewals reach it through ETHRenewerV1 with 0 eth and are counted from the renewer's event.
  const premiumRenewals = await getPositionedLogArgs(options, { target: controller_premium, eventAbi: renewed });
  const renewalsByBlock: Record<number, any[]> = {};
  premiumRenewals
    .filter((tx) => BigInt(tx.cost) > 0n)
    .forEach((tx) => (renewalsByBlock[tx.blockNumber] ??= []).push(tx));
  const expiryChanges: Record<string, any[]> = {};
  // the eth/usd answer is the only price input that can change inside a block, at most once.
  // a renewal after that change is priced with the new answer, the state at the end of the block.
  const answerChangedAt: Record<number, number> = {};
  if (Object.keys(renewalsByBlock).length) {
    for (const eventAbi of [registrar_registered, registrar_renewed]) {
      const changes = await getPositionedLogArgs(options, { target: base_registrar, eventAbi });
      changes.forEach((e) => (expiryChanges[`${e.blockNumber}:${BigInt(e.id)}`] ??= []).push(e));
    }
    const aggregators = new Set<string>();
    for (const block of [await options.getFromBlock(), await options.getToBlock()])
      aggregators.add((await options.api.call({ target: eth_usd_feed, abi: "address:aggregator", block })).toLowerCase());
    const answers = await getPositionedLogArgs(options, { targets: [...aggregators], eventAbi: answer_updated });
    answers.forEach((e) => {
      if (answerChangedAt[e.blockNumber] !== undefined) throw new Error(`ens: eth/usd answer changed twice in block ${e.blockNumber}`);
      answerChangedAt[e.blockNumber] = e.logIndex;
    });
  }
  for (const [block, renewals] of Object.entries(renewalsByBlock)) {
    const expiries = await options.api.multiCall({
      abi: "function nameExpires(uint256 id) view returns (uint256)",
      target: base_registrar,
      calls: renewals.map((tx) => BigInt(tx.label).toString()),
      block: Number(block) - 1,
    });
    // the last registrar change before the event is this renewal's own. an earlier one in the same
    // block (a registration or another renewal) is where its duration starts.
    const calls = renewals.map((tx, i) => {
      const earlier = (expiryChanges[`${block}:${BigInt(tx.label)}`] ?? [])
        .filter((e) => e.logIndex < tx.logIndex)
        .sort((a, b) => a.logIndex - b.logIndex);
      if (!earlier.length || BigInt(earlier[earlier.length - 1].expires) !== BigInt(tx.expires))
        throw new Error(`ens: no registrar renewal before ${tx.name} in block ${block}`);
      const previousExpiry = earlier.length > 1 ? BigInt(earlier[earlier.length - 2].expires) : BigInt(expiries[i]);
      return { params: [tx.name, (BigInt(tx.expires) - previousExpiry).toString()] };
    });
    const changedAt = answerChangedAt[Number(block)] ?? Infinity;
    for (const afterChange of [false, true]) {
      const priced = calls.filter((_, i) => (renewals[i].logIndex > changedAt) === afterChange);
      if (!priced.length) continue;
      const prices = await options.api.multiCall({
        abi: "function rentPrice(string name, uint256 duration) view returns (uint256 base, uint256 premium)",
        target: controller_premium,
        calls: priced,
        block: afterChange ? Number(block) : Number(block) - 1,
      });
      prices.forEach((price: any) => dailyFees.addGasToken(price.base, RENEWAL));
    }
  }

  // ENSv2 (from 2026-10-27). Amounts are denominated in `paymentToken`, so they are added per
  // token instead of as the gas token. 100% still goes to the ENS treasury.
  const v2Regs = await options.getLogs({ target: ens_v2_registrar, eventAbi: registered_v2 });
  v2Regs.forEach((tx: any) =>
    dailyFees.add(tx.paymentToken, BigInt(tx.base) + BigInt(tx.premium), REGISTRATION)
  );

  const v2Renewals = await options.getLogs({ targets: [ens_v2_registrar, ens_v2_renewer_v1], eventAbi: renewed_v2 });
  v2Renewals.forEach((tx: any) => dailyFees.add(tx.paymentToken, tx.amount, RENEWAL));

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

// Per ENS docs: 100% of registration + renewal fees flow through the ETHRegistrarController to the
// ENS DAO treasury. There is no supply-side split, no distribution to ENS token holders, and no
// buyback - so fees, revenue and protocol revenue are all equal.
const methodology = {
  Fees: "ENS .eth name registration and renewal costs (base cost plus temporary premium) paid by users, across every registrar controller since the 2019 launch and the ENSv2 registrar (paid in USDC) since 2026-10-27.",
  Revenue: "All .eth name registration and renewal costs paid by users, kept in full by the ENS DAO.",
  ProtocolRevenue: "All .eth name registration and renewal costs paid by users, sent to the ENS DAO treasury. ENS token holders receive no direct fee distribution and there is no buyback.",
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2019-05-04', // ENS .eth permanent registrar launch (controller 1, 0xf0ad5cad)
  methodology,
  breakdownMethodology: {
    Fees: {
      "Name registration fees": "Cost paid to register .eth names across all ETHRegistrarController versions and the ENSv2 ETHRegistrar. The 2019-2020 controllers report a single combined cost; the 2023+ controllers report base cost plus temporary Dutch-auction premium, both counted in full. ENSv2 registrations are paid in the token the registrant chose (USDC on-chain today).",
      "Name renewal fees": "Cost paid to renew .eth names across all ETHRegistrarController versions, the ENSv2 ETHRegistrar, and ETHRenewerV1 (which handles renewals for names that stayed on ENSv1).",
    },
  },
};

export default adapter;
