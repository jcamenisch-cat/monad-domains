import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isAddress, parseEther, type Address } from "viem";
import { type Identity } from "../lib/account";
import { l1 } from "../lib/chain";
import { NETWORK_NAME } from "../lib/deployment";
import { fmtAmount, onboard, type Step } from "../lib/flows";
import { MonadLogo } from "../MonadLogo";
import DomainFeed from "./DomainFeed";
import HubFeed from "./HubFeed";
import FlowDiagram from "./FlowDiagram";
import ChainFeed from "./TransactionFeed";
import ClassicView, { ClassicFooter } from "./ClassicView";
import { CUSTOMERS, addressOf, identityFor, type Customer } from "./customers";
import { CURRENCY_GROUPS, DESTINATIONS, LEDGERS, balanceOn, costOf, describeRoute, fetchWalletBalances, poolCanSwap, sendRoute, type Ledger, type WalletBalances } from "./send";
import "./demo.css";

function short(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function CopyAddress({ address }: { address: Address }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // clipboard unavailable: the full address is in the tooltip
    }
  };
  return (
    <button type="button" className="wallet-address" onClick={copy} title={`${address} - click to copy`}>
      {copied ? "Copied" : short(address)}
    </button>
  );
}

/** The shared step texts speak to "you"; a wallet shows them for its company. */
function forCompany(text: string, name: string): string {
  return text.replace(/\byour\b/g, `${name}'s`).replace(/\bYour\b/g, `${name}'s`).replace(/\byou\b/gi, name);
}

/** The send form's ledger options, grouped by currency; `only` limits them to these ledgers. */
function LedgerOptions({ only }: { only?: Ledger[] }) {
  return (
    <>
      {CURRENCY_GROUPS.map((group) => {
        const ledgers = group.ledgers.filter((l) => !only || only.includes(l));
        return ledgers.length === 0 ? null : (
          <optgroup key={group.label} label={group.label}>
            {ledgers.map((l) => (
              <option key={l} value={l}>
                {LEDGERS[l].label}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}

interface TokenGroup {
  key: string;
  name: string;
  unit: string;
  holdings: { where: string; kind: string; amount: bigint | undefined }[];
}

/** One line per token with the total; tokens held on several networks expand into one line each. */
function TokenRow({ token, loaded }: { token: TokenGroup; loaded: boolean }) {
  const [open, setOpen] = useState(false);
  const total = token.holdings.reduce((sum, h) => sum + (h.amount ?? 0n), 0n);
  const icon = token.unit === "MON" ? "M" : token.unit;
  const amount = (value: bigint) => (
    <span className="wallet-item-amount">
      {loaded ? fmtAmount(value) : "–"}
      <span className="wallet-row-unit"> {token.unit}</span>
    </span>
  );

  const only = token.holdings.length === 1 ? token.holdings[0] : undefined;
  if (only) {
    return (
      <li className="wallet-item">
        <span className="wallet-icon" aria-hidden>{icon}</span>
        <span className="wallet-item-name">
          {token.name}
          <span className="wallet-item-where">{only.where} · {only.kind}</span>
        </span>
        {amount(total)}
        <span className="wallet-chevron-space" aria-hidden />
      </li>
    );
  }

  return (
    <li className={`wallet-token${open ? " open" : ""}`}>
      <button type="button" className="wallet-item wallet-token-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="wallet-icon" aria-hidden>{icon}</span>
        <span className="wallet-item-name">
          {token.name}
          <span className="wallet-item-where">
            {token.holdings.map((h) => h.where).join(" · ")}
          </span>
        </span>
        {amount(total)}
        <svg className="wallet-chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden>
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul className="wallet-holdings">
          {token.holdings.map((h) => {
            const value = h.amount ?? 0n;
            const share = loaded && total > 0n ? Number((value * 1000n) / total) / 10 : 0;
            return (
              <li key={h.where} className="wallet-holding">
                <span className={`wallet-net-dot${h.kind === "Private domain" ? " private" : ""}`} aria-hidden />
                <span className="wallet-item-name">
                  {h.where}
                  <span className="wallet-item-where">{h.kind}</span>
                </span>
                <span className="wallet-holding-bar" aria-hidden>
                  <span style={{ width: `${share}%` }} />
                </span>
                {amount(value)}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** Who receives: the other company, this company itself (another of its accounts), or any address. */
type RecipientKind = "counterpart" | "self" | "other";

/** What a wallet is doing, shown beside its buttons. */
type Status = { running: boolean; text: string; title?: string };

function Wallet({ customer, counterpart }: { customer: Customer; counterpart: Customer }) {
  const [identity] = useState<Identity>(() => identityFor(customer));
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [from, setFrom] = useState<Ledger>("eurL1");
  const [to, setTo] = useState<Ledger>("eurA");
  const [amount, setAmount] = useState("10");
  const [recipientKind, setRecipientKind] = useState<RecipientKind>("counterpart");
  const [recipientInput, setRecipientInput] = useState("");
  const address = identity.domain.address;
  /** The deployed pool swaps € -> $ on Monad directly (else that route goes through the banks). */
  const [directSwap, setDirectSwap] = useState(false);
  useEffect(() => {
    void poolCanSwap().then(setDirectSwap);
  }, []);
  const counterpartAddress = useMemo(() => addressOf(counterpart), [counterpart]);

  const refreshing = useRef(false);
  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      setBalances(await fetchWalletBalances(identity));
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      refreshing.current = false;
    }
  }, [identity]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 3_000);
    return () => clearInterval(t);
  }, [refresh]);

  const getFunds = async () => {
    setBusy(true);
    setError(null);
    try {
      await onboard(identity, (s: Step) => {
        setStatus({ running: s.status === "running", text: forCompany(s.title, customer.name), title: forCompany(s.detail, customer.name) });
        void refresh();
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  // Changing the source keeps the destination if it is still reachable, else the first one that is.
  const chooseFrom = (next: Ledger) => {
    setFrom(next);
    if (!DESTINATIONS[next].includes(to)) setTo(DESTINATIONS[next][0]!);
  };

  const b = balances;
  const amountWei = useMemo(() => {
    try {
      const v = parseEther(amount);
      return v > 0n ? v : null;
    } catch {
      return null;
    }
  }, [amount]);
  const recipient: Address | null =
    recipientKind === "counterpart"
      ? counterpartAddress
      : recipientKind === "self"
        ? address
        : isAddress(recipientInput.trim())
          ? (recipientInput.trim() as Address)
          : null;
  const recipientName = recipientKind === "counterpart" ? counterpart.name : recipientKind === "self" ? `${customer.name} (own account)` : recipient ? short(recipient) : "…";
  const fromUnit = LEDGERS[from].unit;
  const toUnit = LEDGERS[to].unit;
  const cost = amountWei != null ? costOf(from, to, amountWei) : null;
  const hasGas = b != null && b.mon > 10n ** 16n;
  const covered = b != null && cost != null && balanceOn(from, b) >= cost;
  const pointless = from === to && recipient != null && recipient.toLowerCase() === address.toLowerCase();
  // Why Send is greyed out, in the order a person would fix it; empty when it can be pressed.
  const blockers: string[] = [];
  if (offline) blockers.push("The node cannot be reached.");
  else if (busy) blockers.push("Wait until the current transaction is done.");
  else if (!b) blockers.push("Balances are still loading.");
  else {
    if (amountWei == null) blockers.push("Enter an amount above 0.");
    if (recipient == null) blockers.push(recipientInput.trim() === "" ? "Enter the recipient's address." : "That is not an address.");
    if (pointless) blockers.push("That is the same account - choose another recipient or destination.");
    if (cost != null && !covered) blockers.push(`Not enough: ${fmtAmount(balanceOn(from, b))} ${fromUnit} at ${LEDGERS[from].label}.`);
    if (!hasGas) blockers.push("No MON for gas - get test funds first.");
  }
  const canSend = blockers.length === 0;

  const send = async () => {
    if (!b || amountWei == null || recipient == null) return;
    setBusy(true);
    setError(null);
    const what = `${fmtAmount(amountWei)} ${toUnit} to ${recipientName} at ${LEDGERS[to].label}`;
    setStatus({ running: true, text: `Sending ${what}…` });
    try {
      const hash = await sendRoute(identity, from, to, recipient, amountWei, (text, running, detail) => {
        setStatus({ running, text: forCompany(text, customer.name), title: detail && forCompany(detail, customer.name) });
        void refresh();
      });
      setStatus({ running: false, text: `Sent ${what}`, title: hash });
    } catch (err) {
      setStatus(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const needsFunds = b != null && (b.mon <= 10n ** 16n || b.userTierA === 0);
  // Each token once, with its total; expanding it shows where the tokens are held.
  const tokens: TokenGroup[] = [
    {
      key: "eur",
      name: "Euro",
      unit: "€",
      holdings: [
        { where: "Bank A", kind: "Private domain", amount: b?.userEurOnA },
        { where: "Monad", kind: "Public network", amount: b?.eurL1 },
      ],
    },
    {
      key: "usd",
      name: "US Dollar",
      unit: "$",
      holdings: [
        { where: "Bank B", kind: "Private domain", amount: b?.userUsdOnB },
        { where: "Monad", kind: "Public network", amount: b?.usdL1 },
      ],
    },
    { key: "mon", name: "Monad", unit: "MON", holdings: [{ where: "Monad", kind: "Gas", amount: b?.mon }] },
  ];

  return (
    <section className="wallet panel" aria-label={`${customer.name} wallet`}>
      <header className="wallet-head">
        <div>
          <h2 className="wallet-name">{customer.name}</h2>
          <p className="wallet-kind">{customer.kind}</p>
        </div>
        <CopyAddress address={address} />
      </header>

      <ul className="wallet-list">
        {tokens.map((t) => (
          <TokenRow key={t.key} token={t} loaded={b != null} />
        ))}
      </ul>

      {sending && (
        <div className="wallet-send">
          <label className="wallet-field">
            <span className="field-label">From</span>
            <select value={from} onChange={(e) => chooseFrom(e.target.value as Ledger)} disabled={busy}>
              <LedgerOptions />
            </select>
          </label>
          <span className="wallet-arrow" aria-hidden>
            →
          </span>
          <label className="wallet-field">
            <span className="field-label">To</span>
            <select value={to} onChange={(e) => setTo(e.target.value as Ledger)} disabled={busy}>
              <LedgerOptions only={DESTINATIONS[from]} />
            </select>
          </label>
          <label className="wallet-field">
            <span className="field-label">
              Amount
              {cost != null && cost !== amountWei && (
                <span className="field-help">
                  costs {fmtAmount(cost)} {fromUnit}
                </span>
              )}
            </span>
            <span className="field-box">
              <input value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} inputMode="decimal" spellCheck={false} />
              <span className="field-unit">{toUnit}</span>
            </span>
          </label>
          <label className="wallet-field wallet-field-wide">
            <span className="field-label">Recipient</span>
            <select value={recipientKind} onChange={(e) => setRecipientKind(e.target.value as RecipientKind)} disabled={busy}>
              <option value="counterpart">{counterpart.name}</option>
              <option value="self">{customer.name} (own account)</option>
              <option value="other">Another address…</option>
            </select>
          </label>
          {recipientKind === "other" && (
            <label className="wallet-field wallet-field-wide">
              <span className="field-label">Address</span>
              <span className="field-box">
                <input value={recipientInput} onChange={(e) => setRecipientInput(e.target.value)} disabled={busy} placeholder="0x…" spellCheck={false} />
              </span>
            </label>
          )}
          <p className="wallet-send-note">{describeRoute(from, to, directSwap)}</p>
          {blockers.length > 0 && !busy && (
            <p className="wallet-send-blocked" id={`send-blocked-${customer.id}`} role="status">
              <span className="wallet-send-blocked-label">Can't send yet:</span> {blockers.join(" ")}
            </p>
          )}
        </div>
      )}

      <div className="wallet-actions">
        {sending ? (
          <>
            <button
              className="btn primary"
              onClick={send}
              disabled={!canSend}
              title={canSend ? undefined : blockers.join(" ")}
              aria-describedby={canSend || busy ? undefined : `send-blocked-${customer.id}`}
            >
              Send
            </button>
            <button className="btn ghost" onClick={() => setSending(false)} disabled={busy}>
              Close
            </button>
          </>
        ) : (
          <>
            <button className={`btn${needsFunds ? " primary" : ""}`} onClick={getFunds} disabled={busy || offline || !b}>
              Get funds and be KYC'ed
            </button>
            <button
              className={`btn${needsFunds ? "" : " primary"}`}
              onClick={() => setSending(true)}
              disabled={busy || offline || !b}
              title={offline ? "The node cannot be reached." : busy ? "Wait until the current transaction is done." : !b ? "Balances are still loading." : undefined}
            >
              Send
            </button>
          </>
        )}
      </div>
      {/* below the buttons, with its line always reserved, so the buttons never move */}
      <div className="wallet-status-line">
        {offline && <span className="wallet-status error-text">node unreachable</span>}
        {!offline && status && (
          <span className="wallet-status" title={status.title ?? status.text}>
            {status.running ? <span className="spinner" /> : "✓"} {status.text}
          </span>
        )}
      </div>
      {error && <div className="error">{error}</div>}
    </section>
  );
}

export default function App() {
  const [block, setBlock] = useState<bigint | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const poll = async () => {
      try {
        setBlock(await l1.getBlockNumber({ cacheTime: 0 }));
        setOffline(false);
      } catch {
        setOffline(true);
      }
    };
    void poll();
    const t = setInterval(() => void poll(), 2_500);
    return () => clearInterval(t);
  }, []);

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <MonadLogo className="brand-logo" />
          <span className="brand-product">Private Settlement Domains</span>
        </div>
        <nav className="topnav" aria-label="Sections">
          <a href="#transact">Transact</a>
          <a href="#explorer">Live Transactions</a>
          <a href="#message-flows">Message flows</a>
        </nav>
        <div className="badges">
          <div className={`node-badge${offline ? " offline" : ""}`}>
            <span className="pulse" />
            <span>
              {offline ? (
                "node unreachable"
              ) : (
                <>
                  {NETWORK_NAME.toLowerCase()} · block <strong>{block?.toString() ?? "…"}</strong>
                </>
              )}
            </span>
          </div>
        </div>
      </header>
      <div className="page wallets-page">
        <header className="masthead">
          <h1 className="title">
            Cross-Domain Payments using Shared Liquidity FX
          </h1>
        </header>
        <div id="access-control" className="section-anchor">
          <h2 className="section-heading">Private Settlement Domains Control Who Sees What</h2>
          <ClassicView />
        </div>
        <h2 className="section-heading" id="transact">
          Use these wallets to make payments and see the resulting <a href="#explorer">live transactions</a>
        </h2>
        <main className="split">
          {CUSTOMERS.map((c) => (
            <Wallet key={c.id} customer={c} counterpart={CUSTOMERS.find((o) => o.id !== c.id)!} />
          ))}
        </main>
        <div id="explorer" className="section-anchor">
          <h2 className="section-heading">Live Transactions - All Private Settlement Domain Traffic is Encrypted</h2>
          <ChainFeed />
          <HubFeed />
          <div className="domain-feeds">
            <DomainFeed zone="A" />
            <DomainFeed zone="B" />
          </div>
        </div>
        <div id="message-flows" className="section-anchor">
          <h2 className="section-heading">Message Flows</h2>
          <FlowDiagram />
        </div>
        <ClassicFooter />
      </div>
    </>
  );
}
