import { useEffect, useRef, useState } from "react";
import { CURRENCY_GROUPS, DESTINATIONS, LEDGERS, poolCanSwap, type Ledger } from "./send";

/** The ledgers by currency, as in the send dialog; `only` limits them to the reachable ones. */
function LedgerOptions({ only }: { only?: Ledger[] }) {
  return (
    <>
      {CURRENCY_GROUPS.map((g) => {
        const ledgers = g.ledgers.filter((l) => !only || only.includes(l));
        return ledgers.length ? (
          <optgroup key={g.label} label={g.label}>
            {ledgers.map((l) => (
              <option key={l} value={l}>
                {LEDGERS[l].label}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
    </>
  );
}

/**
 * How the MPS messages travel between the demo's components: the two private domains (each a
 * bank, the domain's bridge and wrapped ledger, and the protocol's spoke), and the Monad public network (the Hub, the two
 * bridges, the two liquidity pools), with the companies' accounts on top. Pick a flow and step
 * through its messages; the selected message's path lights up.
 */

type NodeId = "eoa" | "bankA" | "spokeA" | "bridgeDA" | "hub" | "poolEU" | "poolUE" | "bridgeA" | "bridgeB" | "eurLedger" | "usdLedger" | "bankB" | "spokeB" | "bridgeDB" | "wledA" | "wledB";

const W = 150;
const H = 46;

const NODES: Record<NodeId, { x: number; y: number; label: string; sub?: string; zone: "A" | "L1" | "B" | "top"; w?: number }> = {
  eoa: { x: 500, y: 42, label: "Alder & Co.", sub: "company account (EOA)", zone: "top", w: 250 },
  // the domains' boxes are narrower, leaving a channel beside them for calls that skip a row
  bankA: { x: 140, y: 160, label: "Bank A", sub: "payment orders, KYC", zone: "A", w: 130 },
  spokeA: { x: 140, y: 285, label: "Spoke A", sub: "MPS messages", zone: "A", w: 130 },
  bridgeDA: { x: 140, y: 410, label: "Domain A bridge", sub: "mints and burns", zone: "A", w: 130 },
  wledA: { x: 140, y: 530, label: "wrapped € ledger", sub: "private € balances", zone: "A", w: 130 },
  poolEU: { x: 390, y: 160, label: "Pool € → $", sub: "Bank A's", zone: "L1" },
  poolUE: { x: 610, y: 160, label: "Pool $ → €", sub: "Bank B's", zone: "L1" },
  hub: { x: 500, y: 285, label: "Hub", sub: "routes, proves, sequences", zone: "L1" },
  bridgeA: { x: 390, y: 410, label: "Bridge A", sub: "locks €", zone: "L1" },
  bridgeB: { x: 610, y: 410, label: "Bridge B", sub: "locks $", zone: "L1" },
  eurLedger: { x: 390, y: 530, label: "€ token ledger", sub: "public € balances", zone: "L1" },
  usdLedger: { x: 610, y: 530, label: "$ token ledger", sub: "public $ balances", zone: "L1" },
  bankB: { x: 860, y: 160, label: "Bank B", sub: "payment orders, KYC", zone: "B", w: 130 },
  spokeB: { x: 860, y: 285, label: "Spoke B", sub: "MPS messages", zone: "B", w: 130 },
  bridgeDB: { x: 860, y: 410, label: "Domain B bridge", sub: "mints and burns", zone: "B", w: 130 },
  wledB: { x: 860, y: 530, label: "wrapped $ ledger", sub: "private $ balances", zone: "B", w: 130 },
};

type Side = "top" | "bottom" | "left" | "right";

/**
 * Hand-routed connections, all at right angles, for boxes that are not in line with each other:
 * the side each arrow leaves and enters by (and how far from that side's middle), and its
 * bends. They run through the gaps between the boxes - the Hub reaches the banks above the
 * Hub, the ledgers reach the pools and the companies through the gaps beside the Monad
 * network, a pool reaches the other ledger under the Hub and between the bridges. Listed one way; the other way runs
 * backwards. Boxes in line are joined by a straight vertical or horizontal arrow.
 */
const ROUTES: Partial<Record<string, { from: [Side, number]; via: [number, number][]; to: [Side, number] }>> = {
  "hub>bankA": { from: ["top", -30], via: [[470, 225], [258, 225], [258, 160]], to: ["right", 0] },
  "hub>bankB": { from: ["top", 30], via: [[530, 225], [742, 225], [742, 160]], to: ["left", 0] },
  "eurLedger>poolEU": { from: ["left", 0], via: [[268, 530], [268, 160]], to: ["left", 0] },
  "usdLedger>poolUE": { from: ["right", 0], via: [[732, 530], [732, 160]], to: ["right", 0] },
  // a pool pays out on the other ledger: under the Hub and down between the two bridges
  "poolEU>usdLedger": { from: ["bottom", 0], via: [[390, 345], [500, 345], [500, 470], [560, 470]], to: ["top", -50] },
  "poolUE>eurLedger": { from: ["bottom", 0], via: [[610, 345], [500, 345], [500, 470], [440, 470]], to: ["top", 50] },
  "eoa>eurLedger": { from: ["left", 0], via: [[268, 42], [268, 530]], to: ["left", 0] },
  "eoa>usdLedger": { from: ["right", 0], via: [[732, 42], [732, 530]], to: ["right", 0] },
  "eoa>bridgeA": { from: ["left", 0], via: [[268, 42], [268, 410]], to: ["left", 0] },
  "eoa>bridgeB": { from: ["right", 0], via: [[732, 42], [732, 410]], to: ["right", 0] },
  // a pool's settlement calls the other bridge: under the Hub, into the bridge from above
  "poolEU>bridgeB": { from: ["bottom", 0], via: [[390, 345], [580, 345]], to: ["top", -30] },
  "poolUE>bridgeA": { from: ["bottom", 0], via: [[610, 345], [420, 345]], to: ["top", 30] },
  "hub>bridgeDA": { from: ["bottom", -30], via: [[470, 345], [258, 345], [258, 410]], to: ["right", 0] },
  "hub>bridgeDB": { from: ["bottom", 30], via: [[530, 345], [742, 345], [742, 410]], to: ["left", 0] },
  // transactions to the wrapped ledgers: down between the bridges, then across under them
  "hub>wledA": { from: ["bottom", 0], via: [[500, 470], [258, 470], [258, 530]], to: ["right", 0] },
  "hub>wledB": { from: ["bottom", 0], via: [[500, 470], [742, 470], [742, 530]], to: ["left", 0] },
  // inside a domain, calls that skip a row run in the channel at the domain's outer edge
  "bankA>wledA": { from: ["left", 0], via: [[45, 160], [45, 530]], to: ["left", 0] },
  "bankA>bridgeDA": { from: ["left", 0], via: [[45, 160], [45, 410]], to: ["left", 0] },
  "bankB>wledB": { from: ["right", 0], via: [[955, 160], [955, 530]], to: ["right", 0] },
  "bankB>bridgeDB": { from: ["right", 0], via: [[955, 160], [955, 410]], to: ["right", 0] },
};

/**
 * "tx": an encrypted transaction sequenced through the Hub; "public": an ordinary public
 * transaction on Monad; "encrypted" / "clear": an MPS message; "read": the page only reads
 * (the KYC check before a swap-and-deposit) - nothing is sent.
 */
type Kind = "tx" | "public" | "encrypted" | "clear" | "read" | "call";

interface Step {
  title: string;
  text: string;
  kind: Kind;
  path: NodeId[];
  /** Components the step also involves, off its path (the ledgers a swap moves tokens on). */
  touches?: NodeId[];
}

type Zone = "A" | "B";
const Z = {
  A: { unit: "€", bank: "bankA", spoke: "spokeA", bridgeD: "bridgeDA", wled: "wledA", bridge: "bridgeA", ledger: "eurLedger", other: "B" },
  B: { unit: "$", bank: "bankB", spoke: "spokeB", bridgeD: "bridgeDB", wled: "wledB", bridge: "bridgeB", ledger: "usdLedger", other: "A" },
} as const;
const ALDER = "Alder & Co.";
const TO = "Brightline Ltd.";

// The building blocks of Alder's routes - the same legs the wallet's Send chains together.

/** A transfer of € or $ on Monad: one public transaction on the token ledger. */
const transferOnMonad = (z: Zone): Step[] => [
  { title: `Transfer on Monad`, kind: "public", path: ["eoa", Z[z].ledger], text: `${ALDER} transfers the ${Z[z].unit} to ${TO} on the ${Z[z].unit} token ledger: the ledger moves the balance from Alder's account to Brightline's. One public transaction - anyone sees who paid whom how much.` },
];

/** A transfer inside a bank: one encrypted transaction on the domain. */
const transferInBank = (z: Zone): Step[] => [
  { title: "Private transfer", kind: "tx", path: ["eoa", "hub", Z[z].wled], text: `${ALDER} signs the transfer on Bank ${z}'s wrapped ${Z[z].unit} ledger, encrypted to Domain ${z}'s viewing key; the Hub only sequences the ciphertext. Monad sees that something went to Domain ${z} - not who, whom or how much.` },
];

/**
 * Monad -> bank, as the wallet sends it: the approval of the bridge on the token ledger (when the
 * allowance is short), then `bridgeToDomain` at the bridge, which pulls the tokens on the ledger and
 * records the message on the Hub; the domain credits the wrapped tokens.
 */
const deposit = (z: Zone, whom: string): Step[] => [
  { title: `Approve Bridge ${z}`, kind: "public", path: ["eoa", Z[z].ledger], text: `${ALDER} allows Bridge ${z} to take the ${Z[z].unit}: an approval on the ${Z[z].unit} token ledger, a public transaction. (Only when the allowance is short.)` },
  { title: `Lock at Bridge ${z}`, kind: "public", path: ["eoa", Z[z].bridge], text: `${ALDER} calls Bridge ${z}'s bridgeToDomain for ${whom}'s account at Bank ${z}: a public transaction - anyone sees who deposited how much for which account.` },
  { title: `${Z[z].unit} withdrawn from Alder`, kind: "call", path: [Z[z].bridge, Z[z].ledger], text: `In the same transaction Bridge ${z} withdraws the ${Z[z].unit} from ${ALDER}'s account on the ${Z[z].unit} token ledger into its own: locked there.` },
  { title: "Deposit message", kind: "clear", path: [Z[z].bridge, "hub", Z[z].spoke, Z[z].bridgeD, Z[z].wled], text: `Still in that transaction, Bridge ${z} records the deposit on the Hub. Domain ${z} delivers it through its spoke to the Domain ${z} bridge, which mints the wrapped ${Z[z].unit} for ${whom} on the wrapped ledger. In the clear on Monad.` },
];

/** Bank -> Monad: burn at the domain's bridge, the operators prove the message, the bridge pays out. */
const withdraw = (z: Zone, whom: string): Step[] => [
  { title: "Withdrawal order", kind: "tx", path: ["eoa", "hub", Z[z].bridgeD, Z[z].wled], text: `${ALDER} asks the Domain ${z} bridge to send the ${Z[z].unit} to ${whom} on Monad: an encrypted transaction. The bridge burns Alder's wrapped ${Z[z].unit} on the wrapped ledger, then hands the withdrawal message to the spoke.` },
  { title: "Withdrawal message", kind: "clear", path: [Z[z].bridgeD, Z[z].spoke, "hub", Z[z].bridge, Z[z].ledger], text: `The operators prove the bridge's message on the Hub, and Bridge ${z} pays the ${Z[z].unit} out to ${whom} on the ${Z[z].unit} token ledger. In the clear on Monad.` },
];

/**
 * A direct swap at a pool on Monad (€ -> $ at Bank A's pool, $ -> € at Bank B's), as the wallet
 * sends it: the approval of the pool on the token ledger (when the allowance is short), then the
 * swap transaction, in which the pool takes the tokens in and pays the tokens out.
 */
const swap = (from: Zone, whom: string): Step[] => {
  const out = Z[from].other;
  const pool: NodeId = from === "A" ? "poolEU" : "poolUE";
  const name = from === "A" ? "€ → $" : "$ → €";
  const [unitIn, unitOut] = [Z[from].unit, Z[out].unit];
  return [
    { title: `Approve the pool`, kind: "public", path: ["eoa", Z[from].ledger], text: `${ALDER} allows the ${name} pool to take the ${unitIn}: an approval on the ${unitIn} token ledger, a public transaction. (Only when the allowance is short.)` },
    { title: `Swap ${name}`, kind: "public", path: ["eoa", pool], text: `${ALDER} calls the pool's swap: a public transaction on Monad, naming the amount of ${unitOut} and the recipient, ${whom}.` },
    { title: `${unitIn} withdrawn from Alder`, kind: "call", path: [pool, Z[from].ledger], text: `In the same transaction the pool withdraws the quoted ${unitIn} from ${ALDER}'s account on the ${unitIn} token ledger (with the approval from step 1) into its own.` },
    { title: `${unitOut} to ${whom === TO ? "Brightline" : "Alder"}`, kind: "call", path: [pool, Z[out].ledger], text: `Still in the same transaction, the pool pays the ${unitOut} to ${whom} on the ${unitOut} token ledger. Done - no domain involved, all of it public.` },
  ];
};

/** Before swapping for someone at a bank: the page reads the bank's KYC registry; nothing is sent. */
const kycCheck = (z: Zone): Step[] => [
  { title: `KYC check at Bank ${z}`, kind: "read", path: [], touches: [Z[z].bank], text: `Before anything is sent, the page reads Bank ${z}'s KYC registry: ${TO} must be registered and have enough of today's limit left. No transaction, no message.` },
];

/** A bank payment from the bank of `z` to the other bank, through `z`'s pool. */
const bankPayment = (z: Zone, whom: string): Step[] => {
  const o = Z[z].other;
  const pool: NodeId = z === "A" ? "poolEU" : "poolUE";
  return [
    { title: "Mandate", kind: "tx", path: ["eoa", "hub", Z[z].wled], text: `${ALDER} allows Bank ${z} to debit the ${Z[z].unit}: an approval on the wrapped ${Z[z].unit} ledger, an encrypted transaction the Hub sequences. (Only when the allowance is short.)` },
    { title: "Payment order", kind: "tx", path: ["eoa", "hub", Z[z].bank, Z[z].wled], text: `${ALDER} files the payment order at Bank ${z}, encrypted to Domain ${z}'s viewing key. The Hub sequences the ciphertext; Bank ${z} pulls the quoted ${Z[z].unit} into its custody on the wrapped ledger (with the mandate) and sends the KYC inquiry.` },
    { title: "KYC inquiry", kind: "encrypted", path: [Z[z].bank, Z[z].spoke, "hub", Z[o].spoke, Z[o].bank], text: `Bank ${z} asks Bank ${o} whether ${whom} may receive the amount, sealed by Domain ${z}'s spoke to Domain ${o}'s viewing key. The operators prove the message on the Hub, which forwards the ciphertext to Domain ${o}, whose node opens it.` },
    { title: "KYC reply", kind: "encrypted", path: [Z[o].bank, Z[o].spoke, "hub", Z[z].spoke, Z[z].bank], text: `Bank ${o} checks its registry (tier, today's limit) in the delivery transaction and answers, encrypted the same way.` },
    { title: "Lock request", kind: "clear", path: [Z[z].bank, Z[z].spoke, "hub", pool], text: `Approved: Bank ${z} asks the ${z === "A" ? "€ → $" : "$ → €"} pool to lock the ${Z[o].unit}. In the clear - the public pool must read it.` },
    { title: "Quote", kind: "clear", path: [pool, "hub", Z[z].spoke, Z[z].bank], text: `The pool locks the ${Z[o].unit} and answers with its quote and a lock id, delivered into Domain ${z}.` },
    { title: "Payment", kind: "call", path: [Z[z].bank, Z[z].bridgeD, Z[z].wled], text: `On the quote, Bank ${z} pays the pool: it calls the Domain ${z} bridge to withdraw the ${Z[z].unit} to the pool, with the lock id as memo, and the bridge burns them out of Bank ${z}'s custody on the wrapped ledger.` },
    { title: "Payment message", kind: "clear", path: [Z[z].bridgeD, Z[z].spoke, "hub", Z[z].bridge], text: `The bridge hands the withdrawal to the spoke; the operators prove it on the Hub, which calls Bridge ${z}.` },
    { title: `${Z[z].unit} to the pool`, kind: "call", path: [Z[z].bridge, Z[z].ledger], text: `In that relay transaction Bridge ${z} pays the ${Z[z].unit} out of its lock to the pool, on the ${Z[z].unit} token ledger.` },
    { title: "Lock settled", kind: "call", path: [Z[z].bridge, pool], text: `Still in the same transaction, Bridge ${z} tells the pool the payment arrived, with the lock id: the pool settles the lock.` },
    { title: `${Z[o].unit} into Bridge ${o}`, kind: "call", path: [pool, Z[o].bridge, Z[o].ledger], text: `Settling, the pool calls Bridge ${o}'s bridgeToDomain for ${whom}: the bridge pulls the locked ${Z[o].unit} from the pool on the ${Z[o].unit} token ledger. Same transaction - atomic with the payment.` },
    { title: "Settlement message", kind: "clear", path: [Z[o].bridge, "hub", Z[o].spoke, Z[o].bridgeD, Z[o].wled], text: `Bridge ${o} records the deposit on the Hub; Domain ${o} delivers it to the Domain ${o} bridge, which mints the wrapped ${Z[o].unit} for ${whom} on the wrapped ledger.` },
  ];
};

/**
 * The steps of Alder's route from one ledger to another, recipient Brightline Ltd. - as the
 * wallet's Send runs it (`direct`: the deployed pools can swap on Monad).
 */
function routeSteps(from: Ledger, to: Ledger, direct: boolean): Step[] {
  const self = `${ALDER} (own account)`;
  const key = `${from}>${to}`;
  switch (key) {
    case "eurL1>eurL1":
      return transferOnMonad("A");
    case "usdL1>usdL1":
      return transferOnMonad("B");
    case "eurA>eurA":
      return transferInBank("A");
    case "usdB>usdB":
      return transferInBank("B");
    case "eurL1>eurA":
      return deposit("A", TO);
    case "usdL1>usdB":
      return deposit("B", TO);
    case "eurA>eurL1":
      return withdraw("A", TO);
    case "usdB>usdL1":
      return withdraw("B", TO);
    case "eurA>usdB":
      return bankPayment("A", TO);
    case "usdB>eurA":
      return bankPayment("B", TO);
    case "eurL1>usdL1":
      return direct ? swap("A", TO) : [...deposit("A", self), ...bankPayment("A", self), ...withdraw("B", TO)];
    case "usdL1>eurL1":
      return swap("B", TO);
    case "eurL1>usdB":
      return direct ? [...kycCheck("B"), ...swap("A", self), ...deposit("B", TO)] : [...deposit("A", self), ...bankPayment("A", TO)];
    case "usdL1>eurA":
      return [...kycCheck("A"), ...swap("B", self), ...deposit("A", TO)];
    case "eurA>usdL1":
      return direct ? [...withdraw("A", self), ...swap("A", TO)] : [...bankPayment("A", self), ...withdraw("B", TO)];
    case "usdB>eurL1":
      return [...withdraw("B", self), ...swap("B", TO)];
    default:
      return [];
  }
}

/** The two dark private domains: x, y, width, height. */
// each centred on its column of boxes (x = 140 and 860)
const DARK: [number, number, number, number][] = [
  [30, 100, 220, 485],
  [750, 100, 220, 485],
];

/** Arrows start this far outside their source box and end this far before the target box (the head's tip). */
const START_GAP = 3;
const END_GAP = 4;

function box(id: NodeId) {
  const n = NODES[id];
  const hw = (n.w ?? W) / 2;
  return { x0: n.x - hw, x1: n.x + hw, y0: n.y - H / 2, y1: n.y + H / 2 };
}

/** The point on `id`'s `side`, `along` units from that side's middle, `gap` outside the box. */
function port(id: NodeId, side: Side, along: number, gap: number): [number, number] {
  const n = NODES[id];
  const b = box(id);
  if (side === "top") return [n.x + along, b.y0 - gap];
  if (side === "bottom") return [n.x + along, b.y1 + gap];
  if (side === "left") return [b.x0 - gap, n.y + along];
  return [b.x1 + gap, n.y + along];
}

/** The points of the arrow from `a` to `b`: vertical and horizontal stretches only. */
function route(a: NodeId, b: NodeId): [number, number][] {
  const r = ROUTES[`${a}>${b}`];
  if (r) return [port(a, r.from[0], r.from[1], START_GAP), ...r.via, port(b, r.to[0], r.to[1], END_GAP)];
  const back = ROUTES[`${b}>${a}`];
  if (back) return [port(a, back.to[0], back.to[1], START_GAP), ...[...back.via].reverse(), port(b, back.from[0], back.from[1], END_GAP)];
  // In line: straight down/up through the middle of where the boxes overlap, or straight across.
  const A = box(a);
  const B = box(b);
  const x0 = Math.max(A.x0, B.x0);
  const x1 = Math.min(A.x1, B.x1);
  if (x1 - x0 >= 20) {
    const x = (x0 + x1) / 2;
    return NODES[b].y > NODES[a].y ? [[x, A.y1 + START_GAP], [x, B.y0 - END_GAP]] : [[x, A.y0 - START_GAP], [x, B.y1 + END_GAP]];
  }
  const y = (Math.max(A.y0, B.y0) + Math.min(A.y1, B.y1)) / 2;
  return NODES[b].x > NODES[a].x ? [[A.x1 + START_GAP, y], [B.x0 - END_GAP, y]] : [[A.x0 - START_GAP, y], [B.x1 + END_GAP, y]];
}

/**
 * The points without repeats and without points in the middle of a straight stretch: some
 * browsers stop a moving dot at a zero-length stretch of its path.
 */
function dedupe(points: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const pt of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - pt[0]) < 0.01 && Math.abs(last[1] - pt[1]) < 0.01) continue;
    const prev = out[out.length - 2];
    // drop the middle one of three points in a row on one vertical or horizontal line
    if (prev && last && ((Math.abs(prev[0] - last[0]) < 0.01 && Math.abs(last[0] - pt[0]) < 0.01) || (Math.abs(prev[1] - last[1]) < 0.01 && Math.abs(last[1] - pt[1]) < 0.01))) out.pop();
    out.push(pt);
  }
  return out;
}

/** Whether a point lies inside one of the dark private domains. */
const inDark = ([x, y]: [number, number]) => DARK.some(([dx, dy, w, h]) => x >= dx && x <= dx + w && y >= dy && y <= dy + h);

/**
 * Splits a right-angled line where it enters or leaves a dark private domain: runs of points,
 * each wholly inside (dark) or outside one. Consecutive pieces share their boundary point.
 */
function splitByDark(points: [number, number][]): { dark: boolean; points: [number, number][] }[] {
  const runs: { dark: boolean; points: [number, number][] }[] = [];
  const add = (pt: [number, number], dark: boolean) => {
    const last = runs[runs.length - 1];
    if (last && last.dark === dark) last.points.push(pt);
    else runs.push({ dark, points: last ? [last.points[last.points.length - 1]!, pt] : [pt] });
  };
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]!;
    const [bx, by] = points[i]!;
    // Where the segment crosses a dark domain's edge (segments are vertical or horizontal).
    const cuts = new Set<number>([0, 1]);
    for (const [x, y, w, h] of DARK) {
      for (const edge of ax === bx ? [y, y + h] : [x, x + w]) {
        const t = ax === bx ? (edge - ay) / (by - ay || 1) : (edge - ax) / (bx - ax || 1);
        if (t > 0 && t < 1) cuts.add(t);
      }
    }
    const ts = [...cuts].sort((m, n) => m - n);
    for (let k = 1; k < ts.length; k++) {
      const [t0, t1] = [ts[k - 1]!, ts[k]!];
      const mid: [number, number] = [ax + (bx - ax) * ((t0 + t1) / 2), ay + (by - ay) * ((t0 + t1) / 2)];
      const dark = inDark(mid);
      if (runs.length === 0) add([ax + (bx - ax) * t0, ay + (by - ay) * t0], dark);
      add([ax + (bx - ax) * t1, ay + (by - ay) * t1], dark);
    }
  }
  return runs;
}

/** The arrowhead at the end of `points`: tip on the last point, `length` long, as wide as long. */
function arrowhead(points: [number, number][], length: number): string {
  const [tx, ty] = points[points.length - 1]!;
  const [px, py] = points[points.length - 2]!;
  const n = Math.hypot(tx - px, ty - py) || 1;
  const [ux, uy] = [(tx - px) / n, (ty - py) / n];
  const [bx, by] = [tx - ux * length, ty - uy * length];
  const half = length / 2;
  return [
    [tx, ty],
    [bx - uy * half, by + ux * half],
    [bx + uy * half, by - ux * half],
  ]
    .map(([x, y]) => `${x!.toFixed(1)},${y!.toFixed(1)}`)
    .join(" ");
}

const d = (points: [number, number][]) => points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");

/** Seconds a message stops where it is encrypted or decrypted: two blinks (as at a contract box), then it changes form. */
const DECRYPT = 1.2;

/** Seconds a message pauses in the middle of a contract box it passes: two blinks. */
const PASS = 0.8;

/** Seconds a message waits in its starting box before it sets off. */
const START = 0.6;

/** Seconds of the single blink when a message arrives at its destination. */
const ARRIVE = 0.4;

/** The forms of the moving message: a lock, a dot, and the blinking before each turns into the other. */
type Phase = "lock" | "dot" | "blink" | "blink-dot";

/**
 * How far along `points` the message reaches the middle of `id`'s box: where it passes the box's
 * centre along its middle line, else the first point it reaches on that line inside the box.
 */
function centreAlong(points: [number, number][], id: NodeId): number | null {
  const b = box(id);
  const { x: cx, y: cy } = NODES[id];
  let dist = 0;
  let onLine: number | null = null;
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i]!;
    if (i > 0) {
      const [px, py] = points[i - 1]!;
      // a stretch along the middle line that passes the centre
      if (Math.abs(py - cy) < 0.01 && Math.abs(y - cy) < 0.01 && Math.min(px, x) <= cx && cx <= Math.max(px, x)) return dist + Math.abs(cx - px);
      // a vertical stretch straight through the box, across its middle line
      if (Math.abs(px - x) < 0.01 && x > b.x0 && x < b.x1 && Math.min(py, y) < cy && cy < Math.max(py, y)) return dist + Math.abs(cy - py);
      dist += Math.hypot(x - px, y - py);
    }
    if (onLine == null && Math.abs(y - cy) < 0.01 && x > b.x0 && x < b.x1) onLine = dist;
  }
  return onLine;
}

/**
 * How far along `points` the moving message first enters a private domain from outside one: where
 * an encrypted message is decrypted. Null when it never enters one from outside.
 */
function decryptionPoint(points: [number, number][]): number | null {
  let dist = 0;
  let wasOutside = false;
  for (const run of splitByDark(points)) {
    const length = run.points.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - run.points[i]![0], y - run.points[i]![1]), 0);
    if (run.dark && wasOutside) return dist;
    if (!run.dark) wasOutside = true;
    dist += length;
  }
  return null;
}

/** Seconds the play mode rests between two steps, with the dot at its destination. */
const PAUSE = 0.75;

/** The lock shown on encrypted messages and transactions (as in the transaction tables). */
function LockGlyph() {
  return (
    <svg className="lock-glyph" width="9" height="11" viewBox="0 0 9 11" aria-hidden="true">
      <rect x="0.5" y="4.5" width="8" height="6" rx="1" fill="none" stroke="currentColor" />
      <path d="M2.5 4.5V3a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" />
    </svg>
  );
}

const encrypted = (k: Kind) => k === "encrypted" || k === "tx";

/** Which network a box is on: the companies' accounts are on Monad. */
const network = (id: NodeId) => (NODES[id].zone === "top" ? "L1" : NODES[id].zone);

/**
 * The kind of one arrow of a step: a call from one contract to another on the same network is a
 * call (grey) - a bank handing its message to its spoke, the Hub delivering to a pool, a bridge
 * moving tokens on a ledger; the stretch that crosses between Monad and a domain is the step's own
 * kind (the MPS message, or the encrypted transaction), and so is anything an account sends.
 */
const hopKind = (a: NodeId, b: NodeId, kind: Kind): Kind => (a !== "eoa" && network(a) === network(b) ? "call" : kind);

export default function FlowDiagram() {
  const [from, setFrom] = useState<Ledger>("eurA");
  const [to, setTo] = useState<Ledger>("usdB");
  const [index, setIndex] = useState(0);
  const [direct, setDirect] = useState(true);
  useEffect(() => {
    void poolCanSwap().then(setDirect);
  }, []);
  // Plays from the start, unless the visitor asked for less motion.
  const [playing, setPlaying] = useState(() => typeof window === "undefined" || !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  // The lines are a fixed 2px on screen and the heads about 10px long; when the diagram is drawn
  // small, the heads shrink with it so a stretch of line stays visible behind them.
  const svgRef = useRef<SVGSVGElement>(null);
  const [scale, setScale] = useState(0.8);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const measure = () => setScale(svg.getBoundingClientRect().width / 1000);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  /** Arrowhead length in diagram units (10px on screen at full size, at least 5px). */
  const head = Math.min(10, Math.max(5, (10 * scale) / 0.8)) / scale;

  const steps = routeSteps(from, to, direct);
  const flow = { id: `${from}>${to}`, label: `${LEDGERS[from].label} → ${LEDGERS[to].label}`, steps };
  const flowId = flow.id;
  const step = steps[index] ?? steps[0]!;
  const chooseFrom = (next: Ledger) => {
    setFrom(next);
    if (!DESTINATIONS[next].includes(to)) setTo(DESTINATIONS[next][0]!);
    setIndex(0);
  };

  const hops = step.path.slice(1).map((to, i) => [step.path[i]!, to] as const);
  /** Seconds the dot (or lock) takes along the whole path: slow enough to follow, about 1.5 s a hop. */
  const travel = Math.max(3, hops.length * 1.5);

  const active = new Set([...step.path, ...(step.touches ?? [])]);
  // The travelling dot runs exactly along the arrows (the same points, bends included). Inside a
  // box it moves as if the arrows ran on to the box's middle line: from where it enters straight to
  // that line, along it to where the next arrow leaves, and out - right angles only. It starts in
  // the middle of the first box and comes to rest in the middle of the last one.
  const motion = dedupe(
    hops.flatMap(([a, b], i) => {
      const along = route(a, b);
      const [sx] = along[0]!;
      const [ex] = along[along.length - 1]!;
      const start: [number, number][] = i === 0 ? [[NODES[a].x, NODES[a].y], [sx, NODES[a].y]] : [];
      const end: [number, number][] = [[ex, NODES[b].y], ...(i === hops.length - 1 ? [[NODES[b].x, NODES[b].y] as [number, number]] : [])];
      // the next arrow leaves `b` at x = its start: move along b's middle line to there first
      const next = hops[i + 1];
      const onward: [number, number][] = next ? [[route(next[0], next[1])[0]![0], NODES[b].y]] : [];
      return [...start, ...along, ...end, ...onward];
    }),
  );
  // A domain contract's encrypted message leaves as plaintext and is encrypted in its domain's
  // spoke: there the dot stops, blinks and becomes a lock. It turns back into plaintext where it
  // enters a private domain (the domain decrypts it): the lock stops, blinks and becomes a dot.
  // (Alder's encrypted transactions are encrypted in its browser: they start as a lock.)
  const sender = step.path[0];
  const spoke = sender && NODES[sender].zone !== "L1" && NODES[sender].zone !== "top" ? Z[NODES[sender].zone as Zone].spoke : undefined;
  const sealsAt = step.kind === "encrypted" && spoke && step.path.includes(spoke) ? centreAlong(motion, spoke) : null;
  const opensAt = encrypted(step.kind) ? decryptionPoint(motion) : null;
  const startPhase: Phase = encrypted(step.kind) && sealsAt == null ? "lock" : "dot";
  // The stops along the way, in order: in the middle of each contract box it leaves or passes
  // (not Alder's account, not the destination) it pauses and blinks twice; where it is encrypted
  // or decrypted it blinks longer and changes form instead.
  const changes = [
    ...(sealsAt != null ? [{ at: sealsAt, to: "lock" as Phase }] : []),
    ...(opensAt != null && (sealsAt == null || opensAt > sealsAt) ? [{ at: opensAt, to: "dot" as Phase }] : []),
  ];
  // (it sets off from its start without blinking; contract boxes on the way blink twice)
  const passes = step.path
    .slice(1, -1)
    .filter((id) => id !== "eoa")
    .map((id) => centreAlong(motion, id))
    .filter((at): at is number => at != null && !changes.some((c) => Math.abs(c.at - at) < 1));
  const stops: { at: number; duration: number; blinkFor: number; blink: Phase; to: Phase; change?: boolean }[] = [];
  {
    let form: Phase = startPhase;
    // It waits a moment in the box it starts from (without blinking) before it sets off.
    stops.push({ at: 0, duration: START, blinkFor: 0, blink: form, to: form });
    const all: { at: number; to?: Phase; change: boolean }[] = [
      ...changes.map((c) => ({ ...c, change: true })),
      ...passes.map((at) => ({ at, change: false })),
    ].sort((x, y) => x.at - y.at);
    for (const c of all) {
      const to: Phase = c.to ?? form;
      const duration = c.change ? DECRYPT : PASS;
      stops.push({ at: c.at, duration, blinkFor: c.change ? PASS : duration, blink: form === "lock" ? "blink" : "blink-dot", to, change: c.change });
      form = to;
    }
    // On arrival it blinks once, then rests in the destination.
    const length = motion.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - motion[i]![0], y - motion[i]![1]), 0);
    stops.push({ at: length, duration: ARRIVE, blinkFor: ARRIVE, blink: form === "lock" ? "blink" : "blink-dot", to: form });
  }
  /** Seconds of the whole animation: the travel plus every stop. */
  const total = travel + stops.reduce((sum, stop) => sum + stop.duration, 0);
  const moverRef = useRef<SVGGElement>(null);
  useEffect(() => {
    const g = moverRef.current;
    if (!g || motion.length < 2) return;
    const lengths = motion.slice(1).map(([x, y], i) => Math.hypot(x - motion[i]![0], y - motion[i]![1]));
    const length = lengths.reduce((a, b) => a + b, 0);
    const speed = length / travel;
    const at = (dist: number) => {
      let rest = Math.min(Math.max(dist, 0), length);
      for (let i = 0; i < lengths.length; i++) {
        const l = lengths[i]!;
        if (rest <= l || i === lengths.length - 1) {
          const u = l ? rest / l : 0;
          const [ax, ay] = motion[i]!;
          const [bx, by] = motion[i + 1]!;
          return [ax + (bx - ax) * u, ay + (by - ay) * u];
        }
        rest -= l;
      }
      return motion[motion.length - 1]!;
    };
    let start = performance.now();
    let raf = 0;
    const show = (phase: Phase) => g.setAttribute("data-phase", phase);
    show(startPhase);
    /** Where the message is `t` seconds in, and in which form: travel, stop and change at each stop. */
    // (and whether it is just changing form: encrypted <-> plaintext - only then it changes size)
    const where = (t: number): [number, Phase, boolean] => {
      let time = t;
      let from = 0;
      let phase: Phase = startPhase;
      for (const stop of stops) {
        const reach = (stop.at - from) / speed;
        if (time < reach) return [from + time * speed, phase, false];
        time -= reach;
        if (time < stop.duration) return [stop.at, time < stop.blinkFor ? stop.blink : stop.to, !!stop.change && time >= stop.blinkFor];
        time -= stop.duration;
        from = stop.at;
        phase = stop.to;
      }
      return [from + time * speed, phase, false];
    };
    const frame = (now: number) => {
      const t = (now - start) / 1000;
      const [dist, phase, changing] = where(t);
      if (g.getAttribute("data-phase") !== phase) show(phase);
      if (changing !== g.hasAttribute("data-changing")) g.toggleAttribute("data-changing", changing);
      const [x, y] = at(dist);
      g.setAttribute("transform", `translate(${x!.toFixed(1)} ${y!.toFixed(1)})`);
      if (t >= total) {
        // Playing: it rests at the destination. Stepping by hand: it goes round again after a pause.
        if (playing) return;
        if (t >= total + PAUSE) {
          start = now;
          show(startPhase);
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // the step (and play mode) decide everything the animation depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowId, index, playing]);

  // Playing: each step's dot travels its whole path once and rests at the destination for a short
  // pause, then the next step. (A read sends nothing: it just shows for the pause and a moment more.)
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => setIndex((i) => (i + 1) % flow.steps.length), (hops.length ? total + PAUSE : PAUSE + 1.5) * 1000);
    return () => clearTimeout(t);
  }, [playing, index, total, hops.length, flow.steps.length]);

  return (
    <section className="flow-diagram panel" aria-labelledby="flow-diagram-title">
      <div className="chain-feed-head">
        <div>
          <h2 className="panel-title" id="flow-diagram-title">
            Select the flow you want to explore
          </h2>
        </div>
      </div>

      <div className="flow-body">
        <p className="flow-route">
          <span>{ALDER} sends</span>
          <select aria-label={`${ALDER} sends from`} value={from} onChange={(e) => chooseFrom(e.target.value as Ledger)}>
            <LedgerOptions />
          </select>
          <span>to {TO}</span>
          <select
            aria-label={`to ${TO} at`}
            value={to}
            onChange={(e) => {
              setTo(e.target.value as Ledger);
              setIndex(0);
            }}
          >
            <LedgerOptions only={DESTINATIONS[from]} />
          </select>
        </p>
        <h3 className="flow-steps-title" id="flow-steps-title">
          Steps: {flow.label}
          <span className="flow-steps-count">
            step {index + 1} of {flow.steps.length}
          </span>
        </h3>
        <svg ref={svgRef} className="flow-svg" viewBox="0 0 1000 600" role="img" aria-label={`${flow.label}, step ${index + 1}: ${step.title}`}>
          <defs>
          </defs>

          {/* the three networks */}
          {DARK.map(([x, y, w, h]) => (
            <rect key={x} className="flow-zone private" x={x} y={y} width={w} height={h} rx="14" />
          ))}
          <rect className="flow-zone public" x="290" y="100" width="420" height="485" rx="14" />
          <text className="flow-zone-label private" x="46" y="122">Domain A · private</text>
          <text className="flow-zone-label" x="306" y="122">Monad public network</text>
          <text className="flow-zone-label private" x="766" y="122">Domain B · private</text>

          {hops.map(([a, b], i) => {
            const points = route(a, b);
            return (
              <g key={`${flowId}-${index}-${i}`}>
                {/* The line in pieces: in its colour outside the dark private domains, light inside them. */}
                {splitByDark(points).map((run, k) => (
                  <path key={k} className={`flow-hop ${hopKind(a, b, step.kind)}${run.dark ? " on-dark" : ""}`} d={d(run.points)} />
                ))}
                {/* The head: a whole triangle of one colour, light when its tip is in a dark domain. */}
                <polygon className={`flow-arrowhead ${hopKind(a, b, step.kind)}${inDark(points[points.length - 1]!) ? " on-dark" : ""}`} points={arrowhead(points, head)} />
              </g>
            );
          })}

          {(Object.keys(NODES) as NodeId[]).map((id) => {
            const n = NODES[id];
            const w = n.w ?? W;
            return (
              <g key={id} className={`flow-node ${n.zone === "A" || n.zone === "B" ? "private" : "public"}${active.has(id) ? " active" : ""}`}>
                <rect x={n.x - w / 2} y={n.y - H / 2} width={w} height={H} rx="8" />
                <text x={n.x} y={n.y - 3} textAnchor="middle" className="flow-node-label">
                  {n.label}
                </text>
                {n.sub && (
                  <text x={n.x} y={n.y + 13} textAnchor="middle" className="flow-node-sub">
                    {n.sub}
                  </text>
                )}
              </g>
            );
          })}

          {/* The message: a lock while encrypted, a dot in plaintext (a read sends nothing). */}
          {hops.length === 0 ? null : (
            <g ref={moverRef} key={`${flowId}-${index}`} className={`flow-mover ${step.kind}`} data-phase={startPhase} transform={`translate(${motion[0]![0]} ${motion[0]![1]})`}>
              <g className="flow-lock">
                <circle r="11" className="flow-lock-bg" />
                <path d="M-3.5 -1.5 V-4 a3.5 3.5 0 0 1 7 0 V-1.5" className="flow-lock-shackle" />
                <rect x="-5.5" y="-1.5" width="11" height="8" rx="1.5" className="flow-lock-body" />
              </g>
              <circle r="9.75" className="flow-dot" />
            </g>
          )}
        </svg>

        <div className="flow-steps">
          <ol aria-labelledby="flow-steps-title">
            {flow.steps.map((s, i) => (
              <li key={s.title}>
                <button type="button" className={`flow-step${i === index ? " on" : ""}`} aria-current={i === index ? "step" : undefined} onClick={() => setIndex(i)}>
                  <span className={`flow-step-kind ${s.kind}`}>{s.kind === "tx" || s.kind === "public" ? "TX" : s.kind === "read" ? "READ" : s.kind === "call" ? "CALL" : "MPS"}</span>
                  <span className="flow-step-title">
                    {i + 1}. {s.title}
                  </span>
                  {encrypted(s.kind) && (
                    <span className={`flow-step-lock ${s.kind}`} title="encrypted">
                      <LockGlyph />
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ol>
          <p className="flow-step-text">{step.text}</p>
          <div className="flow-controls">
            <button type="button" className="btn ghost" onClick={() => setIndex((i) => (i - 1 + flow.steps.length) % flow.steps.length)}>
              ← Back
            </button>
            <button type="button" className="btn" onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>
              {playing ? "Pause" : "Play"}
            </button>
            <button type="button" className="btn ghost" onClick={() => setIndex((i) => (i + 1) % flow.steps.length)}>
              Next →
            </button>
          </div>
          <p className="flow-legend">
            <span>
              <span className="flow-key clear" /> MPS message
            </span>
            <span>
              <span className="flow-key public" /> transaction
            </span>
            <span>
              <span className="flow-key call" /> call on one network
            </span>
            <span>
              <LockGlyph /> encrypted
            </span>
          </p>
        </div>
      </div>
    </section>
  );
}
