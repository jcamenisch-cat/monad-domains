import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesToHex, hexToBytes, stringToHex, type Hex } from "viem";
import { isPrivileged, openSealed } from "../src/local/fake-node.js";

// The vector test/demo/LocalDomainEncryption.t.sol pins: what the local stand-in for the
// encryption precompile seals for this destination, source domain and nonce.
const VECTOR: Hex = "0x014d95b5955d5ea5f898454bc2f1cf46d30d6d7dfc5e13791d2cce6f6061604593e3886f2ab1bd87cafcb2926b3c5a2431ac2b44e97f04128b98e23fadb61edb394209e19b857863d97a1d8c628092b17245f58245a2b70ad82942b380db12264b02d58b4342f00e4fb284a349a632d8c07be51a01a855c81b61292726e8d4d1be7fb20dbbbdc798a43d4e6fb5e1c1e755b236b18544e339654e1a041a68c3aeb7";
const DESTINATION = { chainId: 282287, viewingPublicKey: `0x${"11".repeat(32)}` as Hex };
const SOURCE = 216751n;
const NONCE = 7n;

test("the fake node opens what the local encryption stand-in sealed", () => {
  const opened = openSealed(DESTINATION, SOURCE, NONCE, VECTOR);
  assert.deepEqual(opened, {
    sender: "0x2222222222222222222222222222222222222222",
    target: "0x3333333333333333333333333333333333333333",
    payload: stringToHex("hello, domain B"),
  });
});

test("a sealed message opens only as the message it was sealed as", () => {
  const sender = "0x2222222222222222222222222222222222222222";
  const wrongNonce = openSealed(DESTINATION, SOURCE, NONCE + 1n, VECTOR);
  const wrongSource = openSealed(DESTINATION, SOURCE + 1n, NONCE, VECTOR);
  const wrongKey = openSealed({ ...DESTINATION, viewingPublicKey: `0x${"12".repeat(32)}` }, SOURCE, NONCE, VECTOR);
  for (const opened of [wrongNonce, wrongSource, wrongKey]) assert.ok(opened === null || opened.sender.toLowerCase() !== sender);
});

test("anything without the version prefix does not open", () => {
  const bytes = hexToBytes(VECTOR);
  bytes[0] = 0x02;
  assert.equal(openSealed(DESTINATION, SOURCE, NONCE, bytesToHex(bytes)), null);
  assert.equal(openSealed(DESTINATION, SOURCE, NONCE, "0x01"), null);
});

test("the fake node's routes refuse chain controls and unlocked signing, and pass the rest", () => {
  for (const method of ["anvil_setBalance", "anvil_setCode", "evm_mine", "evm_revert", "hardhat_reset", "debug_traceTransaction", "eth_sendTransaction", "eth_sign", "personal_sign"]) {
    assert.ok(isPrivileged(method), method);
  }
  for (const method of ["eth_sendRawTransaction", "eth_call", "eth_getLogs", "eth_blockNumber", "eth_chainId", "eth_getBalance", "eth_estimateGas"]) {
    assert.ok(!isPrivileged(method), method);
  }
});
