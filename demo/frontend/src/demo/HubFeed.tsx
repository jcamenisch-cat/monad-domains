import { useEffect, useMemo, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { l1 } from "../lib/chain";
import { EXPLORER } from "../lib/deployment";
import { contractName } from "./chainTxs";
import { CUSTOMERS, addressOf } from "./customers";
import { type HubRow, loadHubRows } from "./hubTxs";

const BACKFILL_BLOCKS = 1_000n;
const MAX_CATCH_UP = 300n;
const SHOWN = 50;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function LockGlyph() {
  return (
    <svg className="lock-glyph" width="9" height="11" viewBox="0 0 9 11" aria-hidden="true">
      <rect x="0.5" y="4.5" width="8" height="6" rx="1" fill="none" stroke="currentColor" />
      <path d="M2.5 4.5V3a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" />
    </svg>
  );
}

function TxHash({ hash }: { hash: Hex }) {
  if (!EXPLORER) return <span title={hash}>{short(hash)}</span>;
  return (
    <a href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer" title={hash}>
      {short(hash)}
    </a>
  );
}

/** What the Hub contract on Monad sees: the transactions it sequences and the MPS protocol messages it routes. */
export default function HubFeed() {
  const name = useMemo(() => {
    const known = new Map(CUSTOMERS.map((c) => [addressOf(c).toLowerCase(), c.name]));
    return (a: Address) => known.get(a.toLowerCase()) ?? contractName(a) ?? short(a);
  }, []);

  const [rows, setRows] = useState<Map<string, HubRow>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showAttestations, setShowAttestations] = useState(false);
  const scanned = useRef<bigint | null>(null);

  useEffect(() => {
    let stopped = false;
    let running = false;
    const poll = async () => {
      if (running) return;
      running = true;
      try {
        const latest = await l1.getBlockNumber({ cacheTime: 0 });
        const first = scanned.current == null ? latest - BACKFILL_BLOCKS : scanned.current + 1n;
        const from = latest - first > MAX_CATCH_UP && scanned.current != null ? latest - MAX_CATCH_UP : first;
        const found = await loadHubRows(from > 0n ? from : 0n, latest, name);
        if (stopped) return;
        scanned.current = latest;
        if (found.length) {
          setRows((prev) => {
            const next = new Map(prev);
            for (const row of found) next.set(row.id, row);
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
  }, [name]);

  const shown = [...rows.values()]
    .filter((row) => showAttestations || !row.routine)
    .sort((a, b) => (a.block === b.block ? 0 : a.block > b.block ? -1 : 1))
    .slice(0, SHOWN);

  return (
    <section className="chain-feed panel" aria-labelledby="hub-feed-title">
      <div className="chain-feed-head">
        <div>
          <h2 className="panel-title" id="hub-feed-title">
            What the Hub contract sees (cross-domain routing)
          </h2>
          <p className="chain-feed-sub">
            The Hub on the Monad public network: the encrypted transactions it sequences into the domains, and the MPS protocol messages it routes.
          </p>
        </div>
        <div className="domain-feed-toggles">
          <label className="domain-feed-toggle">
            <input type="checkbox" checked={showAttestations} onChange={(e) => setShowAttestations(e.target.checked)} />
            Include state settlement messages
          </label>
        </div>
      </div>

      {failed && !loaded && <p className="chain-feed-empty">Cannot reach the node.</p>}
      {!failed && !loaded && <p className="chain-feed-empty">Reading the last {BACKFILL_BLOCKS.toString()} blocks…</p>}
      {loaded && shown.length === 0 && <p className="chain-feed-empty">No message has reached the Hub in the last few minutes - send some tokens to a domain using one of the wallets above.</p>}
      {shown.length > 0 && (
        <div className="chain-feed-list" role="table" aria-label="What the Hub contract sees">
          <div className="chain-row chain-row-head typed-row" role="row">
            <span role="columnheader">Time</span>
            <span role="columnheader" title="TX: an encrypted transaction an account sequences. MPS Message: a message the protocol carries, or a state attestation.">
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
          {shown.map((row) => (
            <div key={row.id} className={`chain-row typed-row${row.encrypted ? " encrypted" : ""}${row.routine ? " routine" : ""}`} role="row">
              <span className="chain-time" role="cell" title={`block ${row.block}`}>
                {row.time ? new Date(row.time * 1000).toLocaleTimeString() : `#${row.block}`}
              </span>
              <span className={`tx-type${row.type === "Protocol" ? " protocol" : ""}`} role="cell">
                {row.type === "Protocol" ? (
                  <>
                    MPS
                    <br />
                    Message
                  </>
                ) : (
                  "TX"
                )}
              </span>
              <span className="chain-from" role="cell" title={row.senderAddress}>
                {row.sender}
                {row.origin && <span className="tx-origin">({row.origin})</span>}
              </span>
              <span className="chain-to" role="cell" title={row.recipientAddress}>
                {row.recipient}
                {row.destination && <span className="tx-origin">({row.destination})</span>}
              </span>
              <span className="chain-action" role="cell">
                <span className="chain-action-main">
                  {row.encrypted && <LockGlyph />} {row.action}
                </span>
                {row.detail && <span className="chain-action-detail">{row.detail}</span>}
              </span>
              <span className="chain-hash" role="cell">
                <TxHash hash={row.hash} />
              </span>
              <span className="chain-purpose" role="cell" title={row.purposeFromBrowser ? "Known to this browser, which sent it - the chain shows only ciphertext" : undefined}>
                {row.purpose}
                {row.purposeFromBrowser && <span className="chain-purpose-note">sent from this browser</span>}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
