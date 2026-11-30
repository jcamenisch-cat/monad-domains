// The explorers' decoders, on the bundled testnet deployment: what the Monad table and the
// Hub table make of the protocol's transactions and events.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, zeroAddress, type Address, type Hex, type Log } from "viem";
import { describe, purposeOf, senderName } from "../src/demo/chainTxs";
import { hubRows, type HubTx } from "../src/demo/hubTxs";
import { HUB_ABI } from "../src/lib/demo-abi";
import { CHAIN_A, CHAIN_B, deployment as d } from "../src/lib/deployment";

const RELAY_ABI = parseAbi([
  "function relayDomainMessage((uint64 sourceChainId, uint64 destinationChainId, address from, address to, uint256 sourceNonce, bytes32 salt, bytes data) message, bytes32 anchor, bytes32[] proof) returns (bool)",
]);
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const SALT = `0x${"ab".repeat(32)}` as Hex;
const CIPHERTEXT = `0x01${"5a".repeat(224)}` as Hex;
const HASH = `0x${"77".repeat(32)}` as Hex;
const name = (a: Address) => a.slice(0, 6);

/** The relayer's call that proves a domain message on the Hub. */
const relay = (message: { sourceChainId: bigint; destinationChainId: bigint; from: Address; to: Address; salt: Hex; data: Hex }) =>
  encodeFunctionData({ abi: RELAY_ABI, functionName: "relayDomainMessage", args: [{ ...message, sourceNonce: 3n }, ZERO32, []] });
const sealed = (sourceChainId: bigint, destinationChainId: bigint) =>
  relay({ sourceChainId, destinationChainId, from: zeroAddress, to: zeroAddress, salt: ZERO32, data: CIPHERTEXT });
const sequence = encodeFunctionData({ abi: HUB_ABI, functionName: "sequenceToDomain", args: [CHAIN_A, `0x${"99".repeat(256)}`] });

// ---------------------------------------------------------------------------
// The Monad table
// ---------------------------------------------------------------------------

test("a message between the domains is shown as ciphertext sealed to the destination", () => {
  const row = describe({ to: d.hub, input: sealed(CHAIN_A, CHAIN_B), value: 0n }, name);
  assert.equal(row.encrypted, true);
  assert.equal(row.action, "Encrypted message from Domain A for Domain B");
  assert.match(row.detail ?? "", /225 bytes of ciphertext, sealed to Domain B's viewing key/);
});

test("the sealed message's source tells the KYC inquiry from the reply", () => {
  const tx = { hash: HASH, from: d.bankOperator, to: d.hub, value: 0n };
  assert.equal(purposeOf({ ...tx, input: sealed(CHAIN_A, CHAIN_B) }).purpose, "KYC inquiry");
  assert.equal(purposeOf({ ...tx, input: sealed(CHAIN_B, CHAIN_A) }).purpose, "KYC reply");
});

test("a bank's message for Monad stays in the clear", () => {
  const input = relay({ sourceChainId: CHAIN_A, destinationChainId: BigInt(d.l1ChainId), from: d.domains.A.bank, to: d.pool, salt: SALT, data: "0x1234" });
  const row = describe({ to: d.hub, input, value: 0n }, name);
  assert.equal(row.encrypted, false);
  assert.match(row.action, /for contract on Monad/);
  assert.equal(purposeOf({ hash: HASH, from: d.bankOperator, to: d.hub, input, value: 0n }).purpose, "Liquidity lock request");
});

test("the operator's sequenced transactions are KYC registrations by the KYC authority", () => {
  assert.equal(describe({ to: d.hub, input: sequence, value: 1n }, name).encrypted, true);
  assert.equal(purposeOf({ hash: HASH, from: d.bankOperator, to: d.hub, input: sequence, value: 1n }).purpose, "KYC registration");
  assert.equal(senderName({ from: d.bankOperator, input: sequence }), "KYC authority");
});

// ---------------------------------------------------------------------------
// The Hub table
// ---------------------------------------------------------------------------

function hubLog(eventName: string, args: Record<string, unknown>, logIndex: number): Log {
  const event = HUB_ABI.find((e) => e.type === "event" && e.name === eventName)!;
  if (event.type !== "event") throw new Error(eventName);
  const topics = encodeEventTopics({ abi: [event], eventName: event.name, args } as never) as [Hex, ...Hex[]];
  const plain = event.inputs.filter((i) => !("indexed" in i && i.indexed));
  const data = encodeAbiParameters(plain, plain.map((i) => args[i.name!]) as never);
  return { address: d.hub, topics, data, blockNumber: 10n, transactionHash: HASH, logIndex, blockHash: ZERO32, transactionIndex: 0, removed: false } as Log;
}

const rows = (logs: Log[], tx: HubTx) => hubRows([[HASH, logs]], [tx], new Map([[10n, 1_700_000_000]]), name);

test("the Hub sees a forwarded message only as ciphertext between two domains", () => {
  const log = hubLog("EncryptedMessageRecorded", { domainChainId: CHAIN_B, sourceChainId: CHAIN_A, sourceNonce: 3n, ciphertext: CIPHERTEXT, nonce: 1n, fee: 1n }, 0);
  const [row] = rows([log], { from: d.bankOperator, to: d.hub, input: sealed(CHAIN_A, CHAIN_B), value: 1n });
  assert.ok(row);
  assert.equal(row.type, "Protocol");
  assert.equal(row.encrypted, true);
  assert.equal(row.sender, "Encrypted");
  assert.equal(row.origin, "Domain A");
  assert.equal(row.recipient, "Encrypted");
  assert.equal(row.destination, "Domain B");
  assert.equal(row.action, "Encrypted message from Domain A for Domain B");
  assert.equal(row.purpose, "KYC inquiry");
  assert.equal(row.senderAddress, undefined, "the Hub does not learn who sent it");
});

test("the Hub's own message to a spoke delivers another domain's viewing key", () => {
  const data = encodeAbiParameters([{ type: "uint64" }, { type: "bytes32" }], [CHAIN_B, SALT]);
  const log = hubLog("L1MessageRecorded", { domainChainId: CHAIN_A, sourceChainId: BigInt(d.l1ChainId), from: d.hub, to: d.domains.A.spoke, data, nonce: 0n, fee: 1n, messageHash: ZERO32 }, 0);
  const [row] = rows([log], { from: d.bankOperator, to: d.hub, input: "0x", value: 1n });
  assert.ok(row);
  assert.equal(row.action, "Viewing key of Domain B for the spoke");
  assert.equal(row.destination, "Domain A");
  assert.equal(row.encrypted, false);
});

test("a checkpoint attestation names the attested block hash and is routine", () => {
  const blockHash = `0x${"cd".repeat(32)}` as Hex;
  const log = hubLog("DomainStateUpdated", { domainChainId: CHAIN_B, stateNonce: 4n, domainBlockNumber: 25n, newBlockHash: blockHash, domainAnchor: ZERO32 }, 0);
  const [row] = rows([log], { from: d.bankOperator, to: d.hub, input: "0x", value: 0n });
  assert.ok(row);
  assert.equal(row.action, "State of Domain B at block 25 attested");
  assert.match(row.detail ?? "", /^block hash 0xcdcdcd/);
  assert.equal(row.routine, true);
});

test("a sequenced transaction is an encrypted TX row for its domain", () => {
  const log = hubLog("DomainTransactionSequenced", { domainChainId: CHAIN_A, rlpTx: `0x${"99".repeat(256)}`, fee: 1n }, 0);
  const [row] = rows([log], { from: d.bankOperator, to: d.hub, input: sequence, value: 1n });
  assert.ok(row);
  assert.equal(row.type, "TX");
  assert.equal(row.encrypted, true);
  assert.equal(row.recipient, "Domain A");
  assert.equal(row.sender, "KYC authority");
  assert.equal(row.purpose, "KYC registration");
});

// ---------------------------------------------------------------------------
// The local backend's keep-alive: state settlement, hidden with it
// ---------------------------------------------------------------------------

import { KEEP_ALIVE_DATA, KEEP_ALIVE_TO } from "../src/lib/keepalive";

test("a keep-alive into an idle domain is filed under state settlement on Monad", () => {
  const input = encodeFunctionData({
    abi: parseAbi(["function sendL1Message(uint64 domainChainId, address to, bytes data) payable"]),
    functionName: "sendL1Message",
    args: [CHAIN_B, KEEP_ALIVE_TO, KEEP_ALIVE_DATA],
  });
  const keeper = "0x1111111111111111111111111111111111111111" as Address;
  assert.equal(describe({ to: d.hub, input, value: 1n }, name).action, "Keep-alive for Domain B");
  assert.equal(purposeOf({ hash: HASH, from: keeper, to: d.hub, input, value: 1n }).purpose, "State settlement");
  assert.equal(senderName({ from: keeper, input }), "Operators");
});

test("the Hub shows a keep-alive as a routine message, hidden with the state settlement", () => {
  const keeper = "0x1111111111111111111111111111111111111111" as Address;
  const log = hubLog("L1MessageRecorded", { domainChainId: CHAIN_A, sourceChainId: BigInt(d.l1ChainId), from: keeper, to: KEEP_ALIVE_TO, data: KEEP_ALIVE_DATA, nonce: 5n, fee: 1n, messageHash: ZERO32 }, 0);
  const [row] = rows([log], { from: keeper, to: d.hub, input: "0x", value: 1n });
  assert.ok(row);
  assert.equal(row.action, "Keep-alive for Domain A");
  assert.equal(row.routine, true);
});
