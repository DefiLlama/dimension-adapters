import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const NEW_SPENDER_MODULE_DEPLOYMENT = 1780595045; // Jun-04-2026 05:44:05 PM UTC

// Partner issued cards spend through this module since Nov-20-2026. It replaced the one above after the old cards closed on Dec-20-2026.
// It also sends instant withdrawals to the account owner, only transfers to the settlement Safe are card payments.
// https://docs.gnosispay.com/embedded-integration/accounts/onchain-withdrawal
const PARTNER_SPEND_MODULE = '0xd41c89f686edce2e3bf58a0bb943a08094e8e2c9';
const PARTNER_SETTLEMENT_SAFE = '0x2c42107852c6a220566456553e5813602db0323f';

const configs: Record<string, { spendModules: string[] }> = {
  [CHAIN.XDAI]: {
    spendModules: [
      '0xcff260bfbc199dc82717494299b1acade25f549b', // old spend module
      '0x5f07734E2B9C4dE6f9C32253d485741800da3F8a', // new spend module
      PARTNER_SPEND_MODULE,
    ],
  }
}

const SpendEvent = 'event Spend (address asset, address account, address receiver, uint256 amount)';

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const { spendModules } = configs[options.chain];
  const spendModuleTargets = options.toTimestamp < NEW_SPENDER_MODULE_DEPLOYMENT ? [spendModules[0]]
    : options.fromTimestamp >= NEW_SPENDER_MODULE_DEPLOYMENT ? spendModules.slice(1)
    : spendModules;

  const spendLogs = await options.getLogs({
    targets: spendModuleTargets,
    eventAbi: SpendEvent,
    onlyArgs: false,
  });
  for (const { address, args } of spendLogs) {
    if (address.toLowerCase() === PARTNER_SPEND_MODULE && args.receiver.toLowerCase() !== PARTNER_SETTLEMENT_SAFE) continue;
    dailyVolume.add(args.asset, args.amount);
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  start: '2023-12-28',
  fetch,
  chains: [CHAIN.XDAI],
};

export default adapter;