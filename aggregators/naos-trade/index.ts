import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { addOneToken } from "../../helpers/prices";

// Naos (https://naos.trade) executes swaps through its own router contracts: the Naos web app, the Naos API,
// trading bots and third-party apps that integrate the router all trade through them. Every swap emits one
// event from the router with the trader, the input and output tokens and the amounts actually spent and
// received (native coin = zero address). The event has three generations (v1 to v3). Each router emits exactly
// one of them (the one whose topic0 is in its bytecode), so routers are grouped by generation and only that
// event is read on each of them.
const EVENTS = {
  v1: "event Based(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 fee)",
  v2: "event Naos(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 feeAmount, address integrator, uint256 integratorAmount, address referrer, uint256 referrerAmount, address cashback, uint256 cashbackAmount)",
  v3: "event Naos(address indexed trader, address indexed input, address indexed output, uint256 spent, uint256 received, uint256 feeAmount, address integrator, uint256 integratorAmount, address referrer, uint256 referrerAmount, address cashback, uint256 cashbackAmount, address sponsor, uint256 sponsoredAmount)",
};

type Generation = keyof typeof EVENTS;
type ChainConfig = { start: string } & Partial<Record<Generation, string[]>>;

// Router addresses provided by the Naos team. `start` is the day of the first swap event on the chain.
const chainConfig: Record<string, ChainConfig> = {
  // first swap 2025-11-02: 0x7745e3fe801a2c1678cb7fcd538c19764492f221173934753384fe84feb45437
  [CHAIN.ETHEREUM]: {
    start: '2025-11-02',
    v1: [
      '0x318ad70bf46050122b93dedbc3e512cafb6f71b3',
      '0x8169911fc732223e768c42711e1b857fbd957070',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x18be9b4281b6a3889c65783c3e11effd16822982',
      '0x68a584420d5ab9310a423f7c0b50ff4f020ebdf3',
      '0x7b226b0b2347aa522b97eba6c6da59c2edf908b2',
      '0x7f72282abc879a772e94907a78df9fe19a4ab40c',
      '0x975e51706570c8d7ff429c9c796b72392d23aec1',
      '0xaa1abcaa41c51f38f91a5cff69a35c00ea0fe531',
      '0xb2d8ed81e79eb64a0751352459ec215fbafad669',
    ],
    v3: [
      '0x032cae480cd817f63fb4391e16a1702d375ab098',
      '0x227be0f88ecb7899a0e6e0347888b909d622c8e1',
      '0x38140f2d60383fb4d1dd24d7092130d59a60cd6f',
      '0x6ed1a0ad2ada9801531e27a5369f8d17fb08a662',
      '0x6f6f5e1b4669c2e1553e65e6162d9e60172bb7fe',
      '0x7d021a9a50f09fcb6c5a0105ffd25eb957589935',
      '0x7f98c4510ce9434c3ab82be48a4a9899762ed5e4',
      '0x8bde7555329e96d22a733b506f31e796ca46feb8',
      '0x9edd29151ccfbc5417e618757cfe9139d2431224',
      '0xa5619f0bbb5277babbfdedc6b1ee2cd002fcb5a2',
      '0xb38a3523b484cc18714832046cd9ef4fefcd4efc',
      '0xba412d8b36bfd7d65dff5cc0df7b3c29a7eae687',
      '0xe08a7862c021090472791fdf5ae1dcd05f01f6e2',
      '0xeada78153c3f0524663c9029faf0734d08dda599',
      '0xed090594a014208a177bb23fbb921aa3997eb1f9',
      '0xef6fc636a63859e08ad3479fe456262eed2e5042',
      '0xf4c3fbb764e7dcf4505833d6f0993793a5e09100',
      '0xf9280799c85d376e0425f6fb38e4a674e8bedb56',
    ],
  },
  // first swap 2025-11-02: 0x8027fc25b264629d1af9d69519d9cae071be069c9a8b19fb59dcfb742728af21
  [CHAIN.PLASMA]: {
    start: '2025-11-02',
    v1: [
      '0x318ad70bf46050122b93dedbc3e512cafb6f71b3',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0xe1c5c078fd1c95b1a9297c3df6d33e3cf71f05a8',
    ],
    v3: [
      '0x5dd2b43ed0cc55216e7938561ea18830c05c6d75',
      '0x6a5ec8ac82e91e4ebd5d393acdee8ccea27c0835',
      '0x7d021a9a50f09fcb6c5a0105ffd25eb957589935',
      '0x88218fcf9d66c0171410477c4771b7c41de0240a',
      '0xe075e7344c43344a6dc54ca523614dec2600ea33',
      '0xe5339fc16b924c1415f436a20e09071f60ba79db',
    ],
  },
  // first swap 2025-11-03: 0xb6c90ce3b41329e3c7bed06380c6c79b3c87ab58a6738d39e294e9f1d93959d4
  [CHAIN.INK]: {
    start: '2025-11-03',
    v1: [
      '0x0c1e71bb22122f26dedb4d762cdad1dfd718fa88',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x40d567b5e60317a5b4cbf797936d327705cd9a4b',
      '0x975e51706570c8d7ff429c9c796b72392d23aec1',
      '0xa9292f864e797ed06cc7c922e5dcf1956451d1ad',
    ],
    v3: [
      '0x0ae4297123204f451f2e66970abc502d22ace354',
      '0x19ce53f0692f459e8ddfe139503d13669eafd469',
      '0x243a17063102c29fb60aa930db199d4b73ab8a37',
      '0x26a56f289eb7fc3c11e6f656bf3286f3ddb27b6c',
      '0x287a9e467808940fdb31a7fb3a48d4eeb948a048',
      '0x305a983ecf04c944939c8e72dc5cac0c325d065b',
      '0x4830e145b6fc48edb3bf1e8865c3b12f46ddc28f',
      '0x71305171a22f3fb8a67c6970838f77ad821d3c83',
      '0x94968d4e38e2df8609b74ab4c9779039eb639671',
      '0x95acbf0a8e1feee327a020c0ffc147ee42ec8e6b',
      '0xa3339ba3d8d678d28c3eec930c037fd3ca1dd52b',
      '0xb6065915eb2a8ceee0801084cf097bf21b009376',
      '0xcae55534490d5b30b589a0a9332b7a3f860f1c71',
      '0xcc760364ad7d8e37e2a15eb6b2fadd0ce7cd4540',
      '0xec3576c579cc93d1ab40ee93a3fcf733435706cd',
    ],
  },
  // first swap 2025-11-03: 0x06a140a6a40c0701ddf03664a35403fb870d44d2774caac32f06d93066a99b84
  [CHAIN.XLAYER]: {
    start: '2025-11-03',
    v1: [
      '0x318ad70bf46050122b93dedbc3e512cafb6f71b3',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x975e51706570c8d7ff429c9c796b72392d23aec1',
      '0xb01ca24bd01be40ee950a8746cf7546134442049',
    ],
    v3: [
      '0x0ae4297123204f451f2e66970abc502d22ace354',
      '0x38140f2d60383fb4d1dd24d7092130d59a60cd6f',
      '0x3aa9bcd8f955589baa29dd832d345d4bfe380ae9',
      '0x442eda3a997ac93f35871a06f50d7dda035804cd',
      '0x6a5ec8ac82e91e4ebd5d393acdee8ccea27c0835',
      '0x710fa366a96e81f4ae45554039efe4f23975a216',
      '0x74143d334821eebbc6b867507506e76555e8d8bb',
      '0x7d021a9a50f09fcb6c5a0105ffd25eb957589935',
      '0x8c3ef4127e0336dd4f6b6b2a26d28a93d117caaf',
      '0x9177309cf7b963378943c680f4557b520683653b',
      '0x9ac80d42bd8e377476179f0926e0f12db265bfac',
      '0x9b601cc44bb8405da290d70bdcad3a3767bd3333',
      '0x9c5a72906885a72e4f7d5f5b8b13c7b1567ee3b0',
      '0x9edd29151ccfbc5417e618757cfe9139d2431224',
      '0xbe9f1ff7b7d4fde45ad266d1c4136822800a3e8b',
    ],
  },
  // first swap 2025-11-04: 0x5102f41d7499f182933ff8527820c97e6d1c3ec4c8498607add4d20fe759307e
  [CHAIN.HYPERLIQUID]: {
    start: '2025-11-04',
    v1: [
      '0x318ad70bf46050122b93dedbc3e512cafb6f71b3',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x24328ba336df3d57ec046234cc48d1cdac1bc748',
      '0x40d567b5e60317a5b4cbf797936d327705cd9a4b',
      '0xfde323285d42364bb778c4a1ae8338be949b699e',
    ],
    v3: [
      '0x0baa72ac48b50d9665835b2eef48a2fa664ee816',
      '0x0f2730c4b0c279c8c7e3e5f9b7032eb7d42d06c0',
      '0x19ce53f0692f459e8ddfe139503d13669eafd469',
      '0x22380f853f01059cc3775a83f66fadd43d435e67',
      '0x227be0f88ecb7899a0e6e0347888b909d622c8e1',
      '0x3aa9bcd8f955589baa29dd832d345d4bfe380ae9',
      '0x442eda3a997ac93f35871a06f50d7dda035804cd',
      '0x502598d8cd790ee38992d9fe26d959ec5c817b80',
      '0x53ad80091ce51f1e50c76bd03b74efe10462de22',
      '0x573e4cebb1b35c61ac3b47335962dad2ffef559b',
      '0x5b39bbcd12f310af76f028e7eca92a10405d504f',
      '0x661091195225996a04cf92515b19b9f0c26b0031',
      '0x71bd8d912e2d59a37f0f5161dc873eafc4c2f58e',
      '0x7451d401b7b3a860fbed8d94cbff42126e06794d',
      '0x7f90dc272f802db5dd2b53fa075a001f24ab4e18',
      '0x90e64bb9558d7d182ca2ed0d2794a5a8ac021035',
      '0x9e6f258a4ff4aa56854dfac34d66ad4d78b27292',
      '0xb1f7a977bd656193cb2b01e6d5353391abbd231b',
      '0xcae55534490d5b30b589a0a9332b7a3f860f1c71',
      '0xd46ac979bff0023f6c4589bf2ccb0a1af8d84dd1',
      '0xd4c0163ef89866fd33f3e7bd609b2b6e2e157f6f',
      '0xe446171b565450435038a3eb14d52562124fb127',
      '0xe7aaf60c07c70de23d5bf899a0b82b787938fb80',
      '0xec3576c579cc93d1ab40ee93a3fcf733435706cd',
      '0xed938d485947132d07fd64b66238d505e6689c34',
      '0xf4d8a22fe1d894d249dfde550586dd87e671d2e9',
      '0xf515a583653f9019c8346dc790a66df909fbd3db',
    ],
  },
  // first swap 2025-11-06: 0xa67bbf4e49363063eff77cc7098b6239da66217fa8934aa593a852eb93e51225
  [CHAIN.BASE]: {
    start: '2025-11-06',
    v1: [
      '0x1d733ed8e8aedcd99074ef785bf6d4c2d893da06',
      '0x21e99b325d53fe3d574ac948b9cb1519da03e518',
      '0x8d0d118070b728e104294471fbe93c2e3affd694',
    ],
    v2: [
      '0x2ef8d12cae6a395c856ffa294425e544fd9ed97b',
      '0x3da66157309794822c1506702a9c966fd9612773',
      '0x4ebab19f6b6dca658d09b6107d04361769a622c5',
      '0x4f7646e812253a56de6857c19e78e580e6cae9fb',
      '0x68a584420d5ab9310a423f7c0b50ff4f020ebdf3',
      '0x6f7e4640d58cbb5858d66e6c3208522fcecb28b0',
      '0xa9292f864e797ed06cc7c922e5dcf1956451d1ad',
      '0xaa1abcaa41c51f38f91a5cff69a35c00ea0fe531',
      '0xb2d8ed81e79eb64a0751352459ec215fbafad669',
      '0xfde323285d42364bb778c4a1ae8338be949b699e',
    ],
    v3: [
      '0x0da2f0f00fb1915a4bb05bb8fa665cb683b1a8fe',
      '0x22380f853f01059cc3775a83f66fadd43d435e67',
      '0x41d734488a74ab02668ece5882212522de1de94d',
      '0x5db2cb91cce385ee5979fc5368c45302f68f06bb',
      '0x676b2bbf860e403fefebccad44061418ed919928',
      '0x6f6f5e1b4669c2e1553e65e6162d9e60172bb7fe',
      '0x80656aa3142a935c25f730ea82de114ef4a57479',
      '0x854048098dbe227355d43a433624695520ce3a91',
      '0x8d133444d35b12ae72b787e12999fc6f365c7dab',
      '0x9177309cf7b963378943c680f4557b520683653b',
      '0x9df39706b171c190919ebae031a8d7021d6c53f7',
      '0xbce80645b0e9b0ab52648b0d23f37db56616ea93',
      '0xbd5801f5b33ce4495132c2465164ddda08fb826c',
      '0xc2254bc587ce62b125c421ba446173123a6b0d5d',
      '0xcae55534490d5b30b589a0a9332b7a3f860f1c71',
      '0xd0a40c6526acdebd4f6d87931098ff37a9f8e4bf',
      '0xe08a7862c021090472791fdf5ae1dcd05f01f6e2',
      '0xebf187d3dde960fa567b9e985a639460fcb5d121',
      '0xec3576c579cc93d1ab40ee93a3fcf733435706cd',
      '0xed938d485947132d07fd64b66238d505e6689c34',
      '0xf849e0d4a7a1d74cb278361ff29967dfb5a22c67',
      '0xfa8aad28c4e77faf5023d956c33f3ee1c3a63b12',
      '0xfbde372fddd709e6e3a2ce08815c39e293d1b581',
    ],
  },
  // first swap 2025-11-12: 0xaff3e14b957f01509ecfc7ac71bd8b67d7dd577cdf45088b31b0a1424bacd83f
  [CHAIN.ABSTRACT]: {
    start: '2025-11-12',
    v1: [
      '0x958715ad806303b9d7ee10c95522ae2755704820',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x40d567b5e60317a5b4cbf797936d327705cd9a4b',
      '0x6f7e4640d58cbb5858d66e6c3208522fcecb28b0',
      '0x975e51706570c8d7ff429c9c796b72392d23aec1',
    ],
    v3: [
      '0x243a17063102c29fb60aa930db199d4b73ab8a37',
      '0x7f98c4510ce9434c3ab82be48a4a9899762ed5e4',
      '0xe5339fc16b924c1415f436a20e09071f60ba79db',
    ],
  },
  // first swap 2025-11-24: 0x6f14b3cb6843defeb79b57fcdec6fb78076c665c45b42ba2a4f3351266fdbee2
  [CHAIN.MONAD]: {
    start: '2025-11-24',
    v1: [
      '0x12cd669d28abfb72b33b6f2d68a00fc915b9faa9',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x40d567b5e60317a5b4cbf797936d327705cd9a4b',
      '0x7c02be75f481d0ae5741c6484230ea20f015f9e2',
      '0x82043300b4d2ef51aa16595c2f7a87d06078fb4a',
      '0xb5712891c6754a46de9297aaa44b0350ef4edabe',
    ],
    v3: [
      '0x17d9c6c62edfd1f86853a4fcaf8639cdf40e6cec',
      '0x227be0f88ecb7899a0e6e0347888b909d622c8e1',
      '0x5950345c44bb2d5aea37a898b3fa726761a0dc19',
      '0x6a5ec8ac82e91e4ebd5d393acdee8ccea27c0835',
      '0x74143d334821eebbc6b867507506e76555e8d8bb',
      '0x7d021a9a50f09fcb6c5a0105ffd25eb957589935',
      '0x83ae1b5c40db5614ef5445e5175a41fdc24e42f8',
      '0x9435580a0e6122336642dbfec3c6dda9c3ad3be3',
      '0x95acbf0a8e1feee327a020c0ffc147ee42ec8e6b',
      '0xbe9f1ff7b7d4fde45ad266d1c4136822800a3e8b',
      '0xcae55534490d5b30b589a0a9332b7a3f860f1c71',
      '0xd04bdf5f35d7b43c451a76f1b39c2a4fa02670b3',
      '0xd6d545fd7f9fe385d09be0bac36e1cf30e50b7e0',
      '0xec3576c579cc93d1ab40ee93a3fcf733435706cd',
    ],
  },
  // first swap 2025-12-14: 0x0c5354571063abdf2684c8f98c3e70be523fa6b8c3744308247933e0886bd90c
  [CHAIN.AVAX]: {
    start: '2025-12-14',
    v1: [
      '0x674c684ba73c2f0ed545fa92d3b6061b0922f6e9',
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x7b226b0b2347aa522b97eba6c6da59c2edf908b2',
      '0x7c02be75f481d0ae5741c6484230ea20f015f9e2',
      '0xa9292f864e797ed06cc7c922e5dcf1956451d1ad',
      '0xb01ca24bd01be40ee950a8746cf7546134442049',
    ],
    v3: [
      '0x05f6d632d5ac8ceac09aecdc9fb8bf990b4a2732',
      '0x17d9c6c62edfd1f86853a4fcaf8639cdf40e6cec',
      '0x26a56f289eb7fc3c11e6f656bf3286f3ddb27b6c',
      '0x53ad80091ce51f1e50c76bd03b74efe10462de22',
      '0x5950345c44bb2d5aea37a898b3fa726761a0dc19',
      '0x62a6afd571ba6c7511498e37a99dd60c3fdd7871',
      '0x7bc3ad955dff91801ecd493283d5c5cd6691958c',
      '0x9177309cf7b963378943c680f4557b520683653b',
      '0x944fe8becf9a02a3e9378b4cadde1b14ef8d2ed9',
      '0x94968d4e38e2df8609b74ab4c9779039eb639671',
      '0x95acbf0a8e1feee327a020c0ffc147ee42ec8e6b',
      '0x9c5a72906885a72e4f7d5f5b8b13c7b1567ee3b0',
      '0xd7d3181cff1fd948b4829cd2c16946f1fa13db20',
    ],
  },
  // first swap 2025-12-18: 0xe9dc34ab2d74cc4af73abada9228e5f94ae3ce5e1e74b8ffe55512ad6c1bc252
  [CHAIN.BSC]: {
    start: '2025-12-18',
    v1: [
      '0x052f1e7b0cb0f008086fee7ca846b4e6637d9a26',
      '0x674c684ba73c2f0ed545fa92d3b6061b0922f6e9',
      '0x8c4d6432ceedbf22dad56d263e46f23db576508a',
      '0xed7cd244207f017f0ab12b52249ceb79fff7c362',
    ],
    v2: [
      '0x24328ba336df3d57ec046234cc48d1cdac1bc748',
      '0x243a17063102c29fb60aa930db199d4b73ab8a37',
      '0x2ef8d12cae6a395c856ffa294425e544fd9ed97b',
      '0x32ff1369eb3183e06bae0a8accd055d9f5df95c3',
      '0x3da66157309794822c1506702a9c966fd9612773',
      '0x4ebab19f6b6dca658d09b6107d04361769a622c5',
      '0x5950345c44bb2d5aea37a898b3fa726761a0dc19',
      '0x68be5163fdd75ecad02aee1c9242e8afc8e95c8d',
      '0x7c02be75f481d0ae5741c6484230ea20f015f9e2',
      '0x7f72282abc879a772e94907a78df9fe19a4ab40c',
      '0x89966726e275347021f593465e6293688f729999',
      '0x8a19963649b2fc3d50c951953f89bcbfbd5f0b51',
      '0x919c548ea8a779e0e551ef35f6aba65565b140a7',
      '0xaa1abcaa41c51f38f91a5cff69a35c00ea0fe531',
      '0xb2d8ed81e79eb64a0751352459ec215fbafad669',
    ],
    v3: [
      '0x058244cfb54e1fa3c97df29a99b871933818f450',
      '0x068d2f27ad33bde5d6a8dd574efb3346906ab402',
      '0x0da2f0f00fb1915a4bb05bb8fa665cb683b1a8fe',
      '0x1cf847598079f35a046c0b96492be3033013dd3b',
      '0x2bfec408a61b093f3f0c71e38ead137467789881',
      '0x3746804e5a38b1df09e6975009525ea68f923401',
      '0x415ed6cc20bdf1a022fab04b52902512dcce7b78',
      '0x4d9170981748a85d7f94d460a03a2a11d526d2bc',
      '0x61606efdaa15c4386fa7b2c1216c32151a813cf5',
      '0x691491a163b6b6c2aa7a22f03ab075a1a138900c',
      '0x71305171a22f3fb8a67c6970838f77ad821d3c83',
      '0x74143d334821eebbc6b867507506e76555e8d8bb',
      '0x855066c8679c77a0258e792b5ccf19f8c227eb31',
      '0x877a8507502886dbe69f48845cbc6589e6101d51',
      '0x8adfd34c95c8523d3619a622debfe0da5fda3359',
      '0x905bae168fe2353bb001d4f2f7e29cfd6d2c84b7',
      '0xa7496e49ec355d657169147a3b2ae6008e6bc549',
      '0xa8db7e3141527589fbc68dca0b2d6378037d723f',
      '0xba412d8b36bfd7d65dff5cc0df7b3c29a7eae687',
      '0xbea6edfb4cd1196a0d5f486432ec6020fb407369',
      '0xbf6b45b9c28d494ad60abf21695b4b72dd09baad',
      '0xc8661232d91754d7263f007ec63f34ff5a60254b',
      '0xd04bdf5f35d7b43c451a76f1b39c2a4fa02670b3',
      '0xd0a40c6526acdebd4f6d87931098ff37a9f8e4bf',
      '0xd503f1293367084cde85c573667ad98161af2e11',
      '0xdad148d2debb33e59c32133700bb218cdb988347',
      '0xe007021942d9892a67e4d3ee717ab0d456df625b',
      '0xe38539f8922dd2ea8894d725467c963c1233f0d6',
      '0xeada78153c3f0524663c9029faf0734d08dda599',
      '0xec3576c579cc93d1ab40ee93a3fcf733435706cd',
      '0xf19e835a7527eb1c02f3e5d7ca54a2a05fc98938',
      '0xfa62fc075217ca2b8dd518672a1bb08083d7e099',
    ],
  },
  // first swap 2026-01-17: 0x9648a771c0ed8473e21562356449a5ce1101f4aa9468e828f5fe0bf1fc778273
  [CHAIN.STORY]: {
    start: '2026-01-17',
    v1: [
      '0xfc8eba50b7498167db758096320ffeba696e3e9c',
    ],
    v2: [
      '0x975e51706570c8d7ff429c9c796b72392d23aec1',
      '0xb01ca24bd01be40ee950a8746cf7546134442049',
    ],
    v3: [
      '0x05f6d632d5ac8ceac09aecdc9fb8bf990b4a2732',
    ],
  },
  // first swap 2026-01-22: 0xcbe6dd0896686cb6448145911b200bfae1b623f03ed9f123a000cf7edcea0cf4
  [CHAIN.ARBITRUM]: {
    start: '2026-01-22',
    v1: [
      '0xf14346506f29b9c885346c5173b44aa530399f55',
    ],
    v2: [
      '0xbe9f1ff7b7d4fde45ad266d1c4136822800a3e8b',
    ],
    v3: [
      '0x17d9c6c62edfd1f86853a4fcaf8639cdf40e6cec',
      '0x19ce53f0692f459e8ddfe139503d13669eafd469',
      '0x227be0f88ecb7899a0e6e0347888b909d622c8e1',
      '0x573e4cebb1b35c61ac3b47335962dad2ffef559b',
      '0x5b39bbcd12f310af76f028e7eca92a10405d504f',
      '0x6a5ec8ac82e91e4ebd5d393acdee8ccea27c0835',
      '0x7bcb750d388822ba6bc0fab673d7ebde2e5fb996',
      '0x8c3ef4127e0336dd4f6b6b2a26d28a93d117caaf',
      '0x944fe8becf9a02a3e9378b4cadde1b14ef8d2ed9',
      '0x9ac80d42bd8e377476179f0926e0f12db265bfac',
      '0x9b601cc44bb8405da290d70bdcad3a3767bd3333',
      '0x9c5a72906885a72e4f7d5f5b8b13c7b1567ee3b0',
      '0xc2254bc587ce62b125c421ba446173123a6b0d5d',
      '0xc35ffc3bca3ee6c380eb4984341e35a64c84b9cf',
      '0xe075e7344c43344a6dc54ca523614dec2600ea33',
    ],
  },
  // first swap 2026-01-26: 0x77f165c5188295d1c15e43d8cda3b070b83bbf919e332d501f5a063b088c73df
  [CHAIN.UNICHAIN]: {
    start: '2026-01-26',
    v1: [
      '0xa3a50041beb7ce541fe11c6f0a438b522302e500',
    ],
    v2: [
      '0x40d567b5e60317a5b4cbf797936d327705cd9a4b',
      '0x5dd2b43ed0cc55216e7938561ea18830c05c6d75',
      '0x975e51706570c8d7ff429c9c796b72392d23aec1',
    ],
    v3: [
      '0x7d88c8decbeb73d570cd163ca9a773d767f26317',
      '0x9edd29151ccfbc5417e618757cfe9139d2431224',
      '0xc9112e6fdc7db62d0a0fb015f0057c77248380d8',
      '0xd46ac979bff0023f6c4589bf2ccb0a1af8d84dd1',
      '0xf9280799c85d376e0425f6fb38e4a674e8bedb56',
    ],
  },
  // first swap 2026-02-08: 0xf47abb0c9a918a5eccdbcc89cf065aeecf9b6cabed5d628836bb3cd42425ad29
  [CHAIN.MEGAETH]: {
    start: '2026-02-08',
    v1: [
      '0x318ad70bf46050122b93dedbc3e512cafb6f71b3',
      '0xf14346506f29b9c885346c5173b44aa530399f55',
    ],
    v2: [
      '0x975e51706570c8d7ff429c9c796b72392d23aec1',
      '0xa9292f864e797ed06cc7c922e5dcf1956451d1ad',
      '0xb01ca24bd01be40ee950a8746cf7546134442049',
    ],
    v3: [
      '0x05f6d632d5ac8ceac09aecdc9fb8bf990b4a2732',
      '0x0b6140957096661de67182c0d39bdc7102dfb8c0',
      '0x9ac80d42bd8e377476179f0926e0f12db265bfac',
      '0xb2d8ed81e79eb64a0751352459ec215fbafad669',
      '0xd0a40c6526acdebd4f6d87931098ff37a9f8e4bf',
      '0xd7d3181cff1fd948b4829cd2c16946f1fa13db20',
      '0xe08a7862c021090472791fdf5ae1dcd05f01f6e2',
    ],
  },
  // first swap 2026-03-21: 0x68996f959d1c80861484d32f71f6e96aedff8553a6cd112ba17ef68f4d7bf4e5
  [CHAIN.TEMPO]: {
    start: '2026-03-21',
    v3: [
      '0x052f1e7b0cb0f008086fee7ca846b4e6637d9a26',
      '0x0e96b4a44d5f05b7cbc77cc943e9552187c24268',
      '0x287a9e467808940fdb31a7fb3a48d4eeb948a048',
      '0x2d36d034c2b9352a76ea4f70873432562fc0f75b',
      '0x2deae32f54952755081c02a702221a89d7ca1a27',
      '0x305a983ecf04c944939c8e72dc5cac0c325d065b',
      '0x9435580a0e6122336642dbfec3c6dda9c3ad3be3',
      '0xa9292f864e797ed06cc7c922e5dcf1956451d1ad',
      '0xd04bdf5f35d7b43c451a76f1b39c2a4fa02670b3',
      '0xd7aaa32920ebca1ef9b9bc684f519da56b37503d',
      '0xfbde372fddd709e6e3a2ce08815c39e293d1b581',
    ],
  },
  // first swap 2026-06-21: 0x5e6901a7425890affe78fcd4f55bf7f16030dea9fa126d0c90a291e5b3bc5f82
  [CHAIN.ROBINHOOD]: {
    start: '2026-06-21',
    v3: [
      '0x06066cf4f08e62a0099f01c4113280e6b933c9b9',
      '0x071e179c589dc4ecb708825b7074eb6df13a9521',
      '0x07da9da197d89c8cc5d8b9a8230a181bdd2541ae',
      '0x0b6140957096661de67182c0d39bdc7102dfb8c0',
      '0x0f2730c4b0c279c8c7e3e5f9b7032eb7d42d06c0',
      '0x1319402928807ca1188014bd55f43c63eb794f2d',
      '0x18be9b4281b6a3889c65783c3e11effd16822982',
      '0x19afdfc75b04ac500017756930e294f6a7788e05',
      '0x23c99cbcdc66c1938db82739f0444cc88602aea2',
      '0x24328ba336df3d57ec046234cc48d1cdac1bc748',
      '0x243a17063102c29fb60aa930db199d4b73ab8a37',
      '0x25681c0ecd4e3107f2ecebfe667e9adbc3dc77ba',
      '0x302a6e0ce29361cbcc10dede65998283dd8a17ac',
      '0x38140f2d60383fb4d1dd24d7092130d59a60cd6f',
      '0x44f3e0a7cdccdf35b5ad500c121c44af7a7cbf70',
      '0x68be5163fdd75ecad02aee1c9242e8afc8e95c8d',
      '0x6a5ec8ac82e91e4ebd5d393acdee8ccea27c0835',
      '0x6dbac9160fae84acf9be1088821604e90f3a8970',
      '0x6f6f5e1b4669c2e1553e65e6162d9e60172bb7fe',
      '0x71305171a22f3fb8a67c6970838f77ad821d3c83',
      '0x7591bb218b0b4f2a041dc41fb9f8126c0988ade9',
      '0x75de1f518432a9e0ea4272222a0c94d813114d61',
      '0x7ab338fde039feb0da5a38d90d1a08fff1c31af0',
      '0x7b226b0b2347aa522b97eba6c6da59c2edf908b2',
      '0x7bcb750d388822ba6bc0fab673d7ebde2e5fb996',
      '0x7cf30960aa891c4d47cc3f17f33f5679a8985774',
      '0x88da57faa70de2bda5566ace7e301636aedcd5a2',
      '0x8a19963649b2fc3d50c951953f89bcbfbd5f0b51',
      '0x8a5b76fae861098b0585330a0b29618e166abb2d',
      '0x8d133444d35b12ae72b787e12999fc6f365c7dab',
      '0x8f3a0c0699e9ef7f545674eb2710b8b27e91f621',
      '0x92475293e578c7d88651d160d2b0e45e04e4528b',
      '0x9be3cc594a47d90148b9f65466c57600018d237c',
      '0x9d37979aa432e1422d7e23a6d8b282996d8140a4',
      '0x9d8eacbd2913771e3ebe1bfbb70f0acc87c4273b',
      '0xaab4e0dc49e0b56240f5e04d9463527981e9b423',
      '0xb01ca24bd01be40ee950a8746cf7546134442049',
      '0xb33d122f3b13dff688c429614228d5ee2a41c341',
      '0xbea6edfb4cd1196a0d5f486432ec6020fb407369',
      '0xc04ed89ad96130283fddd646575d6a48440c299f',
      '0xd0a40c6526acdebd4f6d87931098ff37a9f8e4bf',
      '0xd30190ba543a2e90289b74deabb0c4f0248db997',
      '0xd7aaa32920ebca1ef9b9bc684f519da56b37503d',
      '0xdddd1170758ff83c57ae25ed54eb9e8c9527cb4b',
      '0xdf040d9df9fd77cd3318f54a8cdc44112a354c30',
      '0xed090594a014208a177bb23fbb921aa3997eb1f9',
      '0xef161b8b000810944017a69af3b4bb28c87ae318',
      '0xf0b7eaaf868191adc00065ca13391ef436ce8faf',
      '0xf9280799c85d376e0425f6fb38e4a674e8bedb56',
      '0xfce68d9765b6813e7270059e804428bca7262c41',
    ],
  },
  // first swap 2026-07-17: first router deployed at block 10811594 (public RPCs do not serve older logs)
  [CHAIN.ARC]: {
    start: '2026-07-17',
    v3: [
      '0x0ae4297123204f451f2e66970abc502d22ace354',
      '0x18be9b4281b6a3889c65783c3e11effd16822982',
      '0x287a9e467808940fdb31a7fb3a48d4eeb948a048',
      '0x3f4b8eced9d2159b60ee64988a66e8ea14e7c0d9',
      '0x442eda3a997ac93f35871a06f50d7dda035804cd',
      '0x5950345c44bb2d5aea37a898b3fa726761a0dc19',
      '0x5dd2b43ed0cc55216e7938561ea18830c05c6d75',
      '0x716d5fdf06ca61f669a9a368b58c015f469c4dca',
      '0x7bcb750d388822ba6bc0fab673d7ebde2e5fb996',
      '0x7c02be75f481d0ae5741c6484230ea20f015f9e2',
      '0x8a19963649b2fc3d50c951953f89bcbfbd5f0b51',
      '0x919c548ea8a779e0e551ef35f6aba65565b140a7',
      '0x944fe8becf9a02a3e9378b4cadde1b14ef8d2ed9',
      '0x94968d4e38e2df8609b74ab4c9779039eb639671',
      '0x9ac80d42bd8e377476179f0926e0f12db265bfac',
      '0xd7d3181cff1fd948b4829cd2c16946f1fa13db20',
      '0xe075e7344c43344a6dc54ca523614dec2600ea33',
      '0xe446171b565450435038a3eb14d52562124fb127',
      '0xf4c3fbb764e7dcf4505833d6f0993793a5e09100',
      '0xf4d8a22fe1d894d249dfde550586dd87e671d2e9',
      '0xfbde372fddd709e6e3a2ce08815c39e293d1b581',
    ],
  },
  // first swap 2026-07-22: 0xdae75e5779784b16779608314836bb7fb86a6bb4dd858484a0a8f758c66395d8
  [CHAIN.STABLE]: {
    start: '2026-07-22',
    v3: [
      '0x5dd2b43ed0cc55216e7938561ea18830c05c6d75',
      '0x7c02be75f481d0ae5741c6484230ea20f015f9e2',
      '0x88da57faa70de2bda5566ace7e301636aedcd5a2',
      '0x934f4502253c3228beac69e193846c1d7e90b9af',
      '0xb5712891c6754a46de9297aaa44b0350ef4edabe',
      '0xd4c0163ef89866fd33f3e7bd609b2b6e2e157f6f',
      '0xe1c5c078fd1c95b1a9297c3df6d33e3cf71f05a8',
      '0xfce68d9765b6813e7270059e804428bca7262c41',
    ],
  },
  // first swap 2026-10-29: 0xc0c6f28183af96e90fb6d83735514747ca94d78685c33b546d194c0816aa0798
  [CHAIN.ELYSIUM]: {
    start: '2026-10-29',
    v3: [
      '0x1f5bac6876767627999d07eede887024fae0284a',
      '0x5dd2b43ed0cc55216e7938561ea18830c05c6d75',
      '0x68a584420d5ab9310a423f7c0b50ff4f020ebdf3',
      '0x68be5163fdd75ecad02aee1c9242e8afc8e95c8d',
      '0x6f7e4640d58cbb5858d66e6c3208522fcecb28b0',
      '0x716d5fdf06ca61f669a9a368b58c015f469c4dca',
      '0x7d88c8decbeb73d570cd163ca9a773d767f26317',
      '0x8a19963649b2fc3d50c951953f89bcbfbd5f0b51',
      '0x9b601cc44bb8405da290d70bdcad3a3767bd3333',
      '0xbe9f1ff7b7d4fde45ad266d1c4136822800a3e8b',
      '0xcae55534490d5b30b589a0a9332b7a3f860f1c71',
      '0xe1c5c078fd1c95b1a9297c3df6d33e3cf71f05a8',
      '0xe446171b565450435038a3eb14d52562124fb127',
      '0xe5339fc16b924c1415f436a20e09071f60ba79db',
    ],
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const config = chainConfig[options.chain];

  for (const generation of Object.keys(EVENTS) as Generation[]) {
    const targets = config[generation];
    if (!targets?.length) continue;
    const logs = await options.getLogs({ targets, eventAbi: EVENTS[generation] });
    for (const log of logs) {
      // the router reports the native coin as the zero address, which is not in the core asset lists:
      // value a native-input swap by the native amount spent, like any other major input asset
      if (log.input.toLowerCase() === ADDRESSES.null) dailyVolume.add(ADDRESSES.null, log.spent);
      else addOneToken({ balances: dailyVolume, token0: log.input, amount0: log.spent, token1: log.output, amount1: log.received });
    }
  }

  return { dailyVolume };
};

const methodology = {
  Volume: "Volume is the amount of every swap executed through the Naos router contracts (Naos web app, Naos API, trading bots and third-party apps that integrate the router), read from the swap event each router emits. A swap is valued by its input when the input is a major asset or the native coin, otherwise by its output.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
};

export default adapter;
