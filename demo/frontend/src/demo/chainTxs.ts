import { decodeAbiParameters, decodeFunctionData, formatEther, parseAbi, type Address, type Hex } from "viem";
import { l1 } from "../lib/chain";
import { DEMO_L1_BRIDGE_ABI, ERC20_ABI, HUB_ABI, POOL_ABI } from "../lib/demo-abi";
import { CHAIN_A, CHAIN_B, deployment, isPool } from "../lib/deployment";
import { isKeepAlive } from "../lib/keepalive";
import { recordedPurpose } from "../lib/purposes";

/** One transaction on the Monad public network, as anyone reading the chain sees it. */
export interface ChainTx {
  hash: Hex;
  block: bigint;
  /** Unix seconds. */
  time: number;
  from: Address;
  to: Address | null;
  input: Hex;
  /** What the call does, in plain words, from its public calldata. */
  action: string;
  /** Extra public detail (amounts, ciphertext size). */
  detail?: string;
  /** The content is encrypted: the public sees only that something went to a domain. */
  encrypted: boolean;
  /** Who sent it, when the sender is a domain's operator (named after the domain it acted for). */
  sender?: string;
  /** Why it was sent, in the demo's terms (KYC registration, payment order, ...). */
  purpose: string;
  /** The purpose is known only because this browser sent the (encrypted) transaction. */
  purposeFromBrowser?: boolean;
  /** What kind of traffic it is, for the feed's filter. */
  category: Category;
}

/** The kinds of traffic the feed can filter by. */
export type Category = "customer" | "messages" | "kyc" | "faucet" | "attestation" | "other";

export const CATEGORIES: { id: Category; label: string }[] = [
  { id: "customer", label: "Transactions by customers" },
  { id: "messages", label: "Messages relayed between the banks and Monad" },
  { id: "kyc", label: "KYC registrations" },
  { id: "faucet", label: "Test funds" },
  { id: "attestation", label: "State settlement (message batches, attestations)" },
  { id: "other", label: "Other" },
];

function categoryOf(tx: { from: Address; input: Hex }): Category {
  const call = tx.input && tx.input !== "0x" ? decode(tx.input) : null;
  const byOperator = lower(tx.from) === lower(d.bankOperator);
  switch (call?.functionName) {
    case "submitStateSignature":
      return "attestation";
    case "sendL1Message":
      return isKeepAlive((call.args as readonly unknown[])[2] as Hex) ? "attestation" : "messages";
    case "relayDomainMessage":
    case "retryDomainMessage":
      return "messages";
    case "sequenceToDomain":
      return byOperator ? "kyc" : "customer";
    case "mint":
      return byOperator ? "faucet" : "other";
    case "cancelExpiredLock":
      return "other";
    case undefined:
      return byOperator ? "faucet" : "customer";
    default:
      return byOperator ? "other" : "customer";
  }
}

const d = deployment;
const lower = (a: string) => a.toLowerCase();

/** The demo's contracts on Monad: every demo action emits an event on one of them. */
export const WATCHED: Address[] = [d.hub, d.tokens.eur, d.tokens.usd, d.pool, ...(d.reversePool ? [d.reversePool] : []), d.domains.A.l1Bridge, d.domains.B.l1Bridge];

const CONTRACT_NAMES: Record<string, string> = {
  [lower(d.hub)]: "Hub",
  [lower(d.tokens.eur)]: "€ token ledger",
  [lower(d.tokens.usd)]: "$ token ledger",
  [lower(d.pool)]: d.reversePool ? "Liquidity pool € → $" : "Liquidity pool",
  ...(d.reversePool ? { [lower(d.reversePool)]: "Liquidity pool $ → €" } : {}),
  [lower(d.domains.A.l1Bridge)]: "Bridge A",
  [lower(d.domains.B.l1Bridge)]: "Bridge B",
  [lower(d.bankOperator)]: "Domain operator",
};

/** The hub calls only a domain's operators make: state attestations and message relays. */
const OPERATOR_ABI = parseAbi([
  "function sendL1Message(uint64 domainChainId, address to, bytes data) payable",
  "function submitStateSignature(uint64 domainChainId, uint64 domainBlockNumber, bytes32 newStateRoot, bytes32 domainAnchor, bytes signature)",
  "function relayDomainMessage((uint64 sourceChainId, uint64 destinationChainId, address from, address to, uint256 sourceNonce, bytes32 salt, bytes data) message, bytes32 anchor, bytes32[] proof) returns (bool)",
  "function retryDomainMessage((uint64 sourceChainId, uint64 destinationChainId, address from, address to, uint256 sourceNonce, bytes32 salt, bytes data) message)",
]);

const ABIS = [HUB_ABI, ERC20_ABI, DEMO_L1_BRIDGE_ABI, POOL_ABI, OPERATOR_ABI] as const;

function decode(input: Hex) {
  for (const abi of ABIS) {
    try {
      return decodeFunctionData({ abi, data: input }) as { functionName: string; args?: readonly unknown[] };
    } catch {
      // not this contract's function
    }
  }
  return null;
}

const amount = (wei: bigint) => {
  const [whole, frac = ""] = formatEther(wei).split(".");
  return `${Number(whole).toLocaleString("en-US")}${frac ? `.${frac.slice(0, 2).padEnd(2, "0")}` : ".00"}`;
};

/** The operator of a domain, named after the currency its bank keeps. */
const operatorName = (chainId: bigint | undefined) =>
  chainId === CHAIN_A ? "Domain € operator" : chainId === CHAIN_B ? "Domain $ operator" : "Domain operator";

const isBank = (a: Address) => lower(a) === lower(d.domains.A.bank) || lower(a) === lower(d.domains.B.bank);
const ZERO = "0x0000000000000000000000000000000000000000";
/** A message between two domains: its spoke sealed sender, target and payload, and left both addresses zero. */
const isSealed = (message: { destinationChainId: bigint; from: Address; to: Address }) =>
  (message.destinationChainId === CHAIN_A || message.destinationChainId === CHAIN_B) && lower(message.from) === ZERO && lower(message.to) === ZERO;

/** Short form, for the messages between the two domains: "Domain A". */
const domainShort = (chainId: bigint) => (chainId === CHAIN_A ? "Domain A" : chainId === CHAIN_B ? "Domain B" : `Domain ${chainId}`);

const domainName = (chainId: bigint) => (chainId === CHAIN_A ? "domain A (Bank A)" : chainId === CHAIN_B ? "domain B (Bank B)" : `domain ${chainId}`);

/** Describes a transaction from its public calldata; `name` labels known addresses. */
export function describe(tx: { to: Address | null; input: Hex; value: bigint }, name: (a: Address) => string): Pick<ChainTx, "action" | "detail" | "encrypted"> {
  const call = tx.input && tx.input !== "0x" ? decode(tx.input) : null;
  const token = tx.to && lower(tx.to) === lower(d.tokens.usd) ? "$" : "€";
  const args = (call?.args ?? []) as readonly unknown[];
  switch (call?.functionName) {
    case "sequenceToDomain": {
      const [chainId, rlpTx] = args as [bigint, Hex];
      return {
        action: `Encrypted transaction for ${domainShort(chainId)}`,
        detail: `${(rlpTx.length - 2) / 2} bytes of ciphertext · ${rlpTx.slice(0, 18)}…`,
        encrypted: true,
      };
    }
    case "transfer": {
      const [to, value] = args as [Address, bigint];
      return { action: "Monad Transaction", detail: `Transfer ${amount(value)} ${token} to ${name(to)}`, encrypted: false };
    }
    case "approve": {
      const [spender, value] = args as [Address, bigint];
      return { action: `Approve ${name(spender)} to take ${amount(value)} ${token}`, encrypted: false };
    }
    case "mint": {
      const [to, value] = args as [Address, bigint];
      return { action: `Faucet mints ${amount(value)} ${token} to ${name(to)}`, encrypted: false };
    }
    case "bridgeToDomain": {
      const [recipient, depositToken, value] = args as [Address, Address, bigint];
      const bank = tx.to && lower(tx.to) === lower(d.domains.B.l1Bridge) ? "Bank B" : "Bank A";
      const unit = lower(depositToken) === lower(d.tokens.usd) ? "$" : "€";
      return { action: `Deposit ${amount(value)} ${unit} into ${bank}`, detail: `for domain account ${name(recipient)}`, encrypted: false };
    }
    case "swap": {
      const [amountOut, recipient] = args as [bigint, Address];
      const back = tx.to != null && d.reversePool != null && lower(tx.to) === lower(d.reversePool);
      return { action: `Swap at the liquidity pool: ${amount(amountOut)} ${back ? "€" : "$"} to ${name(recipient)}`, encrypted: false };
    }
    case "submitStateSignature": {
      const [chainId, block] = args as [bigint, bigint];
      return { action: `Attest the state of ${domainName(chainId)} at block ${block}`, encrypted: false };
    }
    case "relayDomainMessage":
    case "retryDomainMessage": {
      const [message] = args as [{ sourceChainId: bigint; destinationChainId: bigint; from: Address; to: Address; data: Hex }];
      const toDomain = message.destinationChainId === CHAIN_A || message.destinationChainId === CHAIN_B;
      const to = toDomain ? domainName(message.destinationChainId) : `contract on Monad (${name(message.to)})`;
      const size = (message.data.length - 2) / 2;
      // A message for another domain is sealed by the source domain's spoke to the destination's
      // viewing key. Messages for Monad stay in the clear: the public contract must read them.
      if (isSealed(message)) {
        return {
          action: `Encrypted message from ${domainShort(message.sourceChainId)} for ${domainShort(message.destinationChainId)}`,
          detail: `${size} bytes of ciphertext, sealed to ${domainShort(message.destinationChainId)}'s viewing key · ${message.data.slice(0, 18)}…`,
          encrypted: true,
        };
      }
      return {
        action: `Message from ${domainName(message.sourceChainId)} for ${to}`,
        detail: `${size} bytes of payload, in the clear · ${message.data.slice(0, 18)}…`,
        encrypted: false,
      };
    }
    case "sendL1Message": {
      const [chainId, , data] = args as [bigint, Address, Hex];
      if (isKeepAlive(data)) return { action: `Keep-alive for ${domainShort(chainId)}`, detail: "So the idle domain's checkpoints stay recent", encrypted: false };
      return { action: `Message for ${domainShort(chainId)}`, detail: `${(data.length - 2) / 2} bytes, in the clear`, encrypted: false };
    }
    case "cancelExpiredLock":
      return { action: `Cancel expired liquidity lock #${args[0] as bigint}`, encrypted: false };
    case undefined:
      if (tx.value > 0n) return { action: `Send ${amount(tx.value)} MON to ${tx.to ? name(tx.to) : "?"}`, encrypted: false };
      return { action: tx.input === "0x" ? "Empty transaction" : `Call ${tx.input.slice(0, 10)} on ${tx.to ? name(tx.to) : "?"}`, encrypted: false };
    default:
      // the operator's relaying: state roots, message proofs - routine protocol traffic
      return { action: `${call?.functionName} on ${tx.to ? name(tx.to) : "?"}`, encrypted: false };
  }
}

/**
 * The domain an operator acted for, read from the call: the domain it sequenced to,
 * attested, or relayed a message from. Undefined for calls that name no domain.
 */
function operatorDomain(input: Hex): bigint | undefined {
  const call = input && input !== "0x" ? decode(input) : null;
  const args = (call?.args ?? []) as readonly unknown[];
  switch (call?.functionName) {
    case "sequenceToDomain":
    case "submitStateSignature":
      return args[0] as bigint;
    case "relayDomainMessage":
    case "retryDomainMessage":
      return (args[0] as { sourceChainId: bigint }).sourceChainId;
    default:
      return undefined;
  }
}

const OPERATOR_ONLY = new Set(["submitStateSignature", "relayDomainMessage", "retryDomainMessage"]);

/**
 * "Domain € operator" / "Domain $ operator" when an operator sent the transaction, or
 * "Faucet" for the test funds the same account hands out (demo € mints and MON drips).
 */
export function senderName(tx: { from: Address; input: Hex }): string | undefined {
  const call = tx.input && tx.input !== "0x" ? decode(tx.input) : null;
  if (lower(tx.from) === lower(d.bankOperator) && (call == null || call.functionName === "mint")) return "Faucet";
  // The operator's encrypted transactions other than message batches are KYC registrations.
  if (lower(tx.from) === lower(d.bankOperator) && call?.functionName === "sequenceToDomain") return "KYC authority";
  if (call?.functionName === "sendL1Message" && isKeepAlive((call.args as readonly unknown[])[2] as Hex)) return "Operators";
  const byOperator = lower(tx.from) === lower(d.bankOperator) || (call != null && OPERATOR_ONLY.has(call.functionName));
  return byOperator ? operatorName(operatorDomain(tx.input)) : undefined;
}

/**
 * Why a transaction was sent. Public calls explain themselves; for encrypted ones the sender
 * tells: the operator sequences only KYC registrations, and the banks' messages to each other
 * are the KYC inquiry (Bank A, the payer) and the reply (Bank B). A company's own encrypted
 * transactions are known to the browser that sent them.
 */
export function purposeOf(tx: { hash: Hex; from: Address; to: Address | null; input: Hex; value: bigint }): Pick<ChainTx, "purpose" | "purposeFromBrowser"> {
  const call = tx.input && tx.input !== "0x" ? decode(tx.input) : null;
  const args = (call?.args ?? []) as readonly unknown[];
  const byOperator = lower(tx.from) === lower(d.bankOperator);
  switch (call?.functionName) {
    case "sequenceToDomain": {
      if (byOperator) return { purpose: "KYC registration" };
      const known = recordedPurpose(tx.hash);
      return known ? { purpose: known, purposeFromBrowser: true } : { purpose: "Private bank transaction" };
    }
    case "mint":
      return { purpose: "Test funds" };
    case "transfer":
      return { purpose: "Public payment" };
    case "approve": {
      const [spender] = args as [Address];
      if (isPool(spender)) return { purpose: `Allow the pool to take ${lower(spender) === lower(d.pool) ? "€" : "$"} for a swap` };
      if (lower(spender) === lower(d.domains.A.l1Bridge) || lower(spender) === lower(d.domains.B.l1Bridge)) return { purpose: "Allow the bridge to take the deposit" };
      return { purpose: "Allowance" };
    }
    case "bridgeToDomain":
      return { purpose: "Deposit into a bank" };
    case "swap":
      return { purpose: tx.to != null && d.reversePool != null && lower(tx.to) === lower(d.reversePool) ? "Currency swap $ → €" : "Currency swap € → $" };
    case "submitStateSignature":
      return { purpose: "State attestation, so the bank's messages can be proven" };
    case "relayDomainMessage":
    case "retryDomainMessage": {
      const [message] = args as [{ sourceChainId: bigint; destinationChainId: bigint; from: Address; to: Address; data: Hex }];
      const retry = call.functionName === "retryDomainMessage" ? " (retry)" : "";
      if (isSealed(message)) {
        // Both banks have the same address on their domains: the source domain tells them apart.
        return { purpose: (message.sourceChainId === CHAIN_A ? "KYC inquiry" : "KYC reply") + retry };
      }
      if (isPool(message.to) && isBank(message.from)) return { purpose: `Liquidity lock request${retry}` };
      if (lower(message.from) === lower(d.domains.A.domainBridge) || lower(message.from) === lower(d.domains.B.domainBridge)) {
        try {
          const [recipient] = decodeAbiParameters([{ type: "address" }], message.data);
          if (isPool(recipient)) return { purpose: `Payment to the pool, settles the lock${retry}` };
        } catch {
          // not a token payload
        }
        return { purpose: `Withdrawal to Monad${retry}` };
      }
      return { purpose: `Cross-domain message${retry}` };
    }
    case "sendL1Message":
      return { purpose: isKeepAlive(args[2] as Hex) ? "State settlement" : "Message into a domain" };
    case "cancelExpiredLock":
      return { purpose: "Release an expired lock" };
    case undefined:
      if (byOperator && tx.value > 0n) return { purpose: "Test funds (MON for gas)" };
      return { purpose: tx.value > 0n ? "MON transfer" : "-" };
    default:
      return { purpose: "-" };
  }
}

/** A party's name in the From and To columns: the pool without its direction. */
export const partyName = (name: string) => (name.startsWith("Liquidity pool") ? "Liquidity pool" : name);

/** A payload's text in the tables: the pool named without its direction, as in From and To. */
export const plainPool = (text: string) => text.replace(/Liquidity pool [€$] → [€$]/g, "Liquidity pool");

export function contractName(address: Address): string | null {
  return CONTRACT_NAMES[lower(address)] ?? null;
}

/** Monad's RPC caps eth_getLogs ranges; stay under it. */
const LOG_RANGE = 100n;

/** Hashes of transactions that touched the demo's contracts in [from, to]. */
async function demoTxHashes(from: bigint, to: bigint): Promise<{ hash: Hex; block: bigint }[]> {
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= to; start += LOG_RANGE) ranges.push([start, start + LOG_RANGE - 1n < to ? start + LOG_RANGE - 1n : to]);
  const logs = (await Promise.all(ranges.map(([fromBlock, toBlock]) => l1.getLogs({ address: WATCHED, fromBlock, toBlock })))).flat();
  const seen = new Map<Hex, bigint>();
  for (const log of logs) if (log.transactionHash && log.blockNumber != null) seen.set(log.transactionHash, log.blockNumber);
  return [...seen].map(([hash, block]) => ({ hash, block }));
}

/**
 * Loads the demo's transactions in [from, to]: finds them by their events, then reads each
 * transaction (sender, calldata) and its block's time.
 */
export async function loadChainTxs(from: bigint, to: bigint, name: (a: Address) => string, limit = 150): Promise<ChainTx[]> {
  if (to < from) return [];
  // The newest first, at most `limit`: each one is a read of its own.
  const found = (await demoTxHashes(from, to)).sort((x, y) => (x.block > y.block ? -1 : x.block < y.block ? 1 : 0)).slice(0, limit);
  const blocks = [...new Set(found.map((f) => f.block))];
  const [txs, times] = await Promise.all([
    Promise.all(found.map((f) => l1.getTransaction({ hash: f.hash }))),
    Promise.all(blocks.map((n) => l1.getBlock({ blockNumber: n }).then((b) => [n, Number(b.timestamp)] as const))),
  ]);
  const timeOf = new Map(times);
  return txs.map((tx) => ({
    hash: tx.hash,
    block: tx.blockNumber ?? 0n,
    time: timeOf.get(tx.blockNumber ?? 0n) ?? 0,
    from: tx.from,
    to: tx.to ?? null,
    input: tx.input,
    ...describe({ to: tx.to ?? null, input: tx.input, value: tx.value }, name),
    sender: senderName(tx),
    ...purposeOf({ hash: tx.hash, from: tx.from, to: tx.to ?? null, input: tx.input, value: tx.value }),
    category: categoryOf(tx),
  }));
}
