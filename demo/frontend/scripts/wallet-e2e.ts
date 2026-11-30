// Drives the wallet demo at / in headless Chromium: both companies get test funds (and their
// KYC registrations), then Alder & Co. sends along every kind of route - a swap on Monad, a
// deposit into a bank, a bank payment each way through the pools (KYC round trip with sealed
// messages between the domains), and a withdrawal swapped on Monad - and each must end "Sent".
//
//   (operator service + `npm run dev` or `npm run start` up)  DEMO_URL=http://localhost:5173 npm run e2e:wallets
import { chromium, type Locator } from "playwright";

const URL = process.env.DEMO_URL ?? "http://localhost:5173";
const STEP_TIMEOUT = 400_000;

/** [from, to, amount, recipient]: the ledgers as the wallet's selects name them. */
const ROUTES: [string, string, string, "self" | "counterpart"][] = [
  ["eurL1", "usdL1", "120", "self"], // swap € -> $ at the pool on Monad
  ["usdL1", "usdB", "100", "self"], // deposit $ into Bank B
  ["eurL1", "eurA", "50", "self"], // deposit € into Bank A
  ["usdB", "eurA", "10", "counterpart"], // Bank B pays Bank A through the $ -> € pool
  ["eurA", "usdB", "6", "counterpart"], // Bank A pays Bank B through the € -> $ pool
  ["usdB", "eurL1", "5", "counterpart"], // withdraw $ from Bank B, swap to € on Monad
];

async function idle(wallet: Locator, timeout: number): Promise<void> {
  const page = wallet.page();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const error = await wallet.locator(".error").innerText().catch(() => "");
    if (error) throw new Error(error);
    // Busy while a spinner runs; the form's selects (or, with the form closed, "Get funds and be KYC'ed")
    // are disabled exactly while the wallet is busy. The Send button is no signal: it also stays
    // disabled when the amount left in the form exceeds the new balance.
    const running = await wallet.locator(".wallet-status .spinner").count();
    const form = wallet.locator(".wallet-send select").first();
    const control = (await form.count()) ? form : wallet.locator("button:has-text('Get funds and be KYC')");
    if (!running && !(await control.isDisabled())) return;
    await page.waitForTimeout(1_000);
  }
  throw new Error("timed out");
}

const status = async (wallet: Locator) => (await wallet.locator(".wallet-status").innerText().catch(() => "")).trim();

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  page.on("pageerror", (err) => {
    throw new Error(`page error: ${err.message}`);
  });
  await page.goto(`${URL.replace(/\/$/, "")}/`);
  const [alder, brightline] = [page.locator("section.wallet").nth(0), page.locator("section.wallet").nth(1)];
  await alder.locator("button:has-text('Get funds and be KYC')").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector("section.wallet button")?.hasAttribute("disabled"), undefined, { timeout: 30_000 });

  // Both get funds: the recipient must be KYC-registered at the paying bank's peer.
  await brightline.locator("button:has-text('Get funds and be KYC')").click();
  await alder.locator("button:has-text('Get funds and be KYC')").click();
  await page.waitForTimeout(1_500);
  await Promise.all([idle(alder, STEP_TIMEOUT), idle(brightline, STEP_TIMEOUT)]);
  console.log(`funded: ${await status(alder)} | ${await status(brightline)}`);

  for (const [from, to, amount, recipient] of ROUTES) {
    if (!(await alder.locator(".wallet-send").count())) await alder.locator(".wallet-actions button:has-text('Send')").click();
    const selects = alder.locator(".wallet-send select");
    await selects.nth(0).selectOption(from);
    await selects.nth(1).selectOption(to);
    await alder.locator(".wallet-send input").first().fill(amount);
    await selects.nth(2).selectOption(recipient);
    await page.waitForTimeout(1_500);
    const blocked = await alder.locator(".wallet-send-blocked").innerText().catch(() => "");
    if (blocked) throw new Error(`${from} -> ${to}: ${blocked}`);
    await alder.locator(".wallet-actions button:has-text('Send')").click();
    await page.waitForTimeout(2_000);
    await idle(alder, STEP_TIMEOUT);
    // The status line is gone once a later balance refresh clears it; an error would have thrown.
    const done = await status(alder);
    if (done && !done.includes("Sent")) throw new Error(`${from} -> ${to}: ${done}`);
    console.log(`${from} -> ${to} (${amount}, ${recipient}): ${done || "done"}`);
  }
  console.log("WALLET E2E PASSED");
  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
