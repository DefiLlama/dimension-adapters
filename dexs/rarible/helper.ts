import { ethers } from "ethers";
import { queryDuneSql } from "../../helpers/dune";
import { FetchOptions } from "../../adapters/types";

const MATCH_ORDERS_ABI = `function matchOrders((address maker, ((bytes4 assetClass, bytes data) assetType, uint256 value) makeAsset, address taker, ((bytes4 assetClass, bytes data) assetType, uint256 value) takeAsset, uint256 salt, uint256 start, uint256 end, bytes4 dataType, bytes data) orderLeft, bytes signatureLeft, (address maker, ((bytes4 assetClass, bytes data) assetType, uint256 value) makeAsset, address taker, ((bytes4 assetClass, bytes data) assetType, uint256 value) takeAsset, uint256 salt, uint256 start, uint256 end, bytes4 dataType, bytes data) orderRight, bytes signatureRight) payable`;
const DIRECT_PURCHASE_ABI = `function directPurchase((address sellOrderMaker, uint256 sellOrderNftAmount, bytes4 nftAssetClass, bytes nftData, uint256 sellOrderPaymentAmount, address paymentToken, uint256 sellOrderSalt, uint256 sellOrderStart, uint256 sellOrderEnd, bytes4 sellOrderDataType, bytes sellOrderData, bytes sellOrderSignature, uint256 buyOrderPaymentAmount, uint256 buyOrderNftAmount, bytes buyOrderData) direct) payable`;
const DIRECT_ACCEPT_BID_ABI = `function directAcceptBid((address bidMaker, uint256 bidNftAmount, bytes4 nftAssetClass, bytes nftData, uint256 bidPaymentAmount, address paymentToken, uint256 bidSalt, uint256 bidStart, uint256 bidEnd, bytes4 bidDataType, bytes bidData, bytes bidSignature, uint256 sellOrderPaymentAmount, uint256 sellOrderNftAmount, bytes sellOrderData) direct) payable`;
const PROTOCOL_FEE_ABI = "function protocolFee() view returns (address receiver, uint48 buyerAmount, uint48 sellerAmount)";

const interfaces = {
  matchOrders: new ethers.Interface([MATCH_ORDERS_ABI]),
  directPurchase: new ethers.Interface([DIRECT_PURCHASE_ABI]),
  directAcceptBid: new ethers.Interface([DIRECT_ACCEPT_BID_ABI]),
  protocolFee: new ethers.Interface([PROTOCOL_FEE_ABI]),
};

const ETH_ASSET_CLASS = "0xaaaebeba"; // keccak256("ETH")
const ERC20_ASSET_CLASS = "0x8ae85d84"; // keccak256("ERC20")
const PAYMENT_CLASSES = new Set([ETH_ASSET_CLASS, ERC20_ASSET_CLASS]);
const LAZY_NFT_CLASSES = new Set(["0xd8f960c1", "0x1cdfaa40"]); // [keccak256("ERC721_LAZY"), keccak256("ERC1155_LAZY")]

// NFT identity from an asset's data. ERC721 / ERC1155 / CRYPTO_PUNKS data is (address, uint256 id); lazy-mint data is
// (address, mint struct) whose first word is the token id. Anything else (e.g. COLLECTION, address only) has no
// token id, so it gets the zero address and the royalties lookup for it simply finds nothing.
function decodeNft(assetClass: string, data: string): { nftContract: string; nftTokenId: bigint } {
  try {
    const [nftContract, second] = ethers.AbiCoder.defaultAbiCoder().decode(["address", "uint256"], data);
    if (!LAZY_NFT_CLASSES.has(assetClass)) return { nftContract, nftTokenId: second };
    const start = 2 + Number(second) * 2;
    const word = data.slice(start, start + 64);
    if (word.length !== 64) throw new Error("lazy mint data too short");
    return { nftContract, nftTokenId: BigInt("0x" + word) };
  } catch {
    return { nftContract: ethers.ZeroAddress, nftTokenId: 0n };
  }
}

export const MATCH_ORDERS_ID = "0xe99a3f80";
export const DIRECT_PURCHASE_ID = "0x0d5f7d35";
export const DIRECT_ACCEPT_BID_ID = "0x67d49a3b";

function parseOriginFees(data: string): { account: string; bps: bigint }[] {
  try {
    const [result] = ethers.AbiCoder.defaultAbiCoder().decode(
      ["tuple(tuple(address account, uint96 value)[] payouts, tuple(address account, uint96 value)[] originFees, bool isMakeFill)"],
      data
    );
    const output = result.originFees.map((r: {account: string, value: bigint}) => ({ account: r.account.toLowerCase(), bps: r.value }))
    return output;
  } catch {
    return [];
  }
};

/** Decodes Rarible matchOrders calldata, returning payment token, amount, seller, NFT identity, and origin fees. */
export function decodeMatchOrders(input: string) {
  const { orderLeft, orderRight } = interfaces.matchOrders.parseTransaction({ data: input })!.args;
  // The payment side is the one whose makeAsset is ETH or an ERC20. Picking the NFT side by class instead breaks on
  // every NFT class outside plain ERC721/ERC1155 (lazy mints, punks): the ETH side, whose data is empty, got decoded
  // as the NFT and threw BUFFER_OVERRUN for the whole day.
  const leftPays = PAYMENT_CLASSES.has(orderLeft.makeAsset.assetType.assetClass);
  const rightPays = PAYMENT_CLASSES.has(orderRight.makeAsset.assetType.assetClass);
  const payAsset = leftPays ? orderLeft.makeAsset : orderRight.makeAsset;
  const nftAsset = leftPays ? orderRight.makeAsset : orderLeft.makeAsset;
  const seller: string = leftPays ? orderRight.maker : orderLeft.maker;
  const { nftContract, nftTokenId } = decodeNft(nftAsset.assetType.assetClass, nftAsset.assetType.data);
  const originFees = [...parseOriginFees(orderLeft.data), ...parseOriginFees(orderRight.data)];
  // NFT-for-NFT (or a class pair that is not a sale): nothing was paid, so no volume and no fees
  if (leftPays === rightPays) return { paymentToken: ethers.ZeroAddress, amount: 0n, seller, nftContract, nftTokenId, originFees };
  const paymentToken: string = payAsset.assetType.assetClass === ETH_ASSET_CLASS
    ? ethers.ZeroAddress
    : ethers.AbiCoder.defaultAbiCoder().decode(["address"], payAsset.assetType.data)[0];
  const amount: bigint = payAsset.value;
  return { paymentToken, amount, seller, nftContract, nftTokenId, originFees };
};

/** Decodes Rarible directPurchase calldata, returning payment token, amount, seller, NFT identity, and origin fees. */
export function decodeDirectPurchase(input: string) {
  const { direct } = interfaces.directPurchase.parseTransaction({ data: input })!.args;
  const paymentToken: string = direct.paymentToken;
  const { nftContract, nftTokenId } = decodeNft(direct.nftAssetClass, direct.nftData);
  const originFees = [...parseOriginFees(direct.sellOrderData), ...parseOriginFees(direct.buyOrderData)];
  return { paymentToken, amount: direct.buyOrderPaymentAmount as bigint, seller: direct.sellOrderMaker as string, nftContract, nftTokenId, originFees };
};

/** Decodes Rarible directAcceptBid calldata, returning payment token, amount, NFT identity, and origin fees. */
export function decodeDirectAcceptBid(input: string) {
  const { direct } = interfaces.directAcceptBid.parseTransaction({ data: input })!.args;
  const { nftContract, nftTokenId } = decodeNft(direct.nftAssetClass, direct.nftData);
  const originFees = [...parseOriginFees(direct.bidData), ...parseOriginFees(direct.sellOrderData)];
  return { paymentToken: direct.paymentToken as string, amount: direct.bidPaymentAmount as bigint, seller: "", nftContract, nftTokenId, originFees };
};

/** Fetches Rarible exchange calls for the given day via Dune traces. */
export async function getDuneTrades(options: FetchOptions, exchange: string): Promise<{ input: string, txHash: string }[]> {
  return queryDuneSql(options, `
    SELECT tx_hash, input
    FROM CHAIN.traces
    WHERE "to" = ${exchange}
      AND TIME_RANGE
      AND bytearray_substring(input, 1, 4) IN (${MATCH_ORDERS_ID}, ${DIRECT_PURCHASE_ID}, ${DIRECT_ACCEPT_BID_ID})
      AND call_type = 'call'
      AND success = true
  `);
};