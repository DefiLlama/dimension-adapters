import { CHAIN } from "../../helpers/chains";
import { getBasinAdapter } from "../basin/helper";

export default getBasinAdapter({
  [CHAIN.BASE]: {
    start: '2024-11-19',
    // PINTO/USDC well drained by loops cycling ~$167M USDC through a $5.7K pool, first tx 0x1d7ceef91c446191a018eb149be8c90c590f699f5b0a2f8f3a45d5445e755f63
    exploitBlocks: [[77177731, 77185624]],
    wells: [
      '0x3e11001CfbB6dE5737327c59E10afAB47B82B5d3',
      '0x3e111115A82dF6190e36ADf0d552880663A4dBF1',
      '0x3e11226fe3d85142B734ABCe6e58918d5828d1b4',
      '0x3e1133aC082716DDC3114bbEFEeD8B1731eA9cb1',
      '0x3e11444c7650234c748D743D8d374fcE2eE5E6C9',
    ],
  },
});
