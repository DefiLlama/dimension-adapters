import { postURL } from "../utils/fetchURL";

// Public Spark operator node, message format: https://github.com/buildonspark/spark/tree/main/protos
const QUERY_URL = "https://0.spark.lightspark.com/spark_token.SparkTokenService/query_token_transactions";
const PAGE_SIZE = 100;
const FINALIZED = 2;

interface SparkTokenTransaction {
  hash: string;
  timestamp: number;
  status: number;
  outputs: { owner: string; amount: bigint }[];
}

const encodeVarint = (value: number) => {
  const bytes: number[] = [];
  for (; value > 127; value >>>= 7) bytes.push((value & 127) | 128);
  return Buffer.from([...bytes, value]);
}

const encodeNumber = (field: number, value: number) => Buffer.concat([encodeVarint(field << 3), encodeVarint(value)]);

const encodeBytes = (field: number, value: Buffer) => Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(value.length), value]);

const decodeMessage = (buffer: Buffer) => {
  const fields: Record<number, any[]> = {};
  let position = 0;
  const readVarint = () => {
    let value = 0, multiplier = 1, byte;
    do {
      byte = buffer[position++];
      value += (byte & 127) * multiplier;
      multiplier *= 128;
    } while (byte > 127);
    return value;
  }
  while (position < buffer.length) {
    const tag = readVarint();
    const field = tag >>> 3;
    const wireType = tag & 7;
    if (wireType !== 0 && wireType !== 2) throw new Error(`Unexpected protobuf wire type ${wireType}`);
    let value: any = readVarint();
    if (wireType === 2) {
      const end = position + value;
      value = buffer.subarray(position, end);
      position = end;
    }
    fields[field] = [...(fields[field] ?? []), value];
  }
  return fields;
}

// Page cursors are UUIDv7 ids, whose first 48 bits are the creation time in milliseconds
const timestampToCursor = (timestamp: number) =>
  Buffer.from((timestamp * 1000).toString(16).padStart(12, "0") + "70008000000000000000", "hex").toString("base64url");

const parseTransaction = (buffer: Buffer): SparkTokenTransaction => {
  const { 1: [transactionBytes], 2: [status] = [0], 4: [hash] } = decodeMessage(buffer);
  const { 4: outputs = [], 9: [createdAt] } = decodeMessage(transactionBytes);
  return {
    hash: hash.toString("hex"),
    timestamp: decodeMessage(createdAt)[1][0],
    status,
    outputs: outputs.map((output) => {
      const { 2: [owner], 7: [amount] } = decodeMessage(output);
      return { owner: owner.toString("hex"), amount: BigInt("0x" + amount.toString("hex")) };
    }),
  };
}

const queryPage = async (owner: string, token: string, cursor: string) => {
  const pageRequest = Buffer.concat([encodeNumber(4, PAGE_SIZE), encodeBytes(2, Buffer.from(cursor))]);
  const filters = Buffer.concat([
    encodeBytes(2, Buffer.from(owner, "hex")),
    encodeBytes(4, Buffer.from(token, "hex")),
    encodeBytes(5, pageRequest),
  ]);
  const message = encodeBytes(10, filters);
  const header = Buffer.alloc(5);
  header.writeUInt32BE(message.length, 1);

  const response = Buffer.from(await postURL(QUERY_URL, Buffer.concat([header, message]), 3, {
    headers: { "Content-Type": "application/grpc-web+proto", "X-Grpc-Web": "1" },
    responseType: "arraybuffer",
  }));
  if (response.length < 5 || response[0] !== 0) throw new Error(`Spark node query failed: ${response.subarray(5).toString()}`);

  const { 1: transactions = [], 3: [pageResponse] } = decodeMessage(response.subarray(5, 5 + response.readUInt32BE(1)));
  const { 1: [hasNextPage] = [0], 3: [nextCursor] = [] } = decodeMessage(pageResponse);
  return { transactions: transactions.map(parseTransaction), nextCursor: hasNextPage ? nextCursor.toString() : undefined };
}

export const getSparkTokenTransactions = async ({ owner, token, startTimestamp, endTimestamp }: {
  owner: string; token: string; startTimestamp: number; endTimestamp: number;
}) => {
  const transactions: SparkTokenTransaction[] = [];
  let cursor: string | undefined = timestampToCursor(startTimestamp);
  while (cursor) {
    const page: Awaited<ReturnType<typeof queryPage>> = await queryPage(owner, token, cursor);
    transactions.push(...page.transactions);
    const isWindowCovered = page.transactions.some(({ timestamp }) => timestamp >= endTimestamp);
    cursor = isWindowCovered ? undefined : page.nextCursor;
  }
  return transactions.filter(({ timestamp, status }) => status === FINALIZED && timestamp >= startTimestamp && timestamp < endTimestamp);
}
