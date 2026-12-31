import { BaseAdapter, FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";

/**
 * Engine behind `factory/evmEventIncentives.ts`.
 *
 * Tracks EVM token incentives emitted via arbitrary reward/claim events (`RewardPaid`,
 * `RewardsClaimed`, `Claimed`, `Claim`, etc.) across one or more target contracts.
 */

export type EvmEventRule = {
  /** Contract address(es) emitting the event. */
  targets: string[];
  /** Human-readable Solidity event ABI string. */
  eventAbi: string;
  /** Decoded arg name (or dotted path into a tuple) holding the raw token amount. */
  amountArg: string;
  /** Breakdown label (must exist as a key in `breakdownMethodology`). */
  label: string;
  /** Fixed token address to price on this chain (omit when using `tokenArg` or `priceToken`). */
  token?: string;
  /** Decoded arg name holding the token address when the event carries multiple tokens. */
  tokenArg?: string;
  /** Override token address/id used for pricing (e.g. `"coingecko:dolomite"` or `"ethereum:0x..."`). */
  priceToken?: string;
  /** Token decimals used when `priceToken` is a `"coingecko:..."` id (defaults to 18). */
  decimals?: number;
  /** Optional indexed topic filter passed to `options.getLogs({ topics })`. */
  topics?: (string | null)[];
  /** Optional predicate on decoded event args; return false to skip. */
  filter?: (args: any) => boolean;
};

export type EvmEventChainConfig = {
  start?: string;
  deadFrom?: string;
  events: EvmEventRule[];
};

export type EvmEventProtocolConfig = {
  chains: Record<string, EvmEventChainConfig>;
  methodology: string;
  breakdownMethodology: Record<string, string>;
  pullHourly?: boolean;
  doublecounted?: boolean;
  protocolType?: ProtocolType;
};

const getArg = (args: any, path: string): any =>
  path.split(".").reduce((value, key) => value?.[key], args);

async function fetchEvmEvents(options: FetchOptions, { events }: EvmEventChainConfig) {
  const dailyTokenIncentives = options.createBalances();

  for (const rule of events) {
    const logs = await options.getLogs({
      targets: rule.targets,
      eventAbi: rule.eventAbi,
      ...(rule.topics ? { topics: rule.topics } : {}),
    });

    const isCoingecko = rule.priceToken?.startsWith("coingecko:") ?? false;
    const cgId = isCoingecko ? rule.priceToken!.slice("coingecko:".length) : undefined;
    const cgScale = isCoingecko ? 10 ** (rule.decimals ?? 18) : 1;
    const priceOpts = !isCoingecko && rule.priceToken?.includes(":") ? { skipChain: true } : undefined;

    for (const args of logs) {
      if (rule.filter && !rule.filter(args)) continue;

      const rawAmount = getArg(args, rule.amountArg);
      if (rawAmount === undefined) {
        throw new Error(`evmEvents helper: arg "${rule.amountArg}" missing on ${rule.eventAbi}`);
      }
      const amount = BigInt(rawAmount);
      if (amount === 0n) continue;

      if (cgId) {
        dailyTokenIncentives.addCGToken(cgId, Number(amount) / cgScale, rule.label);
        continue;
      }

      const token = rule.priceToken ?? (rule.tokenArg ? String(getArg(args, rule.tokenArg)) : rule.token);
      if (!token) {
        throw new Error(`evmEvents helper: token missing on rule "${rule.label}"`);
      }

      dailyTokenIncentives.add(token, amount, rule.label, priceOpts);
    }
  }

  return { dailyTokenIncentives };
}

export function evmEventIncentivesExport(config: EvmEventProtocolConfig): SimpleAdapter {
  const adapter: BaseAdapter = {};

  for (const [chain, chainConfig] of Object.entries(config.chains)) {
    for (const rule of chainConfig.events) {
      if (!(rule.label in config.breakdownMethodology)) {
        throw new Error(
          `evmEvents helper: label "${rule.label}" on chain "${chain}" is missing from breakdownMethodology`,
        );
      }
    }

    adapter[chain] = {
      fetch: (options: FetchOptions) => fetchEvmEvents(options, chainConfig),
      start: chainConfig.start,
      deadFrom: chainConfig.deadFrom,
    };
  }

  return {
    version: 2,
    pullHourly: config.pullHourly ?? true,
    adapter,
    methodology: {
      TokenIncentives: config.methodology,
    },
    breakdownMethodology: {
      TokenIncentives: config.breakdownMethodology,
    },
    ...(config.doublecounted ? { doublecounted: true } : {}),
    ...(config.protocolType ? { protocolType: config.protocolType } : {}),
  };
}
