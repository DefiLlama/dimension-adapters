import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTransferResponse } from "@defillama/sdk/build/util/indexer.compatibility";
import { getLogs } from "@defillama/sdk/build/util/indexer";

test("the SDK loads its stream filters and preserves integer transfer IDs", async () => {
  assert.equal(typeof getLogs, "function");
  const id = "9007199254740993";
  const { transfers } = await parseTransferResponse(`{"transfers":[{"id":${id},"block":12}]}`);
  assert.deepEqual(transfers, [{ id, block: 12 }]);
  await assert.rejects(parseTransferResponse('{"transfers":['));
});
