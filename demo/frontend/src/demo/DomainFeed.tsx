import { useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { type DomainTx, type Zone, ZONES, loadDomainTxs } from "./domainTxs";
import { contractName } from "./chainTxs";
import { CUSTOMERS, addressOf } from "./customers";

/** Domain blocks are numbered like Monad's: the same look-back as the Monad feed. */
const BACKFILL_BLOCKS = 1_000n;
const MAX_CATCH_UP = 300n;
const SHOWN = 40;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** One private domain's transactions, as its bank and node see them, newest first. */
export default function DomainFeed({ zone }: { zone: Zone }) {
  const { client } = ZONES[zone];
  const name = useMemo(() => {
    const known = new Map(CUSTOMERS.map((c) => [addressOf(c).toLowerCase(), c.name]));
    return (a: Address) => known.get(a.toLowerCase()) ?? contractName(a) ?? short(a);
  }, []);

  const [txs, setTxs] = useState<Map<string, DomainTx>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showOutgoing, setShowOutgoing] = useState(true);
  const scanned = useRef<bigint | null>(null);

  useEffect(() => {
    let stopped = false;
    let running = false;
    const poll = async () => {
      if (running) return;
      running = true;
      try {
        const latest = await client.getBlockNumber({ cacheTime: 0 });
        const first = scanned.current == null ? latest - BACKFILL_BLOCKS : scanned.current + 1n;
        const from = latest - first > MAX_CATCH_UP && scanned.current != null ? latest - MAX_CATCH_UP : first;
        const found = await loadDomainTxs(zone, from > 0n ? from : 0n, latest, name);
        if (stopped) return;
        scanned.current = latest;
        if (found.length) {
          setTxs((prev) => {
            const next = new Map(prev);
            for (const tx of found) next.set(tx.id, tx);
            return next;
          });
        }
        setLoaded(true);
        setFailed(false);
      } catch {
        if (!stopped) setFailed(true);
      } finally {
        running = false;
      }
    };
    void poll();
    const t = setInterval(() => void poll(), 2_000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [client, zone, name]);

  const shown = [...txs.values()]
    // An outgoing message names where it goes; incoming deliveries name where they come from.
    // Closing a message batch is routine housekeeping: never shown.
    .filter((tx) => !tx.routine && (showOutgoing || tx.destination == null))
    .sort((a, b) => (a.block === b.block ? 0 : a.block > b.block ? -1 : 1))
    .slice(0, SHOWN);

  return (
    <section className="chain-feed domain-feed panel" aria-labelledby={`domain-feed-${zone}`}>
      <div className="chain-feed-head">
        <div>
          <h2 className="panel-title" id={`domain-feed-${zone}`}>
            Transactions on Domain {zone}
          </h2>
          <p className="chain-feed-sub">Only visible inside a domain operators' TEE. Not visible outside.</p>
        </div>
        <div className="domain-feed-toggles">
          <label className="domain-feed-toggle">
            <input type="checkbox" checked={showOutgoing} onChange={(e) => setShowOutgoing(e.target.checked)} />
            <span>
              Include MPS outgoing messages
              <span className="domain-feed-toggle-note">(are not in blocks)</span>
            </span>
          </label>
        </div>
      </div>

      {failed && !loaded && <p className="chain-feed-empty">Cannot reach Domain {zone}.</p>}
      {!failed && !loaded && <p className="chain-feed-empty">Reading the last {BACKFILL_BLOCKS.toString()} blocks…</p>}
      {loaded && shown.length === 0 && <p className="chain-feed-empty">No transactions on Domain {zone} in the last few minutes - send some tokens to Domain {zone} using one of the wallets above.</p>}
      {shown.length > 0 && (
        <div className="chain-feed-list" role="table" aria-label={`Transactions on Domain ${zone}`}>
          <div className="chain-row chain-row-head typed-row" role="row">
            <span role="columnheader">Time</span>
            <span role="columnheader" title="TX: a signed transaction. MPS Message: a message the protocol delivered from Monad or the other domain.">
              Type
            </span>
            <span role="columnheader">From</span>
            <span role="columnheader">To</span>
            <span role="columnheader">Payload</span>
            <span role="columnheader">Transaction</span>
            <span role="columnheader" className="chain-purpose-head">
              Explanation
            </span>
          </div>
          {shown.map((tx) => (
            <div key={tx.id} className={`chain-row typed-row${tx.routine ? " routine" : ""}`} role="row">
              <span className="chain-time" role="cell" title={`block ${tx.block}`}>
                {tx.time ? new Date(tx.time * 1000).toLocaleTimeString() : `#${tx.block}`}
              </span>
              <span className={`tx-type${tx.type === "Protocol" ? " protocol" : ""}`} role="cell">
                {tx.type === "Protocol" ? (
                  <>
                    MPS
                    <br />
                    Message
                  </>
                ) : (
                  "TX"
                )}
              </span>
              <span className="chain-from" role="cell" title={tx.from}>
                {tx.sender}
                {tx.origin && <span className="tx-origin">({tx.origin})</span>}
              </span>
              <span className="chain-to" role="cell" title={tx.toAddress}>
                {tx.to ?? "-"}
                {tx.destination && <span className="tx-origin">({tx.destination})</span>}
              </span>
              <span className="chain-action" role="cell">
                <span className="chain-action-main">{tx.action}</span>
                {tx.detail && <span className="chain-action-detail">{tx.detail}</span>}
              </span>
              <span className="chain-hash" role="cell">
                <span title={tx.hash}>{short(tx.hash)}</span>
              </span>
              <span className="chain-purpose" role="cell">
                {tx.purpose}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
