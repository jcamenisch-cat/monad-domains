import { decodeAbiParameters, decodeFunctionData, formatEther, parseAbi, parseEventLogs, type Address, type Hex, type Log } from "viem";
import { l1 } from "../lib/chain";
import { HUB_ABI } from "../lib/demo-abi";
import { CHAIN_A, CHAIN_B, deployment, isPool } from "../lib/deployment";
import { isKeepAlive } from "../lib/keepalive";
import { purposeOf, senderName } from "./chainTxs";

/**
 * What the Hub contract on Monad sees: one row per Hub event. The encrypted transactions it
 * sequences into the domains, and the MPS protocol messages it carries - executed on Monad
 * (from a domain), forwarded between the domains, or recorded for delivery into a domain -
 * plus the operators' state attestations.
 */
export interface HubRow {
  /** Unique per row: transaction hash and log index. */
  id: string;
  hash: Hex;
  block: bigint;
  /** Unix seconds. */
  time: number;
  /** "TX": an encrypted transaction an account sequenced; "Protocol": an MPS protocol message or attestation. */
  type: "TX" | "Protocol";
  sender: string;
  senderAddress?: Address;
  /** Where the sender is ("Monad", "Domain A"). */
  origin?: string;
  recipient: string;
  recipientAddress?: Address;
  /** Where the recipient is. */
  destination?: string;
  action: string;
  detail?: string;
  encrypted: boolean;
  purpose: string;
  purposeFromBrowser?: boolean;
  /** Routine protocol housekeeping: state attestations, closing a message batch. */
  routine: boolean;
}

const d = deployment;
const lower = (a: string) => a.toLowerCase();
const same = (a: string | undefined, b: string | undefined) => a != null && b != null && lower(a) === lower(b);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const amount = (wei: bigint) => {
  const [whole, frac = ""] = formatEther(wei).split(".");
  return `${Number(whole).toLocaleString("en-US")}.${frac.slice(0, 2).padEnd(2, "0")}`;
};

const domainOf = (chainId: bigint): "A" | "B" | undefined => (chainId === CHAIN_A ? "A" : chainId === CHAIN_B ? "B" : undefined);
const chainLabel = (chainId: bigint) => (domainOf(chainId) ? `Domain ${domainOf(chainId)}` : "Monad");

/** A contract inside a domain, by name: both banks have the same address on their domains. */
function domainContract(zone: "A" | "B", address: Address): string | undefined {
  if (same(address, d.domains[zone].bank)) return `Bank ${zone}`;
  if (same(address, d.domains[zone].domainBridge)) return `Minter ${zone}`;
  if (same(address, d.domains[zone].spoke)) return "Spoke";
  return undefined;
}

const HUB_EVENTS = HUB_ABI;
const RELAY_ABI = parseAbi([
  "function relayDomainMessage((uint64 sourceChainId, uint64 destinationChainId, address from, address to, uint256 sourceNonce, bytes32 salt, bytes data) message, bytes32 anchor, bytes32[] proof) returns (bool)",
  "function retryDomainMessage((uint64 sourceChainId, uint64 destinationChainId, address from, address to, uint256 sourceNonce, bytes32 salt, bytes data) message)",
]);
type DomainMessage = { sourceChainId: bigint; destinationChainId: bigint; from: Address; to: Address; sourceNonce: bigint; salt: Hex; data: Hex };

function relayedMessage(input: Hex): DomainMessage | undefined {
  try {
    const call = decodeFunctionData({ abi: RELAY_ABI, data: input });
    return (call.args as unknown as [DomainMessage])[0];
  } catch {
    return undefined;
  }
}

const bytes = (data: Hex) => (data.length - 2) / 2;

/** A domain's message the Hub executes on Monad: the lock request to the pool, or a payment/withdrawal to a bridge. */
function describeToMonad(message: DomainMessage, name: (a: Address) => string): Pick<HubRow, "action" | "detail" | "purpose"> {
  const zone = domainOf(message.sourceChainId);
  const clear = `${bytes(message.data)} bytes, in the clear`;
  if (isPool(message.to)) {
    try {
      const [, requestId, amountOut, recipient] = decodeAbiParameters(
        [{ type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "bool" }],
        message.data,
      );
      const unitOut = same(message.to, d.reversePool) ? "€" : "$";
      return { action: `Lock request for order #${requestId}: ${amount(amountOut)} ${unitOut} for ${name(recipient)}`, detail: clear, purpose: "Liquidity lock request" };
    } catch {
      // not a lock request
    }
  }
  if (zone && same(message.to, d.domains[zone].l1Bridge)) {
    try {
      const withMemo = bytes(message.data) === 128;
      const decoded = withMemo
        ? decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }], message.data)
        : decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], message.data);
      const [payee, token, value] = decoded;
      const unit = same(token, d.tokens.usd) ? "$" : "€";
      const toPool = isPool(payee);
      return {
        action: `${toPool ? "Pay" : "Withdraw"} ${amount(value)} ${unit} to ${name(payee)}`,
        detail: `${clear}${withMemo && toPool ? ` · lock #${BigInt(decoded[3] as Hex)}` : ""}`,
        purpose: toPool ? "Payment to the pool, settles the lock" : "Withdrawal to Monad",
      };
    } catch {
      // not a token payload
    }
  }
  return { action: `Message for ${name(message.to)}`, detail: clear, purpose: "Message to Monad" };
}

/** A message the Hub records for delivery into a domain: deposits, settlements, the pool's answers. */
function describeIntoDomain(from: Address, data: Hex, dest: "A" | "B", events: { eventName: string }[], name: (a: Address) => string): Pick<HubRow, "action" | "detail" | "purpose"> {
  const clear = `${bytes(data)} bytes, in the clear`;
  if (same(from, d.hub)) {
    try {
      const [keyChainId] = decodeAbiParameters([{ type: "uint64" }, { type: "bytes32" }], data);
      return { action: `Viewing key of ${chainLabel(keyChainId)} for the spoke`, detail: clear, purpose: `Lets Domain ${dest}'s spoke seal messages to ${chainLabel(keyChainId)}` };
    } catch {
      // not a viewing key
    }
  }
  if (isPool(from)) {
    try {
      const [kind] = decodeAbiParameters([{ type: "uint8" }], data);
      if (kind === 4) {
        const [, requestId, lockId, amountIn] = decodeAbiParameters([{ type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], data);
        return { action: `Quote for order #${requestId}: lock #${lockId}, pay ${amount(amountIn)} ${same(from, d.reversePool) ? "$" : "€"}`, detail: clear, purpose: "The pool's quote" };
      }
      if (kind === 5) {
        const [, requestId] = decodeAbiParameters([{ type: "uint8" }, { type: "uint256" }], data);
        return { action: `No liquidity for order #${requestId}`, detail: clear, purpose: "The pool cannot lock" };
      }
    } catch {
      // not a pool answer
    }
  }
  if (same(from, d.domains.A.l1Bridge) || same(from, d.domains.B.l1Bridge)) {
    try {
      const [payee, token, value] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], data);
      const unit = same(token, d.tokens.usd) ? "$" : "€";
      // The pool's settlement and refunds reach the domains as bridge deposits too.
      const settled = events.some((e) => e.eventName === "LockSettled");
      const refunded = events.some((e) => e.eventName === "LockRefunded");
      return {
        action: `Credit ${amount(value)} ${unit} to ${name(payee)} at Bank ${dest}`,
        detail: clear,
        purpose: settled ? "Settlement: $ to the recipient" : refunded ? "Refund to the payer" : "Deposit",
      };
    } catch {
      // not a token payload
    }
  }
  return { action: `Message for Domain ${dest}`, detail: clear, purpose: "Message into a domain" };
}

const LOG_RANGE = 100n;
const POOL_EVENTS = parseAbi([
  "event LockSettled(uint256 indexed lockId, address indexed recipientOnDest, uint256 amountOut)",
  "event LockRefunded(uint256 indexed lockId, address indexed refundTo, uint256 amountIn)",
]);

/** The Hub's events in blocks [from, to], newest first: transactions up to `limit`. */
export async function loadHubRows(from: bigint, to: bigint, name: (a: Address) => string, limit = 100): Promise<HubRow[]> {
  if (to < from) return [];
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= to; start += LOG_RANGE) ranges.push([start, start + LOG_RANGE - 1n < to ? start + LOG_RANGE - 1n : to]);
  // The Hub's events, plus the pool's settlement events (to tell a settlement from a deposit).
  const logs = (await Promise.all(ranges.map(([fromBlock, toBlock]) => l1.getLogs({ address: [d.hub, d.pool, ...(d.reversePool ? [d.reversePool] : [])], fromBlock, toBlock })))).flat();
  const byTx = new Map<Hex, Log[]>();
  for (const log of logs) if (log.transactionHash) byTx.set(log.transactionHash, [...(byTx.get(log.transactionHash) ?? []), log]);
  const found = [...byTx]
    .filter(([, txLogs]) => txLogs.some((l) => same(l.address, d.hub)))
    .sort(([, a], [, b]) => (a[0]!.blockNumber! > b[0]!.blockNumber! ? -1 : 1))
    .slice(0, limit);
  const blocks = [...new Set(found.map(([, l]) => l[0]!.blockNumber!))];
  const [txs, times] = await Promise.all([
    Promise.all(found.map(([hash]) => l1.getTransaction({ hash }))),
    Promise.all(blocks.map((n) => l1.getBlock({ blockNumber: n }).then((b) => [n, Number(b.timestamp)] as const))),
  ]);
  return hubRows(found, txs, new Map(times), name);
}

/** What a transaction must carry for its Hub rows. */
export type HubTx = { from: Address; to: Address | null; input: Hex; value: bigint };

/**
 * The rows of the Hub's events: `found` holds each transaction's logs (the Hub's and the
 * pools'), `txs` the transactions in the same order, `timeOf` the block timestamps.
 */
export function hubRows(found: [Hex, Log[]][], txs: HubTx[], timeOf: Map<bigint, number>, name: (a: Address) => string): HubRow[] {
  return found.flatMap(([hash, txLogs], i) => {
    const tx = txs[i]!;
    const block = txLogs[0]!.blockNumber!;
    const base = { hash, block, time: timeOf.get(block) ?? 0 };
    const hubEvents = parseEventLogs({ abi: HUB_EVENTS, logs: txLogs.filter((l) => same(l.address, d.hub)) });
    const poolEvents = parseEventLogs({ abi: POOL_EVENTS, logs: txLogs.filter((l) => isPool(l.address)) });
    const message = relayedMessage(tx.input);
    // Newest first: what a transaction hands on into a domain comes above what caused it.
    const rows: HubRow[] = [];
    const caused: HubRow[] = [];
    for (const ev of hubEvents) {
      const id = `${hash}:${ev.logIndex}`;
      switch (ev.eventName) {
        case "DomainTransactionSequenced": {
          const zone = domainOf(ev.args.domainChainId);
          const sender = senderName(tx) ?? name(tx.from);
          const why = purposeOf({ hash, from: tx.from, to: tx.to ?? null, input: tx.input, value: tx.value });
          rows.push({
            ...base, id, type: "TX",
            sender, senderAddress: tx.from, origin: "EOA",
            recipient: zone ? `Domain ${zone}` : chainLabel(ev.args.domainChainId),
            action: `Encrypted transaction for Domain ${zone ?? ev.args.domainChainId}`,
            detail: `${bytes(ev.args.rlpTx)} bytes of ciphertext · ${ev.args.rlpTx.slice(0, 18)}…`,
            encrypted: true,
            ...why,
            routine: false,
          });
          break;
        }
        case "DomainStateUpdated": {
          const zone = domainOf(ev.args.domainChainId);
          rows.push({
            ...base, id, type: "Protocol",
            sender: senderName(tx) ?? name(tx.from), senderAddress: tx.from, origin: "EOA",
            recipient: "Hub", recipientAddress: d.hub, destination: "Monad",
            action: `State of Domain ${zone ?? ev.args.domainChainId} at block ${ev.args.domainBlockNumber} attested`,
            detail: `block hash ${ev.args.newBlockHash.slice(0, 18)}… · message anchor ${ev.args.domainAnchor.slice(0, 10)}…`,
            encrypted: false,
            purpose: "State attestation, so the bank's messages can be proven",
            routine: true,
          });
          break;
        }
        case "DomainMessageRelayed": {
          // A domain's message executed on Monad (the operators relayed and proved it).
          if (!message) break;
          const zone = domainOf(message.sourceChainId);
          const what = describeToMonad(message, name);
          rows.push({
            ...base, id, type: "Protocol",
            sender: (zone && domainContract(zone, message.from)) ?? short(message.from), senderAddress: message.from, origin: chainLabel(message.sourceChainId),
            recipient: name(message.to), recipientAddress: message.to, destination: "Monad",
            ...what,
            action: `${what.action}${ev.args.success ? "" : " - failed, retryable"}`,
            encrypted: false,
            routine: false,
          });
          break;
        }
        case "L1MessageRecorded": {
          const dest = domainOf(ev.args.domainChainId);
          if (!dest) break;
          if (isKeepAlive(ev.args.data)) {
            caused.push({
              ...base, id, type: "Protocol",
              sender: "Operators", senderAddress: ev.args.from, origin: "Monad",
              recipient: `Domain ${dest}`, destination: `Domain ${dest}`,
              action: `Keep-alive for Domain ${dest}`,
              detail: "An idle domain gets one now and then, so its checkpoints stay recent",
              encrypted: false,
              purpose: "State settlement",
              routine: true,
            });
            break;
          }
          const what = describeIntoDomain(ev.args.from, ev.args.data, dest, poolEvents, name);
          caused.push({
            ...base, id, type: "Protocol",
            sender: name(ev.args.from), senderAddress: ev.args.from, origin: "Monad",
            recipient: domainContract(dest, ev.args.to) ?? short(ev.args.to), recipientAddress: ev.args.to, destination: `Domain ${dest}`,
            ...what,
            encrypted: false,
            routine: false,
          });
          break;
        }
        case "EncryptedMessageRecorded": {
          // A domain's message the Hub forwards to another domain. The source spoke sealed sender,
          // target and payload to the destination's viewing key: the Hub sees only the two domains.
          const source = domainOf(ev.args.sourceChainId);
          const dest = domainOf(ev.args.domainChainId);
          rows.push({
            ...base, id, type: "Protocol",
            // sealed: the Hub knows only the two domains, not who sent it to whom
            sender: "Encrypted", origin: chainLabel(ev.args.sourceChainId),
            recipient: "Encrypted", destination: chainLabel(ev.args.domainChainId),
            action: `Encrypted message from ${chainLabel(ev.args.sourceChainId)} for ${chainLabel(ev.args.domainChainId)}`,
            detail: `${bytes(ev.args.ciphertext)} bytes of ciphertext, sealed to ${chainLabel(ev.args.domainChainId)}'s viewing key · ${ev.args.ciphertext.slice(0, 18)}…`,
            encrypted: true,
            purpose: source === "A" ? "KYC inquiry" : "KYC reply",
            routine: false,
          });
          break;
        }
      }
    }
    return [...caused, ...rows];
  });
}
