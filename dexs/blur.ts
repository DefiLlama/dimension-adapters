import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { BLUR_V1, BLUR_V2, blurAbis, getBlurSeaportLogs, isFungible, isOfferFill, toAsset, unpackPrice } from "../helpers/blur";

const offMarketTransferTxs = new Set([
  '0x0f255869c8efa528b5095a97f05e80401b8c961297d3597106f52792d0ba57f5', // 2026-09-29, 2,482.5 ETH for Mirror Editions V3 #872: buyer funded with the price that morning, seller forwarded it a minute later
  '0x419866859374f1381006d1b0e1ebb4445eeac2d23717266055fb6404abcf4779', // 2026-10-03, 219 ETH for Credits #40744 (last sale 0.133 WETH): buyer funded through single-use wallets minutes before, seller forwarded the 219 ETH within 6 minutes
  '0x6db41d69274d3a85553b06c2355e29ebfa1495d58df01f5e70212e83bfa1079f', // 2026-10-23, 1,000 ETH for BAYC #9500 (floor ~5.9 ETH): seller bought it for 6.1 ETH via Blend 16 days earlier
])

const fetch = async (options: FetchOptions) => {
  const { getLogs, createBalances } = options
  const dailyVolume = createBalances()

  const getBlurV2Logs = async (eventAbi: string) => {
    const logs = await getLogs({ target: BLUR_V2, eventAbi, onlyArgs: false })
    return logs.filter((log: any) => !offMarketTransferTxs.has(log.transactionHash.toLowerCase())).map((log: any) => log.args)
  }

  const [v1Logs, seaportLogs, executionLogs, execution721PackedLogs, execution721MakerFeePackedLogs, execution721TakerFeePackedLogs] = await Promise.all([
    getLogs({ target: BLUR_V1, eventAbi: blurAbis.OrdersMatched }),
    getBlurSeaportLogs(getLogs),
    getBlurV2Logs(blurAbis.Execution),
    getBlurV2Logs(blurAbis.Execution721Packed),
    getBlurV2Logs(blurAbis.Execution721MakerFeePacked),
    getBlurV2Logs(blurAbis.Execution721TakerFeePacked),
  ])

  v1Logs.forEach((log: any) => {
    if (log.maker.toLowerCase() === log.taker.toLowerCase()) return
    dailyVolume.add(toAsset(log.sell.paymentToken), log.buy.price)
  })

  seaportLogs.forEach((log: any) => {
    if (log.offerer.toLowerCase() === log.recipient.toLowerCase()) return
    const payments = (isOfferFill(log) ? log.offer : log.consideration).filter(isFungible)
    payments.forEach((item: any) => dailyVolume.add(toAsset(item.token), item.amount))
  })

  executionLogs.forEach((log: any) => dailyVolume.addGasToken(log.price))
  const packedLogs = [...execution721PackedLogs, ...execution721MakerFeePackedLogs, ...execution721TakerFeePackedLogs]
  packedLogs.forEach((log: any) => dailyVolume.addGasToken(unpackPrice(log.collectionPriceSide)))

  return { dailyVolume }
}

const methodology = {
  Volume: "Value of NFTs sold on Blur (Blur v1, Blur v2, and Blur orders filled through Seaport), at the full price paid by the buyer (creator royalties included). Excludes self-trades (same buyer and seller), off-market transfers settled as an NFT sale, Blur on Blast and Blend locked-NFT purchases.",
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2022-10-19',
  methodology,
}

export default adapter;
