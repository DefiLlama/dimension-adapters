import { ethers } from "ethers";
import ADDRESSES from "../coreAssets.json";
import { BaseAdapter, FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";

/**
 * Engine behind `factory/tokenTransferIncentives.ts`.
 *
 * Tracks ERC20 token incentives emitted via `Transfer(address indexed from, address indexed to, uint256 value)`
 * logs — covering both token mints (`from = 0x0`, via `tokenMint()`) and transfers from minters,
 * treasuries, or reward distributors (`from = [...]`), as well as netted inflows/burns (`subtract: true`).
 */

export const ZERO_ADDRESS = ADDRESSES.null;

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");

export type TokenTransferRule = {
  /** ERC20 token contract emitting Transfer events. */
  token: string;
  /** Breakdown label (must exist as a key in `breakdownMethodology`). */
  label: string;
  /** Sender address(es) to include. Omit to match any sender (requires `to`). */
  from?: string | string[];
  /** Recipient address(es) to include. Omit to match any recipient (requires `from`). */
  to?: string | string[];
  /** Sender address(es) to exclude. */
  excludeFrom?: string[];
  /** Recipient address(es) to exclude. */
  excludeTo?: string[];
  /** Subtract matched transfers instead of adding (e.g. treasury inflows or burns netted under the same label). */
  subtract?: boolean;
  /** Override token address/id used for pricing (e.g. `"coingecko:..."` or `"ethereum:0x..."`). */
  priceToken?: string;
  /** Token decimals used when `priceToken` is a `"coingecko:..."` id (defaults to 18). */
  decimals?: number;
};

export type TokenTransferChainConfig = {
  start?: string;
  deadFrom?: string;
  transfers: TokenTransferRule[];
};

export type TokenTransferProtocolConfig = {
  chains: Record<string, TokenTransferChainConfig>;
  methodology: string;
  breakdownMethodology: Record<string, string>;
  allowNegativeValue?: boolean;
  pullHourly?: boolean;
  doublecounted?: boolean;
  protocolType?: ProtocolType;
};

/** Shorthand for a mint rule (`Transfer` from `0x0000...0000`). */
export function tokenMint(rule: Omit<TokenTransferRule, "from">): TokenTransferRule {
  return { ...rule, from: ZERO_ADDRESS };
}

const padAddress = (address: string) => ethers.zeroPadValue(address.toLowerCase(), 32);

const toAddressList = (value?: string | string[]): string[] =>
  !value ? [] : (Array.isArray(value) ? value : [value]).map((a) => a.toLowerCase());

async function fetchTokenTransfers(options: FetchOptions, { transfers }: TokenTransferChainConfig) {
  const dailyTokenIncentives = options.createBalances();

  for (const rule of transfers) {
    const fromList = toAddressList(rule.from);
    const toList = toAddressList(rule.to);
    if (fromList.length === 0 && toList.length === 0) {
      throw new Error(`tokenTransfers helper: rule "${rule.label}" must specify at least one of from or to`);
    }

    const fromSet = fromList.length > 0 ? new Set(fromList) : undefined;
    const toSet = toList.length > 0 ? new Set(toList) : undefined;
    const excludeFromSet = rule.excludeFrom?.length
      ? new Set(rule.excludeFrom.map((a) => a.toLowerCase()))
      : undefined;
    const excludeToSet = rule.excludeTo?.length
      ? new Set(rule.excludeTo.map((a) => a.toLowerCase()))
      : undefined;

    // Push as much address filtering as possible into indexed topic slots so RPCs and the
    // indexer never scan unrelated transfers on busy tokens.
    let topicQueries: (string | null)[][];
    if (fromList.length === 1 && toList.length === 1) {
      topicQueries = [[TRANSFER_TOPIC, padAddress(fromList[0]), padAddress(toList[0])]];
    } else if (fromList.length > 0 && (toList.length === 0 || fromList.length <= toList.length)) {
      topicQueries = fromList.map((f) => [TRANSFER_TOPIC, padAddress(f)]);
    } else {
      topicQueries = toList.map((t) => [TRANSFER_TOPIC, null, padAddress(t)]);
    }

    const isCoingecko = rule.priceToken?.startsWith("coingecko:") ?? false;
    const cgId = isCoingecko ? rule.priceToken!.slice("coingecko:".length) : undefined;
    const cgScale = isCoingecko ? 10 ** (rule.decimals ?? 18) : 1;
    const priceTarget = rule.priceToken ?? rule.token;
    const priceOpts = !isCoingecko && rule.priceToken?.includes(":") ? { skipChain: true } : undefined;

    for (const topics of topicQueries) {
      const logs = await options.getLogs({
        target: rule.token,
        eventAbi: TRANSFER_ABI,
        topics,
      });

      for (const log of logs) {
        const from = String(log.from).toLowerCase();
        const to = String(log.to).toLowerCase();
        if (fromSet && !fromSet.has(from)) continue;
        if (toSet && !toSet.has(to)) continue;
        if (excludeFromSet?.has(from)) continue;
        if (excludeToSet?.has(to)) continue;

        const value = BigInt(log.value);
        if (value === 0n) continue;

        if (cgId) {
          const scaled = Number(value) / cgScale;
          dailyTokenIncentives.addCGToken(cgId, rule.subtract ? -scaled : scaled, rule.label);
        } else if (rule.subtract) {
          dailyTokenIncentives.subtractToken(priceTarget, value, rule.label, priceOpts);
        } else {
          dailyTokenIncentives.add(priceTarget, value, rule.label, priceOpts);
        }
      }
    }
  }

  return { dailyTokenIncentives };
}

export function tokenTransferIncentivesExport(config: TokenTransferProtocolConfig): SimpleAdapter {
  const adapter: BaseAdapter = {};

  for (const [chain, chainConfig] of Object.entries(config.chains)) {
    for (const rule of chainConfig.transfers) {
      if (!(rule.label in config.breakdownMethodology)) {
        throw new Error(
          `tokenTransfers helper: label "${rule.label}" on chain "${chain}" is missing from breakdownMethodology`,
        );
      }
    }

    adapter[chain] = {
      fetch: (options: FetchOptions) => fetchTokenTransfers(options, chainConfig),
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
    ...(config.allowNegativeValue ? { allowNegativeValue: true } : {}),
    ...(config.doublecounted ? { doublecounted: true } : {}),
    ...(config.protocolType ? { protocolType: config.protocolType } : {}),
  };
}
