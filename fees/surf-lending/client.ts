import * as sdk from "@defillama/sdk";
import retry from "async-retry";

const cardano = sdk.chains.cardano;

// The shared Blockfrost key is often rate limited for longer than the sdk's own 3 tries (~2 seconds).
function retryWhenRateLimited<Args extends unknown[], Result>(request: (...args: Args) => Promise<Result>) {
  return (...args: Args) => retry(async () => {
    try {
      return await request(...args);
    } catch (error: any) {
      error.bail = !String(error).includes("[429]");
      throw error;
    }
  }, { retries: 5, minTimeout: 5000, factor: 1.5 });
}

export const cardanoClient = {
  SHELLEY_SLOT_OFFSET: cardano.SHELLEY_SLOT_OFFSET,
  getEndpoint: cardano.getEndpoint,
  blockfrost: retryWhenRateLimited(cardano.blockfrost),
  getAddressTransactions: retryWhenRateLimited(cardano.getAddressTransactions),
  getAddressUtxosByAsset: retryWhenRateLimited(cardano.getAddressUtxosByAsset),
  getAssetAddresses: retryWhenRateLimited(cardano.getAssetAddresses),
  getBlockAtTimestamp: retryWhenRateLimited(cardano.getBlockAtTimestamp),
  getTxMetadata: retryWhenRateLimited(cardano.getTxMetadata),
  getTxUtxos: retryWhenRateLimited(cardano.getTxUtxos),
};
