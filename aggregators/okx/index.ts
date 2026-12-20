import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";
import { FetchOptions } from "../../adapters/types";
import { getEnv } from "../../helpers/env";
import axios from "axios";
import { createHmac } from "crypto";
import { getTimestampAtStartOfDayUTC } from "../../utils/date";
import { sleep } from "../../utils/utils";
const plimit = require('p-limit');
const limits = plimit(1);

type TChain = {
  [key: string]: number;
};
const CHAINS: TChain = {
  // evm
  [CHAIN.ETHEREUM]: 1,
  [CHAIN.SONIC]: 146,
  [CHAIN.ERA]: 324,
  [CHAIN.OPTIMISM]: 10,
  [CHAIN.BSC]: 56,
  [CHAIN.POLYGON]: 137,
  [CHAIN.AVAX]: 43114,
  [CHAIN.ARBITRUM]: 42161,
  [CHAIN.LINEA]: 59144,
  [CHAIN.BASE]: 8453,
  [CHAIN.MANTLE]: 5000,
  [CHAIN.BLAST]: 81457,
  [CHAIN.UNICHAIN]: 130,
  [CHAIN.PLASMA]: 9745,
  [CHAIN.METIS]: 1088,
  
  // using OKX API
  [CHAIN.FANTOM]: 250,
  [CHAIN.CRONOS]: 25,
  [CHAIN.CONFLUX]: 1030,
  [CHAIN.POLYGON_ZKEVM]: 1101,
  [CHAIN.SEI]: 70000029,
  [CHAIN.SCROLL]: 534352,
  [CHAIN.XLAYER]: 196,
  [CHAIN.MANTA]: 169,
  [CHAIN.ZETA]: 7000,
  [CHAIN.MERLIN]: 4200,
  [CHAIN.MODE]: 34443,
  [CHAIN.TON]: 607,
  [CHAIN.STARKNET]: 9004,
  [CHAIN.STACKS]: 5757,
  [CHAIN.SUI]: 784,
  [CHAIN.APTOS]: 637,
  [CHAIN.SOLANA]: 501,
  [CHAIN.OSMOSIS]: 706,
  [CHAIN.TRON]: 195,
  [CHAIN.ELYSIUM]: 99901,
  [CHAIN.ROBINHOOD]: 4663,
  [CHAIN.ARC]: 5042,
  [CHAIN.MONAD]: 143,
  [CHAIN.HYPERLIQUID]: 999,
  [CHAIN.INK]: 57073,
  [CHAIN.APECHAIN]: 33139,

  // [CHAIN.OKEXCHAIN]: 66,
  // [CHAIN.FLARE]: 14, // broken
  // [CHAIN.BITCOIN]: 0, // broken
};

interface ISwapRouter {
  addresses: Array<string>;
  wrappedNative?: string; // what the native alias 0xEeee... is priced as, the chain's WETH when not set
}

const SwapRouters: Record<string, ISwapRouter> = {
  // [CHAIN.ETHEREUM]: {
  //   addresses: [
  //     '0x2E1Dee213BA8d7af0934C49a23187BabEACa8764',
  //   ],
  // },
  // [CHAIN.SONIC]: {
  //   addresses: [
  //     '0x8feB9E84b7E9DC86adc6cD6Eb554C5B4355c8405',
  //   ],
  // },
  // [CHAIN.ERA]: {
  //   addresses: [
  //     '0x010BC6B1014E5ed8284ab0667b116AAb99588159',
  //   ],
  // },
  // [CHAIN.OPTIMISM]: {
  //   addresses: [
  //     '0x86F752f1F662f39BFbcBeF95EE56B6C20d178969',
  //   ],
  // },
  // [CHAIN.POLYGON]: {
  //   addresses: [
  //     '0xF5402CCC5fC3181B45D7571512999D3Eea0257B6',
  //   ],
  // },
  // [CHAIN.BSC]: {
  //   addresses: [
  //     '0x6015126d7D23648C2e4466693b8DeaB005ffaba8',
  //   ],
  // },
  // [CHAIN.AVAX]: {
  //   addresses: [
  //     '0x79f7C6C6dc16Ed3154E85A8ef9c1Ef31CEFaEB19',
  //   ],
  // },
  // [CHAIN.ARBITRUM]: {
  //   addresses: [
  //     '0x5e2F47bD7D4B357fCfd0Bb224Eb665773B1B9801',
  //   ],
  // },
  // [CHAIN.LINEA]: {
  //   addresses: [
  //     '0x6f7c20464258c732577c87a9B467619e03e5C158',
  //   ],
  // },
  // [CHAIN.BASE]: {
  //   addresses: [
  //     '0x5e2F47bD7D4B357fCfd0Bb224Eb665773B1B9801',
  //   ],
  // },
  // [CHAIN.MANTLE]: {
  //   addresses: [
  //     '0x69C236E021F5775B0D0328ded5EaC708E3B869DF',
  //   ],
  // },
  // [CHAIN.BLAST]: {
  //   addresses: [
  //     '0x69C236E021F5775B0D0328ded5EaC708E3B869DF',
  //   ],
  // },
  // [CHAIN.UNICHAIN]: {
  //   addresses: [
  //     '0x411d2C093e4c2e69Bf0D8E94be1bF13DaDD879c6',
  //   ],
  // },
  // [CHAIN.PLASMA]: {
  //   addresses: [
  //     '0xd30D8CA2E7715eE6804a287eB86FAfC0839b1380',
  //   ],
  // },
  // [CHAIN.METIS]: {
  //   addresses: [
  //     '0xcF76984119C7f6ae56fAfE680d39C08278b7eCF4',
  //   ],
  // },
  [CHAIN.ROBINHOOD]: {
    addresses: [
      '0xe58b3089df6667fbf99b75595a1671baf6797d6d',
      '0x6e2a35a7ad683cf634d91492d73bb7ff774c6919',
    ],
  },
  // the routers fees/okx-swap.ts reads, current and retired
  [CHAIN.ARC]: {
    addresses: [
      '0x4e3bcce28caf98a143fd8bd9e4875ccab3e7bbe0',
    ],
    wrappedNative: ADDRESSES.null, // native USDC has 18 decimals, the 0x3600 token 6
  },
  [CHAIN.MONAD]: {
    addresses: [
      '0xb1E4E25b1938c78Ec0b21cCb2D6a0Be60aA7E63f',
      '0x6088d94C5a40CEcd3ae2D4e0710cA687b91c61d0',
      '0x7A7AD9aa93cd0A2D0255326E5Fb145CEc14997FF',
      '0xc1C76E784Db8D68585fb608ce68FC5DcFF14000E',
    ],
    wrappedNative: ADDRESSES.monad.WMON,
  },
  [CHAIN.HYPERLIQUID]: {
    addresses: [
      '0x9Ac7b1FFEE0f58c0a3c89AA54Afb62efD25DC9fd',
      '0xb193874f0C77948d2bCFeC2EfAF8Bc65B4C2ca89',
    ],
    wrappedNative: ADDRESSES.hyperliquid.WHYPE,
  },
  [CHAIN.INK]: {
    addresses: [
      '0x9bf3f60252be1a2fD3Ed38086ED3d02b25B4EeAD',
      '0x8F98a825ac89501AFE33299DdB561829A24C0CC4',
    ],
  },
  [CHAIN.APECHAIN]: {
    addresses: [
      // before 2025-08, routers from the same deployers
      '0x3f7b48d5acafba9793b6384912f568a1abf78e9f',
      '0x411d2c093e4c2e69bf0d8e94be1bf13dadd879c6',
      '0xd30d8ca2e7715ee6804a287eb86fafc0839b1380',
      '0x69C236E021F5775B0D0328ded5EaC708E3B869DF',
      '0x1e3143b9cB44170098092e53bfbCE76E1Ce53E00',
      '0x23E2f2FA1967FAffde2e05fDecbb3fa787A5D3E5',
      '0xcF76984119C7f6ae56fAfE680d39C08278b7eCF4',
      '0x472fc4f7fd3C9F06f0b8637c5505815ac80938Ad',
    ],
    wrappedNative: ADDRESSES.apechain.WAPE,
  },
}

async function queryOkxApi(timestamp:string, path:string){
  const [secretKey, passphrase] = getEnv("OKX_API_KEY").split(":")
  const data = await axios.get(`https://www.okx.com${path}`, {
    headers: {
      'OK-ACCESS-PROJECT': 'be0ee327bbc230c3977c6868a77cd894',
      'OK-ACCESS-KEY': 'feb1a319-69e0-4c00-96df-d1188d8a616a',
      'OK-ACCESS-SIGN': createHmac('sha256', secretKey)
        .update(timestamp + 'GET' + path)
        .digest('base64'),
      'OK-ACCESS-PASSPHRASE': passphrase,
      'OK-ACCESS-TIMESTAMP': timestamp
    }
  });
  await sleep(200)
  return data
}

// chains OKX added after 2022-05-17; the API returns `data: null` for earlier timestamps
const chainStart: Record<string, string> = {
  [CHAIN.ELYSIUM]: '2026-11-09', // Kinetiq Elysium mainnet launch, first timestamp with an API row
  [CHAIN.ROBINHOOD]: '2026-07-09', // first OrderRecord log of 0xe58b3089
  [CHAIN.APECHAIN]: '2024-10-22', // first OrderRecord log of 0x3f7b48d5
  [CHAIN.MONAD]: '2025-11-13', // first OrderRecord log of 0xb1E4E25b
  [CHAIN.HYPERLIQUID]: '2026-05-22', // first OrderRecord log of 0x9Ac7b1FF
  [CHAIN.INK]: '2026-07-24', // first OrderRecord log of 0x9bf3f602
  [CHAIN.ARC]: '2026-09-14', // first OrderRecord log of 0x4e3bcce2
}

const invalidSpikes = {
  [CHAIN.TRON]: ["2026-06-24"],
  // OKX API returned 471.2M for Polygon on 2025-10-24; on-chain router logs show 10.5M
  // versus 7.99M and 10.66M published on adjacent days.
  [CHAIN.POLYGON]: ["2025-10-24"],
  // OKX's Solana volume API returned isolated spikes on these days: 2025-12-19 was $384.5M (neighbors $71.5M/$62.8M)
  // and 2025-12-21 was $1.423B (neighbors $62.8M/$106.0M) while Solana DEX and Jupiter volume stayed flat.
  [CHAIN.SOLANA]: ["2025-12-19", "2025-12-21"],
}

const fetch = async (options: FetchOptions) => {
  if (invalidSpikes[options.chain]?.includes(options.dateString)) {
    return { dailyVolume: 0 }
  }
  if (SwapRouters[options.chain]) {
    const dailyVolume = options.createBalances()
    
    const swapLogs = await options.getLogs({
      targets: SwapRouters[options.chain].addresses,
      eventAbi: 'event OrderRecord(address fromToken, address toToken, address sender, uint256 fromAmount, uint256 returnAmount)',
      flatten: true,
    })
    const wrappedNative = SwapRouters[options.chain].wrappedNative ?? ADDRESSES[options.chain].WETH
    const toWrapped = (token: string) => token.toLowerCase() === ADDRESSES.GAS_TOKEN_2 ? wrappedNative : token
    for (const log of swapLogs) {
      // skip logs with fromAmount = type(uint256).max, not a real amount
      if (BigInt(log.fromAmount) === 2n ** 256n - 1n) continue
      const fromToken = toWrapped(log.fromToken)
      const toToken = toWrapped(log.toToken)
      // native <-> wrapped native at 1:1 is a wrap, not a swap
      if (fromToken.toLowerCase() === toToken.toLowerCase()) continue
      addOneToken({ chain: options.chain, balances: dailyVolume, token0: fromToken, amount0: log.fromAmount, token1: toToken, amount1: log.returnAmount })
    }
    
    return { dailyVolume }
  } else {
    // using API
    const timestamp = new Date().toISOString()
    const startOfDay = getTimestampAtStartOfDayUTC(options.startOfDay)
    const path = `/api/v5/dex/aggregator/volume?timestamp=${startOfDay* 1e3}&chainId=${CHAINS[options.chain]}`
    const data = await limits(() => queryOkxApi(timestamp, path))
    return {
      dailyVolume: data.data.data.volumeUsdLast24hour,
    };
  }
};

const adapter: any = {
  version: 1, // api supports other timestamps but if you try using current timestamps, it breaks, so sticking to v1 even though it should be able to support v2
  adapter: Object.keys(CHAINS).reduce((acc, chain) => {
    return {
      ...acc,
      [chain]: {
        fetch: fetch,
        start: chainStart[chain] ?? '2022-05-17',
      },
    };
  }, {}),
};

export default adapter;
