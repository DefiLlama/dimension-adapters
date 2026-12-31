import { ethers } from "ethers";
import { FetchOptions } from "../adapters/types";
import { CHAIN } from "./chains";

const ORDER_FLOW_FACET = "0x4cad6eC90e65baBec9335cAd728DDc610c316368";
const DISPUTE_INFO = "(uint8 raisedBy, uint8 status, uint256 redactTransId, uint256 accountNumber) disputeInfo";
const FACET_ORDER = `uint256 amount, uint256 fiatAmount, uint256 placedTimestamp, uint256 completedTimestamp, uint256 userCompletedTimestamp, address acceptedMerchant, address user, address recipientAddr, string pubkey, string encUpi, bool userCompleted, uint8 status, uint8 orderType, ${DISPUTE_INFO}, uint256 id, string userPubKey, string encMerchantUpi, uint256 acceptedAccountNo, uint256[] assignedAccountNos, bytes32 currency, uint256 extra1`;

// p2p.me moved its orders across contracts one after the other, so summing the sources does not double count
const orderEvents: Record<string, { target: string, eventAbi: string }[]> = {
  [CHAIN.POLYGON]: [
    { // BrokerFactory v1, 2023-07 to 2023-11
      target: "0x124c35d4ac9753652231d6604235256c15421635",
      eventAbi: "event OrderComplete(address indexed user, address indexed broker, uint256 id, (address broker, address user, address recipientAddr, string pubkey, string encUpi, uint256 amount, uint256 fiatAmount, uint256 placedTimestamp, uint256 completedTimestamp, uint8 status, uint8 orderType, uint256 id) _order)",
    },
    { // BrokerFactory v2, 2023-11 to 2024-10
      target: "0xd5b76e26918c112306836ddc1cad8b62c343fd7f",
      eventAbi: "event OrderComplete(address indexed user, address indexed broker, uint256 id, (address broker, address user, address recipientAddr, string pubkey, string encUpi, uint256 amount, uint256 fiatAmount, uint256 placedTimestamp, uint256 completedTimestamp, uint8 status, uint8 orderType, uint256 id, uint256 userCompletedTimestamp, bool userCompleted) _order)",
    },
  ],
  [CHAIN.BASE]: [
    { // OrderProcessor, 2024-09 to 2025-05
      target: "0xb36c5a84ee9aa2ff341f0729f2797976f585d3fb",
      eventAbi: `event OrderCompleted(uint256 indexed orderId, address indexed merchant, uint256 completedTimestamp, (uint256 amount, uint256 fiatAmount, uint256 placedTimestamp, uint256 completedTimestamp, uint256 userCompletedTimestamp, address[] assignedMerchants, address acceptedMerchant, address user, address recipientAddr, string pubkey, string encUpi, bool userCompleted, uint8 status, uint8 orderType, ${DISPUTE_INFO}, uint256 id, (string userPubKey, string encMerchantUpi) extendedOrder) _order)`,
    },
    { // OrderFlowFacet, 2025-05 to 2026-03
      target: ORDER_FLOW_FACET,
      eventAbi: `event OrderCompleted(uint256 indexed orderId, address indexed merchant, uint256 completedTimestamp, (${FACET_ORDER}) _order)`,
    },
    { // OrderFlowFacet since 2026-03-09, when the order struct gained one more field
      target: ORDER_FLOW_FACET,
      eventAbi: `event OrderCompleted(uint256 indexed orderId, address indexed merchant, uint256 completedTimestamp, (${FACET_ORDER}, uint256 extra2) _order)`,
    },
  ],
};

export const P2PME_BUY = 0; // orderType: 0 = buy, 1 = sell, 2 = pay

/** Completed p2p.me orders in the window; amount is USDC and fiatAmount is in `currency`. */
export async function getP2pmeOrders(options: FetchOptions) {
  const orders: { orderType: number, currency: string, amount: number, fiatAmount: number }[] = [];
  for (const { target, eventAbi } of orderEvents[options.chain]) {
    const logs = await options.getLogs({ target, eventAbi });
    logs.forEach(({ _order }) => orders.push({
      orderType: Number(_order.orderType),
      // orders carried no currency while p2p.me only served India
      currency: (_order.currency && ethers.decodeBytes32String(_order.currency)) || "INR",
      amount: Number(_order.amount) / 1e6,
      fiatAmount: Number(_order.fiatAmount) / 1e6,
    }));
  }
  return orders;
}
