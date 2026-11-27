import type { Hex } from "viem";

/**
 * What this browser's own encrypted transactions were for, by Monad transaction hash. The
 * chain shows only ciphertext; the sender knows what it sent, so the transaction view can
 * explain it to the person who sent it. Kept in this browser only (both demo companies'
 * keys live here too); without storage it lasts until the page reloads.
 */
const STORAGE = "psd.demo.purposes";
const KEEP = 500;

const purposes = new Map<string, string>(load());

function load(): [string, string][] {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE) ?? "[]") as unknown;
    return Array.isArray(stored) ? (stored.filter((e) => Array.isArray(e) && e.length === 2) as [string, string][]) : [];
  } catch {
    return [];
  }
}

export function recordPurpose(hash: Hex, purpose: string): void {
  purposes.set(hash.toLowerCase(), purpose);
  try {
    localStorage.setItem(STORAGE, JSON.stringify([...purposes].slice(-KEEP)));
  } catch {
    // storage unavailable: kept for this visit only
  }
}

export function recordedPurpose(hash: Hex): string | undefined {
  return purposes.get(hash.toLowerCase());
}
