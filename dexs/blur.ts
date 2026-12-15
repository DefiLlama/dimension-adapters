import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { BLUR_V1, BLUR_V2, blurAbis, getBlurSeaportLogs, isFungible, isOfferFill, toAsset, unpackPrice } from "../helpers/blur";

const isSameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const fetch = async (options: FetchOptions) => {
  const { getLogs, createBalances } = options
  const dailyVolume = createBalances()

  const [v1Logs, seaportLogs, executionLogs, execution721PackedLogs, execution721MakerFeePackedLogs, execution721TakerFeePackedLogs] = await Promise.all([
    getLogs({ target: BLUR_V1, eventAbi: blurAbis.OrdersMatched }),
    getBlurSeaportLogs(getLogs),
    getLogs({ target: BLUR_V2, eventAbi: blurAbis.Execution }),
    getLogs({ target: BLUR_V2, eventAbi: blurAbis.Execution721Packed }),
    getLogs({ target: BLUR_V2, eventAbi: blurAbis.Execution721MakerFeePacked }),
    getLogs({ target: BLUR_V2, eventAbi: blurAbis.Execution721TakerFeePacked }),
  ])

  // Blur v1
  v1Logs.forEach((log: any) => {
    if (isSameAddress(log.maker, log.taker)) return // self-trade
    dailyVolume.add(toAsset(log.sell.paymentToken), log.buy.price)
  })

  // Blur listings filled through Seaport
  seaportLogs.forEach((log: any) => {
    if (isSameAddress(log.offerer, log.recipient)) return // self-trade
    const payments = (isOfferFill(log) ? log.offer : log.consideration).filter(isFungible) // the price paid is every payment in the order
    payments.forEach((item: any) => dailyVolume.add(toAsset(item.token), item.amount))
  })

  // Blur v2
  executionLogs.forEach((log: any) => dailyVolume.addGasToken(log.price))
  const packedLogs = [...execution721PackedLogs, ...execution721MakerFeePackedLogs, ...execution721TakerFeePackedLogs]
  packedLogs.forEach((log: any) => dailyVolume.addGasToken(unpackPrice(log.collectionPriceSide)))

  return { dailyVolume }
}

const methodology = {
  Volume: "Value of NFTs sold on Blur (Blur v1, Blur v2, and Blur orders filled through Seaport), at the full price paid by the buyer (creator royalties included). Excludes Blur on Blast and Blend locked-NFT purchases.",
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
