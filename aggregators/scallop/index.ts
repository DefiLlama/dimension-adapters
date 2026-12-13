import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import { queryAllium } from '../../helpers/allium';
import { isCoreAsset } from '../../helpers/prices';

// The Scallop swap aggregator emits one ScallopSwapEvent per swap; coin types come without 0x.
const SWAP_EVENT = '0x1ad57e9072d2065202d7ce47c9ade84f0f941228d7b495cd7ba4c94dc8d596cd::swap::ScallopSwapEvent';

// 000...0002::sui::SUI -> 0x2::sui::SUI, so framework coins match coreAssets.json
const toCoinType = (t: string) => '0x' + t.replace(/^0+(?=[0-9a-f]{1,4}::)/i, '');

const fetch = async (options: FetchOptions) => {
	const dailyVolume = options.createBalances();

	const start = new Date(options.startTimestamp * 1000).toISOString();
	const end = new Date(options.endTimestamp * 1000).toISOString();
	const probeEnd = new Date((options.endTimestamp + 3600) * 1000).toISOString();

	const rows: { indexed: number, coin_in: string | null, coin_out: string | null, amount_in: string | null, amount_out: string | null }[] = await queryAllium(`
		WITH ingested AS (
			SELECT IFF(EXISTS (
				SELECT 1 FROM sui.raw.events
				WHERE checkpoint_timestamp >= '${end}' AND checkpoint_timestamp < '${probeEnd}'
			), 1, 0) AS indexed
		), swaps AS (
			-- a TypeName is {"name": "..."} in the event JSON; the string form is accepted too
			SELECT COALESCE(parsed_json:coin_in_type:name::string, parsed_json:coin_in_type::string) AS coin_in,
				COALESCE(parsed_json:coin_out_type:name::string, parsed_json:coin_out_type::string) AS coin_out,
				SUM(TRY_TO_DECIMAL(parsed_json:coin_in_amount::string, 38, 0))::string AS amount_in,
				SUM(TRY_TO_DECIMAL(parsed_json:coin_out_amount::string, 38, 0))::string AS amount_out
			FROM sui.raw.events
			WHERE type = '${SWAP_EVENT}'
				AND checkpoint_timestamp >= '${start}' AND checkpoint_timestamp < '${end}'
			GROUP BY 1, 2
		)
		SELECT ingested.indexed, swaps.coin_in, swaps.coin_out, swaps.amount_in, swaps.amount_out
		FROM ingested LEFT JOIN swaps ON TRUE
	`);

	// quiet hours are real, so the window is only trusted once Allium has events past its end
	if (Number(rows[0]?.indexed) !== 1)
		throw new Error(`scallop: Allium has not indexed sui.raw.events past ${end}`);

	for (const row of rows) {
		if (row.coin_in == null && row.coin_out == null && row.amount_in == null && row.amount_out == null) continue; // no swaps in the window
		if (!row.coin_in || !row.coin_out || row.amount_in == null || row.amount_out == null)
			throw new Error(`scallop: unparseable ScallopSwapEvent row ${JSON.stringify(row)}`);

		const coinIn = toCoinType(row.coin_in);
		const coinOut = toCoinType(row.coin_out);
		// count each swap once, on the input coin unless only the output is a core asset
		const useInput = isCoreAsset(options.chain, coinIn) || !isCoreAsset(options.chain, coinOut);
		dailyVolume.add(useInput ? coinIn : coinOut, useInput ? row.amount_in : row.amount_out);
	}

	return { dailyVolume };
};

const adapter: SimpleAdapter = {
	version: 2,
	pullHourly: true,
	dependencies: [Dependencies.ALLIUM],
	doublecounted: true, // every swap is routed through the Cetus, FlowX or Aftermath aggregator router, whose listings count it
	methodology: {
		Volume: "Swaps routed through Scallop's swap aggregator on Sui, read from the ScallopSwapEvent it emits for every swap and counted once, on the input coin unless only the output is a core asset.",
	},
	adapter: {
		[CHAIN.SUI]: {
			fetch,
			start: '2024-08-05',
		},
	},
};

export default adapter;
