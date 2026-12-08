// Non-custodial swap backend: Jupiter (Metis Swap API v1) quote + unsigned swap tx, RPC proxy.
// The server never holds or sees private keys; users sign in their own wallet.
import crypto from "node:crypto";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const JUP = (process.env.JUP_API_BASE || "https://api.jup.ag/swap/v1").replace(/\/$/, "");
const JUP_KEY = process.env.JUP_API_KEY || "";
// Platform fee: 0.5% (50 bps), always collected in SOL (wSOL) into FEE_WALLET's wSOL token account.
const FEE_BPS = Math.max(0, Math.min(200, Number(process.env.PLATFORM_FEE_BPS ?? 50)));
const FEE_WALLET = (process.env.FEE_WALLET || "").trim();
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// ---------- base58 + ed25519 on-curve check + PDA (to derive FEE_WALLET's wSOL ATA without deps) ----------
const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(s) { let n = 0n; for (const c of s) { const i = ALPH.indexOf(c); if (i < 0) throw new Error("bad base58"); n = n * 58n + BigInt(i); } const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c === "1") bytes.unshift(0); else break; } return Buffer.from(bytes); }
function b58encode(buf) { let n = BigInt("0x" + (Buffer.from(buf).toString("hex") || "0")); let s = ""; while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n /= 58n; } for (const b of buf) { if (b === 0) s = "1" + s; else break; } return s; }
const P = 2n ** 255n - 19n; const D = (-121665n * modinv(121666n)) % P;
function mod(a) { return ((a % P) + P) % P; }
function modpow(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; }
function modinv(a) { return modpow(a, P - 2n); }
function isOnCurve(bytes) {
  const b = Buffer.from(bytes); const sign = b[31] >> 7; b[31] &= 0x7f;
  const y = BigInt("0x" + Buffer.from(b).reverse().toString("hex")); if (y >= P) return false;
  const y2 = y * y % P; const u = mod(y2 - 1n); const v = mod(D * y2 + 1n);
  const x2 = u * modinv(v) % P; if (x2 === 0n) return sign === 0;
  let x = modpow(x2, (P + 3n) / 8n); if (mod(x * x - x2) !== 0n) { x = x * modpow(2n, (P - 1n) / 4n) % P; if (mod(x * x - x2) !== 0n) return false; }
  return true;
}
function findPda(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash("sha256").update(Buffer.concat([...seeds, Buffer.from([bump]), b58decode(programId), Buffer.from("ProgramDerivedAddress")])).digest();
    if (!isOnCurve(h)) return b58encode(h);
  }
  throw new Error("no PDA");
}
export function ataOf(owner, mint, tokenProgram = TOKEN_PROGRAM) { return findPda([b58decode(owner), b58decode(tokenProgram), b58decode(mint)], ATA_PROGRAM); }

// ---------- RPC ----------
export async function rpc(method, params, timeout = 15000, tries = 3) {
  for (let i = 1; ; i++) {
    try { return await rpcOnce(method, params, timeout); }
    catch (e) { if (i >= tries || !/too many requests|429|rate/i.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 700 * i)); }
  }
}
async function rpcOnce(method, params, timeout) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(RPC, { method: "POST", signal: ctl.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if (r.status === 429) throw new Error("429 Too many requests (public RPC); set SOLANA_RPC_URL");
    const d = await r.json(); if (d.error) throw Object.assign(new Error(d.error.message || "rpc error"), { rpc: d.error }); return d.result;
  } finally { clearTimeout(t); }
}
const RPC_ALLOW = new Set(["getBalance", "getLatestBlockhash", "getSignatureStatuses", "getTokenAccountsByOwner", "getAccountInfo", "sendTransaction", "simulateTransaction", "getBlockHeight", "getSlot", "getFeeForMessage", "getMinimumBalanceForRentExemption", "getRecentPrioritizationFees", "isBlockhashValid", "getTransaction", "getEpochInfo", "getMultipleAccounts", "getTokenAccountBalance", "getGenesisHash", "getVersion"]);
export async function rpcProxy(body) {
  const one = async (req) => {
    if (!req || !RPC_ALLOW.has(req.method)) return { jsonrpc: "2.0", id: req && req.id, error: { code: -32601, message: "method not allowed" } };
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
    try { const r = await fetch(RPC, { method: "POST", signal: ctl.signal, headers: { "content-type": "application/json" }, body: JSON.stringify(req) }); return await r.json(); }
    finally { clearTimeout(t); }
  };
  return Array.isArray(body) ? Promise.all(body.slice(0, 10).map(one)) : one(body);
}

// ---------- fee account ----------
const fee = { enabled: false, bps: FEE_BPS, wallet: FEE_WALLET || null, account: null, reason: "" };
async function checkFee() {
  if (!FEE_WALLET) { fee.enabled = false; fee.reason = "FEE_WALLET not set"; return; }
  if (!ADDR.test(FEE_WALLET) || FEE_BPS <= 0) { fee.enabled = false; fee.reason = "invalid FEE_WALLET or fee bps"; return; }
  try {
    const acct = ataOf(FEE_WALLET, SOL_MINT);
    const info = await rpc("getAccountInfo", [acct, { encoding: "jsonParsed" }]);
    const ok = info && info.value && info.value.data?.parsed?.info?.mint === SOL_MINT && info.value.data?.parsed?.info?.owner === FEE_WALLET;
    fee.account = acct; fee.enabled = !!ok; fee.reason = ok ? "" : "wSOL token account for FEE_WALLET does not exist yet";
  } catch (e) { fee.enabled = false; fee.reason = "fee account check failed: " + e.message; }
}
checkFee(); setInterval(checkFee, 10 * 60e3).unref();
export function feeStatus() { return { ...fee }; }
let lastRecheck = 0;
export async function recheckFee() { if (Date.now() - lastRecheck > 10e3) { lastRecheck = Date.now(); await checkFee(); } return feeStatus(); }

// ---------- Jupiter ----------
// Keyless Jupiter endpoints are rate-limited per IP; retry once and fall back between the two public hosts.
const JUP_FALLBACK = (process.env.JUP_API_FALLBACK ?? (JUP_KEY ? "" : "https://lite-api.jup.ag/swap/v1")).replace(/\/$/, "");
async function jup(path, opts = {}) {
  const bases = [JUP, JUP_FALLBACK, JUP].filter(Boolean);
  let last;
  for (let i = 0; i < bases.length; i++) {
    try { return await jupOnce(bases[i], path, opts); }
    catch (e) { last = e; if (e.status !== 429 && e.status !== 502) throw e; await new Promise((r) => setTimeout(r, 400 * (i + 1))); }
  }
  throw last;
}
async function jupOnce(base, path, opts = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(base + path, { ...opts, signal: ctl.signal, headers: { "content-type": "application/json", ...(JUP_KEY && base === JUP ? { "x-api-key": JUP_KEY } : {}), ...(opts.headers || {}) } });
    const text = await r.text(); let d = {}; try { d = JSON.parse(text); } catch { d = { error: text.slice(0, 120) || `jupiter ${r.status}` }; }
    if (!r.ok || d.error) throw Object.assign(new Error(d.error || d.message || `jupiter ${r.status}`), { status: r.status === 429 || /too many requests/i.test(text) ? 429 : r.status >= 500 ? 502 : 400 });
    return d;
  } finally { clearTimeout(t); }
}
const PRIORITY = { normal: { level: "medium", max: 1_000_000 }, fast: { level: "high", max: 4_000_000 }, turbo: { level: "veryHigh", max: 10_000_000 } };

// side: "buy" (SOL -> token) | "sell" (token -> SOL); amount: raw integer string of the input
export async function quote({ side, mint, amount, slippage, user }) {
  if (!ADDR.test(mint || "") || mint === SOL_MINT) throw Object.assign(new Error("invalid token"), { status: 400 });
  if (!/^\d{1,20}$/.test(String(amount)) || BigInt(amount) <= 0n) throw Object.assign(new Error("invalid amount"), { status: 400 });
  const auto = !slippage || slippage === "auto";
  const bps = auto ? 300 : Math.max(10, Math.min(5000, Math.round(Number(slippage) * 100)));
  const q = new URLSearchParams({ inputMint: side === "sell" ? mint : SOL_MINT, outputMint: side === "sell" ? SOL_MINT : mint, amount: String(amount), slippageBps: String(bps), swapMode: "ExactIn", restrictIntermediateTokens: "true", instructionVersion: "V2" });
  // no fee when the fee wallet trades itself (its wSOL account would be closed by wrapAndUnwrapSol)
  const feeOn = fee.enabled && user !== FEE_WALLET;
  if (feeOn) q.set("platformFeeBps", String(fee.bps));
  const d = await jup("/quote?" + q);
  return { quote: d, auto, slippageBps: bps, fee: { enabled: feeOn, bps: feeOn ? fee.bps : 0, amount: d.platformFee?.amount || "0", mint: SOL_MINT } };
}

export async function buildSwap({ quoteResponse, userPublicKey, priority = "fast", auto = true }) {
  if (!ADDR.test(userPublicKey || "")) throw Object.assign(new Error("invalid wallet"), { status: 400 });
  if (!quoteResponse || !quoteResponse.routePlan) throw Object.assign(new Error("missing quote"), { status: 400 });
  if (![quoteResponse.inputMint, quoteResponse.outputMint].includes(SOL_MINT)) throw Object.assign(new Error("only SOL pairs supported"), { status: 400 });
  const quotedFee = Number(quoteResponse.platformFee?.feeBps || 0);
  const pr = PRIORITY[priority] || PRIORITY.fast;
  const body = {
    quoteResponse, userPublicKey, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: pr.max, priorityLevel: pr.level } },
  };
  if (auto) body.dynamicSlippage = true;
  if (quotedFee > 0) {
    if (!fee.enabled || quotedFee !== fee.bps || userPublicKey === FEE_WALLET) throw Object.assign(new Error("fee config changed, refresh the quote"), { status: 409 });
    body.feeAccount = fee.account;
  }
  const d = await jup("/swap", { method: "POST", body: JSON.stringify(body) });
  return { swapTransaction: d.swapTransaction, lastValidBlockHeight: d.lastValidBlockHeight, prioritizationFeeLamports: d.prioritizationFeeLamports, computeUnitLimit: d.computeUnitLimit, dynamicSlippageReport: d.dynamicSlippageReport || null, simulationError: d.simulationError || null };
}

export async function simulate(base64Tx) {
  const r = await rpc("simulateTransaction", [base64Tx, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "processed" }], 20000);
  const v = r.value || {};
  return { ok: !v.err, err: v.err || null, unitsConsumed: v.unitsConsumed || null, logs: (v.logs || []).slice(-12) };
}

export async function send(base64Tx) {
  const sig = await rpc("sendTransaction", [base64Tx, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 }], 20000);
  return { signature: sig };
}

const balCache = new Map();
export async function balances(owner, mint) {
  if (!ADDR.test(owner || "")) throw Object.assign(new Error("invalid wallet"), { status: 400 });
  const k = owner + ":" + mint; const c = balCache.get(k);
  if (c && Date.now() - c.t < 4000) return c.v;
  const v = await balancesUncached(owner, mint); balCache.set(k, { t: Date.now(), v });
  if (balCache.size > 500) balCache.clear();
  return v;
}
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const decCache = new Map();
// Light-weight: reads the owner's associated token accounts (classic + Token-2022) instead of the heavy getTokenAccountsByOwner.
async function balancesUncached(owner, mint) {
  const hasMint = ADDR.test(mint || "");
  const atas = hasMint ? [ataOf(owner, mint, TOKEN_PROGRAM), ataOf(owner, mint, TOKEN_2022)] : [];
  const [sol, accs] = await Promise.all([
    rpc("getBalance", [owner, { commitment: "confirmed" }]),
    hasMint ? rpc("getMultipleAccounts", [atas, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 64, length: 8 } }]) : null,
  ]);
  let raw = 0n;
  for (const a of accs?.value || []) { if (!a) continue; const b = Buffer.from(a.data[0], "base64"); if (b.length >= 8) raw += b.readBigUInt64LE(0); }
  let decimals = hasMint ? decCache.get(mint) ?? null : null;
  if (hasMint && decimals === null) { try { decimals = await mintDecimals(mint); if (decimals !== null) decCache.set(mint, decimals); } catch {} }
  return { sol: sol.value, token: { raw: raw.toString(), decimals } };
}

export async function mintDecimals(mint) {
  const mi = await rpc("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
  return mi?.value?.data?.parsed?.info?.decimals ?? null;
}
