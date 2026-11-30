import { decodeAbiParameters, formatEther, parseAbi, parseEventLogs, zeroAddress, type Address, type Hex, type Log, type PublicClient } from "viem";
import { domainA, domainB } from "../lib/chain";
import { DEMO_DOMAIN_BRIDGE_ABI, ERC20_ABI, L2_BANK_ABI, SPOKE_EVENTS_ABI } from "../lib/demo-abi";
import { CHAIN_A, CHAIN_B, deployment, isPool } from "../lib/deployment";
import { KEEP_ALIVE_TO } from "../lib/keepalive";

/**
 * Transactions inside one domain, as the bank and the domain's node see them: decrypted and
 * executed. Found by the events of the demo's contracts on the domain (bank, bridge, spoke,
 * ledger) and described from those events.
 */
export type Zone = "A" | "B";

export interface DomainTx {
  /** Unique per row: the transaction hash, plus the message index for an outgoing message. */
  id: string;
  hash: Hex;
  block: bigint;
  /** Unix seconds. */
  time: number;
  /** Who sent it: a company, the domain's operator, or the protocol delivering a message. */
  sender: string;
  /** Full sender address, when known. */
  from?: Address;
  /** The contract called, named, when known. */
  to?: string;
  toAddress?: Address;
  /** Why it was sent, in the demo's terms (as the Monad feed's explanation column). */
  purpose: string;
  action: string;
  detail?: string;
  /**
   * "TX": a transaction someone signed and sequenced; "Protocol": a message the protocol
   * delivered from Monad or the other domain (sent by the system relayer).
   */
  type: "TX" | "Protocol";
  /** For a protocol delivery: where the message comes from ("Monad", "Domain B"). */
  origin?: string;
  /** For an outgoing message: where it goes ("Monad", "Domain B"). */
  destination?: string;
  /** Routine protocol housekeeping (closing a message batch). */
  routine: boolean;
}

/** The spoke's system relayer: the sender of every protocol delivery (`DomainSpoke.SYSTEM_RELAYER`). */
const SYSTEM_RELAYER = "0x6f49a8F621353f12378d0046E7d7e4b9B249DC9e";
const EXTRA_EVENTS = parseAbi([
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
  "event DomainMessagesFinalized(bytes32 indexed anchor, bytes32[] messageHashes)",
  "event ViewingKeySet(uint64 indexed domainChainId, bytes32 viewingKey)",
]);
const EVENTS = [...L2_BANK_ABI, ...DEMO_DOMAIN_BRIDGE_ABI, ...ERC20_ABI, ...SPOKE_EVENTS_ABI, ...EXTRA_EVENTS];

const d = deployment;
const lower = (a: string) => a.toLowerCase();
const same = (a: string | undefined, b: string | undefined) => a != null && b != null && lower(a) === lower(b);

export const ZONES: Record<Zone, { chainId: bigint; client: PublicClient; unit: string; peer: Zone; peerUnit: string; l1Token: Address }> = {
  A: { chainId: CHAIN_A, client: domainA, unit: "€", peer: "B", peerUnit: "$", l1Token: d.tokens.eur },
  B: { chainId: CHAIN_B, client: domainB, unit: "$", peer: "A", peerUnit: "€", l1Token: d.tokens.usd },
};

const amount = (wei: bigint) => {
  const [whole, frac = ""] = formatEther(wei).split(".");
  return `${Number(whole).toLocaleString("en-US")}.${frac.slice(0, 2).padEnd(2, "0")}`;
};

/** The domain's wrapped ledger (deployed by the first deposit); cached once it exists. */
const ledgers: Partial<Record<Zone, Address>> = {};
async function ledgerOf(zone: Zone): Promise<Address | undefined> {
  if (ledgers[zone]) return ledgers[zone];
  const { client, l1Token } = ZONES[zone];
  const ledger = await client
    .readContract({ address: d.domains[zone].domainBridge, abi: DEMO_DOMAIN_BRIDGE_ABI, functionName: "bridgedTokens", args: [l1Token] })
    .catch(() => zeroAddress);
  if (ledger !== zeroAddress) ledgers[zone] = ledger;
  return ledgers[zone];
}

/** Names the domain's own contracts; `name` names everything else (companies, Monad contracts). */
export function domainNamer(zone: Zone, name: (a: Address) => string) {
  const z = d.domains[zone];
  return (a: Address): string => {
    if (same(a, z.bank)) return `Bank ${zone}`;
    if (same(a, z.domainBridge)) return `Minter ${zone}`;
    if (same(a, z.spoke)) return "Spoke";
    if (same(a, ledgers[zone])) return `${ZONES[zone].unit} ledger`;
    if (same(a, SYSTEM_RELAYER)) return "Protocol";
    return name(a);
  };
}

type Parsed = ReturnType<typeof parseEventLogs<typeof EVENTS>>[number];

/** One line (and a detail line) for a transaction, from the events it emitted. */
function describe(zone: Zone, events: Parsed[], name: (a: Address) => string): Pick<DomainTx, "action" | "detail" | "routine"> {
  const { unit, peer, peerUnit } = ZONES[zone];
  const z = d.domains[zone];
  const ev = <N extends Parsed["eventName"]>(n: N) => events.find((e) => e.eventName === n) as Extract<Parsed, { eventName: N }> | undefined;
  const refund = ev("RequestRefunded");
  const refunded = refund ? `Refunds ${amount(refund.args.amountIn)} ${unit} to ${name(refund.args.user)}` : undefined;

  const requested = ev("TransferRequested");
  if (requested) {
    const { requestId, recipient, amountOut, amountIn } = requested.args;
    return {
      action: `Payment order #${requestId}: ${amount(amountOut)} ${peerUnit} to ${name(recipient)} at Bank ${peer}`,
      detail: `${amount(amountIn)} ${unit} taken into custody · KYC inquiry to Bank ${peer}, encrypted`,
      routine: false,
    };
  }
  const answered = ev("InquiryAnswered");
  if (answered) {
    const { requestId, recipient, amountOut, approved } = answered.args;
    return {
      action: `KYC check for order #${requestId}: may ${name(recipient)} receive ${amount(amountOut)} ${unit}?`,
      detail: `${approved ? "Approved" : "Denied"} · reply to Bank ${peer}, encrypted`,
      routine: false,
    };
  }
  const reply = ev("ReplyReceived");
  if (reply) {
    const { requestId, approved } = reply.args;
    const lock = ev("LockRequested");
    return {
      action: `KYC reply for order #${requestId}: ${approved ? "approved" : "denied"}`,
      detail: lock ? `Asks the liquidity pool on Monad to lock ${amount(lock.args.amountOut)} ${peerUnit}` : refunded,
      routine: false,
    };
  }
  const paid = ev("PaymentExecuted");
  if (paid) {
    const { requestId, amountIn, lockId } = paid.args;
    return {
      action: `Pays the liquidity pool ${amount(amountIn)} ${unit} for order #${requestId}`,
      detail: `On the pool's quote · lock #${lockId} · withdrawn to Monad`,
      routine: false,
    };
  }
  const lockFailed = ev("LockFailed");
  if (lockFailed) return { action: `The pool could not lock for order #${lockFailed.args.requestId}`, detail: refunded, routine: false };
  if (refund) return { action: refunded!, routine: false };

  const tier = ev("KycTierSet");
  if (tier) {
    const limit = ev("ReceiveAllowanceSet");
    return {
      action: `KYC registration: ${name(tier.args.user)} in tier ${tier.args.tier}`,
      detail: limit ? `Daily limit ${amount(limit.args.limit)} ${unit}` : undefined,
      routine: false,
    };
  }
  const tierLimit = ev("TierLimitSet");
  if (tierLimit) return { action: `KYC tier ${tierLimit.args.tier}: daily limit ${amount(tierLimit.args.limit)} ${unit}`, routine: false };
  const allowance = ev("ReceiveAllowanceSet");
  if (allowance) return { action: `Daily limit of ${name(allowance.args.user)}: ${amount(allowance.args.limit)} ${unit}`, routine: false };
  const peerSet = ev("PeerRegistered");
  if (peerSet) return { action: `Peer bank registered: Bank ${peer}`, detail: "the messages to it are sealed to its domain's viewing key", routine: false };

  const deposit = ev("DepositFinalized");
  if (deposit) {
    return { action: `Deposit credited: ${amount(deposit.args.amount)} ${unit} to ${name(deposit.args.recipient)}`, detail: `Locked at Bridge ${zone} on Monad`, routine: false };
  }
  const withdrawal = ev("WithdrawalInitiated");
  if (withdrawal) {
    return {
      action: `Withdraw ${amount(withdrawal.args.amount)} ${unit} to ${name(withdrawal.args.recipient)} on Monad`,
      detail: `Burned at Bank ${zone} · Bridge ${zone} pays out once relayed`,
      routine: false,
    };
  }
  const approval = ev("Approval");
  if (approval) {
    const toBank = same(approval.args.spender, z.bank);
    return { action: toBank ? `Mandate: Bank ${zone} may debit ${amount(approval.args.value)} ${unit}` : `Allow ${name(approval.args.spender)} ${amount(approval.args.value)} ${unit}`, routine: false };
  }
  const transfer = ev("Transfer");
  if (transfer) {
    return { action: `Transfer ${amount(transfer.args.value)} ${unit} to ${name(transfer.args.to)}`, detail: `From ${name(transfer.args.from)}`, routine: false };
  }
  const finalized = ev("DomainMessagesFinalized");
  if (finalized) {
    const n = finalized.args.messageHashes.length;
    return { action: `Close the batch of ${n} outgoing message${n === 1 ? "" : "s"}`, detail: "So the operators can attest it on Monad", routine: true };
  }
  const viewingKey = ev("ViewingKeySet");
  if (viewingKey) {
    const of = viewingKey.args.domainChainId === CHAIN_A ? "Domain A" : viewingKey.args.domainChainId === CHAIN_B ? "Domain B" : `domain ${viewingKey.args.domainChainId}`;
    return { action: `Viewing key of ${of} stored in the spoke`, detail: `The spoke seals messages for ${of} to it`, routine: false };
  }
  const relayed = ev("L1MessageRelayed");
  if (relayed && same(relayed.args.to, KEEP_ALIVE_TO)) {
    return { action: "Keep-alive delivered", detail: "So the idle domain's checkpoints stay recent", routine: true };
  }
  if (relayed) return { action: `Message delivered to ${name(relayed.args.to)}${relayed.args.success ? "" : " - failed"}`, routine: false };
  return { action: "Contract call", routine: false };
}

/** Why it was sent, from its main event. */
function purposeOf(zone: Zone, events: Parsed[]): string {
  const has = (n: Parsed["eventName"]) => events.some((e) => e.eventName === n);
  if (has("TransferRequested")) return zone === "A" ? "Payment order € → $" : "Payment order $ → €";
  if (has("InquiryAnswered")) return "KYC check";
  if (has("ReplyReceived")) return "KYC reply";
  if (has("PaymentExecuted")) return "Payment to the pool";
  if (has("LockFailed")) return "Refund: no liquidity";
  if (has("RequestRefunded")) return "Refund";
  if (has("KycTierSet")) return "KYC registration";
  if (has("TierLimitSet") || has("ReceiveAllowanceSet") || has("PeerRegistered")) return "Bank setup";
  if (has("DepositFinalized")) return "Deposit";
  if (has("WithdrawalInitiated")) return "Withdrawal to Monad";
  if (has("Approval")) return "Payment mandate";
  if (has("Transfer")) return "Private payment";
  if (has("DomainMessagesFinalized")) return "Close the message batch";
  if (has("ViewingKeySet")) return "Domain setup";
  const keepAlive = events.find((e) => e.eventName === "L1MessageRelayed") as Extract<Parsed, { eventName: "L1MessageRelayed" }> | undefined;
  if (keepAlive && same(keepAlive.args.to, KEEP_ALIVE_TO)) return "State settlement";
  if (has("L1MessageRelayed")) return "Message delivery";
  return "-";
}

/**
 * Who sent it, in the page's terms. For a protocol delivery that is the message's real
 * sender: the bank on the other domain, or the contract on Monad (bridge, liquidity pool).
 */
function senderOf(zone: Zone, from: Address | undefined, events: Parsed[], name: (a: Address) => string, monadName: (a: Address) => string): string {
  // KYC registrations come from the KYC authority; everything else names its real sender.
  if (events.some((e) => e.eventName === "KycTierSet")) return "KYC authority";
  if (!from) return "?";
  if (same(from, SYSTEM_RELAYER)) {
    const relayed = events.find((e) => e.eventName === "L1MessageRelayed") as Extract<Parsed, { eventName: "L1MessageRelayed" }> | undefined;
    if (!relayed) return "Protocol";
    if (same(relayed.args.to, KEEP_ALIVE_TO)) return "Operators";
    const { sourceChainId, from: origin } = relayed.args;
    for (const other of ["A", "B"] as const) {
      if (sourceChainId !== ZONES[other].chainId) continue;
      // Both banks have the same address on their domains: the source domain names it.
      if (same(origin, d.domains[other].bank)) return `Bank ${other}`;
      if (same(origin, d.domains[other].domainBridge)) return `Minter ${other}`;
      return `${monadName(origin)} on Domain ${other}`;
    }
    return monadName(origin);
  }
  if (same(from, d.bankOperator)) return `Domain ${ZONES[zone].unit} operator`;
  return name(from);
}

const LOG_RANGE = 100n;

/** `MessageLib.DomainMessage`, as the spoke records it in `DomainMessageRecorded`. */
const DOMAIN_MESSAGE = [
  {
    type: "tuple",
    components: [
      { name: "sourceChainId", type: "uint64" },
      { name: "destinationChainId", type: "uint64" },
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "sourceNonce", type: "uint256" },
      { name: "salt", type: "bytes32" },
      { name: "data", type: "bytes" },
    ],
  },
] as const;

const chainName = (chainId: bigint) => (chainId === CHAIN_A ? "Domain A" : chainId === CHAIN_B ? "Domain B" : "Monad");

/**
 * The messages a transaction sends out of the domain, one row each: to the other bank (the
 * KYC inquiry or reply, encrypted), or to Monad (the lock request to the pool, a withdrawal
 * to the bridge). Described from the transaction's events: the spoke records the
 * bank-to-bank ones as ciphertext sealed to the other domain's viewing key.
 */
function outgoingMessages(zone: Zone, tx: Omit<DomainTx, "id" | "sender" | "from" | "to" | "toAddress" | "purpose" | "action" | "detail" | "type" | "origin" | "destination">, events: Parsed[], named: (a: Address) => string, monadName: (a: Address) => string): DomainTx[] {
  const { unit, peerUnit } = ZONES[zone];
  const ev = <N extends Parsed["eventName"]>(n: N) => events.find((e) => e.eventName === n) as Extract<Parsed, { eventName: N }> | undefined;
  const rows: DomainTx[] = [];
  for (const [i, recorded] of events.filter((e) => e.eventName === "DomainMessageRecorded").entries()) {
    let message;
    try {
      [message] = decodeAbiParameters(DOMAIN_MESSAGE, (recorded as Extract<Parsed, { eventName: "DomainMessageRecorded" }>).args.message);
    } catch {
      continue;
    }
    const destination = chainName(message.destinationChainId);
    const toOtherDomain = message.destinationChainId === CHAIN_A || message.destinationChainId === CHAIN_B;
    const other = message.destinationChainId === CHAIN_A ? "A" : "B";
    // A message for the other domain is sealed: its envelope names neither sender nor target
    // (both zero). Only the banks message each other, so inside the domain they are known.
    const to = toOtherDomain ? `Bank ${other}` : monadName(message.to);
    const fromAddress = toOtherDomain ? d.domains[zone].bank : message.from;
    const toAddress = toOtherDomain ? d.domains[other].bank : message.to;
    let action = `Message to ${to}`;
    let detail: string | undefined;
    let purpose = "Message (outgoing)";
    const requested = ev("TransferRequested");
    const answered = ev("InquiryAnswered");
    const lock = ev("LockRequested");
    const withdrawal = ev("WithdrawalInitiated");
    if (toOtherDomain && requested) {
      action = `KYC inquiry for order #${requested.args.requestId}: may ${named(requested.args.recipient)} receive ${amount(requested.args.amountOut)} ${peerUnit}?`;
      detail = `Sealed by the spoke to Domain ${other}'s viewing key · relayed by the operators`;
      purpose = "KYC inquiry (outgoing)";
    } else if (toOtherDomain && answered) {
      action = `KYC reply for order #${answered.args.requestId}: ${answered.args.approved ? "approved" : "denied"}`;
      detail = `Sealed by the spoke to Domain ${other}'s viewing key · relayed by the operators`;
      purpose = "KYC reply (outgoing)";
    } else if (lock && isPool(message.to)) {
      action = `Lock request for order #${lock.args.requestId}: ${amount(lock.args.amountOut)} ${peerUnit}`;
      detail = "In the clear on Monad: the public pool reads it";
      purpose = "Liquidity lock request (outgoing)";
    } else if (withdrawal) {
      const toPool = isPool(withdrawal.args.recipient);
      action = `${toPool ? "Payment" : "Withdrawal"}: ${amount(withdrawal.args.amount)} ${unit} to ${monadName(withdrawal.args.recipient)}`;
      detail = `Bridge ${zone} pays out on Monad once relayed`;
      purpose = toPool ? "Payment to the pool (outgoing)" : "Withdrawal to Monad (outgoing)";
    }
    rows.push({
      ...tx,
      id: `${tx.hash}:${i}`,
      type: "Protocol",
      sender: named(fromAddress),
      from: fromAddress,
      to,
      toAddress,
      destination,
      action,
      detail,
      purpose,
      routine: false,
    });
  }
  return rows;
}

/** The domain's demo transactions in blocks [from, to], newest first, at most `limit`. */
export async function loadDomainTxs(zone: Zone, from: bigint, to: bigint, name: (a: Address) => string, limit = 100): Promise<DomainTx[]> {
  if (to < from) return [];
  const { client } = ZONES[zone];
  const z = d.domains[zone];
  const ledger = await ledgerOf(zone);
  const addresses = [z.bank, z.domainBridge, z.spoke, ...(ledger ? [ledger] : [])];
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= to; start += LOG_RANGE) ranges.push([start, start + LOG_RANGE - 1n < to ? start + LOG_RANGE - 1n : to]);
  const logs = (await Promise.all(ranges.map(([fromBlock, toBlock]) => client.getLogs({ address: addresses, fromBlock, toBlock })))).flat();

  const byTx = new Map<Hex, Log[]>();
  for (const log of logs) {
    if (!log.transactionHash) continue;
    byTx.set(log.transactionHash, [...(byTx.get(log.transactionHash) ?? []), log]);
  }
  const found = [...byTx].sort(([, a], [, b]) => (a[0]!.blockNumber! > b[0]!.blockNumber! ? -1 : 1)).slice(0, limit);
  const blocks = [...new Set(found.map(([, l]) => l[0]!.blockNumber!))];
  const [senders, times] = await Promise.all([
    // The sender is a courtesy: a node that does not serve the transaction still gets a row.
    Promise.all(found.map(([hash]) => client.getTransaction({ hash }).then((t) => ({ from: t.from, to: t.to ?? undefined }), () => undefined))),
    Promise.all(blocks.map((n) => client.getBlock({ blockNumber: n }).then((b) => [n, Number(b.timestamp)] as const, () => [n, 0] as const))),
  ]);
  const timeOf = new Map(times);
  const named = domainNamer(zone, name);
  return found.flatMap(([hash, txLogs], i) => {
    const events = parseEventLogs({ abi: EVENTS, logs: txLogs }) as Parsed[];
    const from = senders[i]?.from;
    const toAddress = senders[i]?.to;
    const block = txLogs[0]!.blockNumber!;
    const sender = senderOf(zone, from, events, named, name);
    // A protocol delivery goes through the spoke; its real recipient is the message's target.
    const relayed = events.find((e) => e.eventName === "L1MessageRelayed") as Extract<Parsed, { eventName: "L1MessageRelayed" }> | undefined;
    const recipient = same(from, SYSTEM_RELAYER) && relayed ? relayed.args.to : toAddress;
    const source = same(from, SYSTEM_RELAYER) ? relayed?.args.sourceChainId : undefined;
    const origin = source == null ? undefined : source === CHAIN_A ? "Domain A" : source === CHAIN_B ? "Domain B" : "Monad";
    const row: DomainTx = {
      id: hash,
      hash,
      block,
      time: timeOf.get(block) ?? 0,
      from,
      sender,
      type: same(from, SYSTEM_RELAYER) ? "Protocol" : "TX",
      origin,
      toAddress: recipient,
      to: recipient ? named(recipient) : undefined,
      purpose: purposeOf(zone, events),
      ...describe(zone, events, named),
    };
    // Newest first: the messages a transaction sends come right above it.
    return [...outgoingMessages(zone, { hash, block, time: row.time, routine: false }, events, named, name), row];
  });
}
