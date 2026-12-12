import ADDRESSES from '../../helpers/coreAssets.json'
import { Dependencies, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { FetchOptions } from "../../adapters/types";
import { getDefaultDexTokensBlacklisted, getDefaultDexTokensWhitelisted } from "../../helpers/lists";
import { formatAddress } from "../../utils/utils";
import { evmToTronAddress } from "@defillama/sdk/build/generalUtil";
import { graphqlCall } from "../../helpers/sui";
import { queryAllium } from "../../helpers/allium";

interface IData {
	chain: string;
	token: string;
	amount: number;
}

const chainsMap: Record<string, string> = {
	"ethereum": CHAIN.ETHEREUM,
	"base": CHAIN.BASE,
	"bnb": CHAIN.BSC,
	"sonic": CHAIN.SONIC,
	"tron": CHAIN.TRON,
	"arbitrum": CHAIN.ARBITRUM,
	"polygon": CHAIN.POLYGON,
	"robinhood": CHAIN.ROBINHOOD,
	"monad": CHAIN.MONAD,
	"plasma": CHAIN.PLASMA,
	"arc": CHAIN.ARC,
};

// The router runs at the same address on these chains (https://docs.liquidmesh.io/docs/smart-contracts), but Dune has
// no decoded table for them, so OrderRecord is read from raw logs. Its six data words: orderId, fromToken, toToken,
// sender, fromAmount, returnAmount.
const ROUTER = '0x3d90f66b534dd8482b181e24655a9e8265316be9';
const ORDER_RECORD_TOPIC = '0xe5b9f85c5caca875a8b78e5b2d88de86d7793cbff3d81ea4ecbec4c2b9ad7beb';
const RAW_LOG_CHAINS = ['arbitrum', 'polygon', 'robinhood', 'monad', 'plasma', 'arc'];
const NATIVE = ADDRESSES.GAS_TOKEN_2;

const queryEvmVolumes = async (options: FetchOptions): Promise<IData[]> => {
	// must exclude all blacklisted tokens
	const ethereumBlacklistedTokens = getDefaultDexTokensBlacklisted(CHAIN.ETHEREUM)
	const bscBlacklistedTokens = getDefaultDexTokensBlacklisted(CHAIN.BSC)

	const allBlacklistedTokens = ethereumBlacklistedTokens.concat(bscBlacklistedTokens)

	const data: IData[] = await queryDuneSql(options, `
		SELECT
			chain,
			fromToken as token,
			SUM(fromAmount) as amount
		FROM liquidmesh_multichain.liquidmeshrouter_evt_orderrecord
		WHERE
			evt_block_time >= from_unixtime(${options.startTimestamp})
			AND evt_block_time < from_unixtime(${options.endTimestamp})
			AND fromToken NOT IN (${allBlacklistedTokens.toString()})
			AND toToken NOT IN (${allBlacklistedTokens.toString()})
			AND fromAmount < UINT256 '115792089237316195423570985008687907853269984665640564039457584007913129639935'
		GROUP BY chain, fromToken
		UNION ALL
		SELECT
			blockchain AS chain,
			varbinary_substring(data, 45, 20) AS token,
			SUM(bytearray_to_uint256(varbinary_substring(data, 129, 32))) AS amount
		FROM evms.logs
		WHERE
			blockchain IN (${RAW_LOG_CHAINS.map(c => `'${c}'`).join(', ')})
			AND block_date >= date(from_unixtime(${options.startTimestamp}))
			AND block_date <= date(from_unixtime(${options.endTimestamp}))
			AND block_time >= from_unixtime(${options.startTimestamp})
			AND block_time < from_unixtime(${options.endTimestamp})
			AND contract_address = ${ROUTER}
			AND topic0 = ${ORDER_RECORD_TOPIC}
			AND bytearray_length(data) >= 192
			AND varbinary_substring(data, 45, 20) NOT IN (${allBlacklistedTokens.toString()})
			AND varbinary_substring(data, 77, 20) NOT IN (${allBlacklistedTokens.toString()})
			AND bytearray_to_uint256(varbinary_substring(data, 129, 32)) < UINT256 '115792089237316195423570985008687907853269984665640564039457584007913129639935'
		GROUP BY 1, 2
	`)

	return data;
};

// one Dune query per window shared by the EVM chains (instead of prefetch, which also runs on Solana/Sui-only refills)
const evmVolumesByWindow: Record<string, Promise<IData[]>> = {};
const getEvmVolumes = (options: FetchOptions) => evmVolumesByWindow[`${options.startTimestamp}-${options.endTimestamp}`] ??= queryEvmVolumes(options);

const fetch = async (options: FetchOptions) => {
	const dailyVolume = options.createBalances()

	const tokensAndAmounts = await getEvmVolumes(options)

	const blacklistedTokens = getDefaultDexTokensBlacklisted(options.chain)
	const whitesliedTokens = options.chain === CHAIN.BSC ? await getDefaultDexTokensWhitelisted({ chain: options.chain }) : []
	for (const token of tokensAndAmounts.filter(item => options.chain === chainsMap[item.chain] && item.token !== ADDRESSES.null)) {
		if (formatAddress(token.token) === NATIVE) {
			dailyVolume.addGasToken(token.amount);
		} else if (options.chain === CHAIN.BSC) {
			if (whitesliedTokens.includes(formatAddress(token.token))) {
				dailyVolume.add(token.token, token.amount);
			}
		} else if (options.chain === CHAIN.TRON) {
			// Dune returns hex addresses; Tron prices are keyed by base58
			dailyVolume.add(evmToTronAddress(token.token), token.amount);
		} else {
			if (!blacklistedTokens.includes(formatAddress(token.token))) {
				dailyVolume.add(token.token, token.amount);
			}
		}
	}

	return {
		dailyVolume,
	};
};

const fetchSolana = async (options: FetchOptions) => {
	const dailyVolume = options.createBalances()

  const blacklistTokens = ['2xaPstY4XqJ2gUA1mpph3XmvmPZGuTuJ658AeqX3gJ6F', 'Dsx5h4jk8vyQjd8B9JF9cydNTz87KgPqUG2QCGH9PjCh']
	
	const tokensAndAmounts: Array<IData> = await queryDuneSql(options, `
		SELECT
			'solana' AS chain,
			(CASE
				WHEN source_token_mint = '11111111111111111111111111111111' THEN '${ADDRESSES.solana.SOL}'
				ELSE source_token_mint
			END) AS token,
			SUM(amount_in) as amount
		FROM liquidmesh_solana.liquid_mesh_router_evt_liquidmeshswapevent
		WHERE
			evt_block_time >= from_unixtime(${options.startTimestamp})
			AND evt_block_time < from_unixtime(${options.endTimestamp})
		GROUP BY source_token_mint
	`)

	for (const item of tokensAndAmounts) {
		dailyVolume.add(item.token, item.amount);
	}

	for (const t of blacklistTokens) {
	  dailyVolume.removeTokenBalance(t)
	}
	
	return {
		dailyVolume,
	};
};

// Sui router (https://docs.liquidmesh.io/docs/smart-contracts) emits one SwapLog per swap; coin types come without 0x.
const SUI_SWAP_LOG = '0x8a40414be96f8b3f3fdcbfc3c7cc6174116cbaea171d96a781105692d777df6e::liquid_mesh_events::SwapLog';
// emit_swap_log is public, so only SwapLogs sent from packages published by LiquidMesh's router deployer count.
const SUI_ROUTER_DEPLOYER = '0xd28439b798f982bcbe462af18c3f595d4177db224b09acf3f4ec0a0fda5c32d3';
// Incentive-farmed volume on the US pair, 2025-12-11 to 2026-01-01 (UTC): swaps into or out of US are left out on those days.
const SUI_WASH_TOKEN = 'ee962a61432231c2ede6946515beb02290cb516ad087bb06a731e922b2a5f57a::us::US';
const SUI_WASH_FROM = '2025-12-11';
const SUI_WASH_TO = '2026-01-02';

const suiPackagePublishers: Record<string, Promise<string | undefined>> = {};
const getSuiPackagePublisher = (packageId: string) => suiPackagePublishers[packageId] ??= graphqlCall(
	`{ package(address: "${packageId}") { previousTransaction { sender { address } } } }`
).then((res) => res.package?.previousTransaction?.sender?.address);

const fetchSui = async (options: FetchOptions) => {
	const dailyVolume = options.createBalances()

	const start = new Date(options.startTimestamp * 1000).toISOString()
	const end = new Date(options.endTimestamp * 1000).toISOString()
	const probeEnd = new Date((options.endTimestamp + 3600) * 1000).toISOString()

	// package_id is the package of the transaction's Move call, i.e. the router that emitted the SwapLog
	const rows: { indexed: number, package_id: string | null, token: string, amount: string }[] = await queryAllium(`
		WITH ingested AS (
			SELECT IFF(EXISTS (
				SELECT 1 FROM sui.raw.events
				WHERE checkpoint_timestamp >= '${end}' AND checkpoint_timestamp < '${probeEnd}'
			), 1, 0) AS indexed
		), swaps AS (
			SELECT package_id, parsed_json:token_in::string AS token, SUM(TRY_TO_DECIMAL(parsed_json:amount_in::string, 38, 0))::string AS amount
			FROM sui.raw.events
			WHERE type = '${SUI_SWAP_LOG}'
				AND checkpoint_timestamp >= '${start}' AND checkpoint_timestamp < '${end}'
				AND NOT (
					checkpoint_timestamp >= '${SUI_WASH_FROM}' AND checkpoint_timestamp < '${SUI_WASH_TO}'
					AND '${SUI_WASH_TOKEN}' IN (parsed_json:token_in::string, parsed_json:token_out::string)
				)
			GROUP BY 1, 2
		)
		SELECT ingested.indexed, swaps.package_id, swaps.token, swaps.amount
		FROM ingested LEFT JOIN swaps ON TRUE
	`)

	if (Number(rows[0]?.indexed) !== 1)
		throw new Error(`liquidmesh: Allium has not indexed sui.raw.events past ${end}`)

	for (const { package_id, token, amount } of rows) {
		if (!package_id || await getSuiPackagePublisher(package_id) !== SUI_ROUTER_DEPLOYER) continue
		dailyVolume.add('0x' + token, amount)
	}

	return {
		dailyVolume,
	};
};

const adapter: SimpleAdapter = {
	version: 1,
	dependencies: [Dependencies.DUNE, Dependencies.ALLIUM],
	start: '2025-08-01',
	adapter: Object.values(chainsMap).reduce((acc, chain) => {
		return {
			...acc,
			[chain]: {
				fetch: fetch,
			},
		};
	}, {
		[CHAIN.SOLANA]: {
			fetch: fetchSolana,
		},
		[CHAIN.SUI]: {
			fetch: fetchSui,
		}
	}),
	methodology: {
		Volume: "Tracks the trading volume across all supported chains through LiquidMesh aggregator",
	},
	isExpensiveAdapter: true,
}

export default adapter
