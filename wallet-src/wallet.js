// SolScope wallet layer (non-custodial). Bundled with esbuild into public/vendor/wallet.js.
// Never creates, stores or asks for private keys / seed phrases. Users sign in their own wallet.
import { Buffer } from "buffer";
import { Connection, VersionedTransaction, PublicKey, TransactionInstruction, TransactionMessage, SystemProgram } from "@solana/web3.js";
import { WalletReadyState, isWalletAdapterCompatibleStandardWallet } from "@solana/wallet-adapter-base";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
import { getWallets } from "@wallet-standard/app";
import { SolanaMobileWalletAdapter, createDefaultAddressSelector, createDefaultAuthorizationResultCache, createDefaultWalletNotFoundHandler } from "@solana-mobile/wallet-adapter-mobile";
import nacl from "tweetnacl";
import bs58 from "bs58";

const origin = location.origin;
export const connection = new Connection(origin + "/api/rpc", { commitment: "confirmed", disableRetryOnRateLimit: false });
const isAndroid = /android/i.test(navigator.userAgent);
const isMobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);

// ---------- adapters ----------
const adapters = new Map(); // name -> adapter
function addAdapter(a) { if (!adapters.has(a.name)) adapters.set(a.name, a); }
function refreshStandard() {
  try {
    for (const w of getWallets().get()) {
      if (!isWalletAdapterCompatibleStandardWallet(w)) continue;
      if (adapters.has(w.name) && !(adapters.get(w.name) instanceof StandardWalletAdapter)) adapters.delete(w.name); // prefer standard impl
      if (!adapters.has(w.name)) adapters.set(w.name, new StandardWalletAdapter({ wallet: w }));
    }
  } catch {}
}
refreshStandard();
try { getWallets().on("register", () => { refreshStandard(); emit(); }); } catch {}
addAdapter(new PhantomWalletAdapter());
addAdapter(new SolflareWalletAdapter());
if (isAndroid) {
  addAdapter(new SolanaMobileWalletAdapter({
    addressSelector: createDefaultAddressSelector(),
    appIdentity: { name: "SolScope", uri: origin, icon: "/icons/icon-192.png" },
    authorizationResultCache: createDefaultAuthorizationResultCache(),
    chain: "solana:mainnet",
    onWalletNotFound: createDefaultWalletNotFoundHandler(),
  }));
}

// ---------- state ----------
const listeners = new Set();
const state = { adapter: null, publicKey: null, kind: null }; // kind: "adapter" | "phantom-deeplink"
function emit() { for (const l of listeners) try { l(api.status()); } catch {} }

// ---------- Phantom deeplink (for in-app browsers / Android TWA / Telegram without an injected wallet) ----------
const DL_KEY = "solscope.phantom.dl.v1"; // stores only a throwaway session ENCRYPTION keypair + Phantom session token, never wallet keys
function dlLoad() { try { return JSON.parse(localStorage.getItem(DL_KEY)) || {}; } catch { return {}; } }
function dlSave(v) { localStorage.setItem(DL_KEY, JSON.stringify(v)); }
function dlKeypair() {
  const s = dlLoad();
  if (s.dappSecret) return { publicKey: bs58.decode(s.dappPublic), secretKey: bs58.decode(s.dappSecret) };
  const kp = nacl.box.keyPair();
  dlSave({ ...s, dappPublic: bs58.encode(kp.publicKey), dappSecret: bs58.encode(kp.secretKey) });
  return kp;
}
function dlShared() { const s = dlLoad(); if (!s.phantomPub) return null; return nacl.box.before(bs58.decode(s.phantomPub), bs58.decode(s.dappSecret)); }
function dlEncrypt(obj) { const nonce = nacl.randomBytes(24); const data = nacl.box.after(Buffer.from(JSON.stringify(obj)), nonce, dlShared()); return { nonce: bs58.encode(nonce), payload: bs58.encode(data) }; }
function dlDecrypt(data, nonce, shared) { const d = nacl.box.open.after(bs58.decode(data), bs58.decode(nonce), shared); if (!d) throw new Error("Could not decrypt Phantom response"); return JSON.parse(Buffer.from(d).toString("utf8")); }
function redirect(kind, extra = {}) { const u = new URL(origin + "/"); u.searchParams.set("phantom", kind); for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v); return u.toString(); }
const phantomDeeplink = {
  connect(returnToken) {
    const kp = dlKeypair();
    const p = new URLSearchParams({ app_url: origin, dapp_encryption_public_key: bs58.encode(kp.publicKey), redirect_link: redirect("connect", returnToken ? { t: returnToken } : {}), cluster: "mainnet-beta" });
    location.href = "https://phantom.app/ul/v1/connect?" + p;
  },
  signTransaction(base64Tx, returnToken) {
    const s = dlLoad(); if (!s.session) throw new Error("Phantom is not connected");
    const tx = Buffer.from(base64Tx, "base64");
    const { nonce, payload } = dlEncrypt({ transaction: bs58.encode(tx), session: s.session });
    const p = new URLSearchParams({ dapp_encryption_public_key: s.dappPublic, nonce, redirect_link: redirect("sign", returnToken ? { t: returnToken } : {}), payload });
    location.href = "https://phantom.app/ul/v1/signTransaction?" + p;
  },
  disconnect() { const s = dlLoad(); dlSave({ dappPublic: s.dappPublic, dappSecret: s.dappSecret }); },
  // Call on page load. Returns null or { kind, token, publicKey?, signedTx?, error? }
  handleRedirect() {
    const u = new URL(location.href); const kind = u.searchParams.get("phantom"); if (!kind) return null;
    const token = u.searchParams.get("t") || null;
    const clean = () => { const c = new URL(location.href); ["phantom", "t", "phantom_encryption_public_key", "nonce", "data", "errorCode", "errorMessage"].forEach((k) => c.searchParams.delete(k)); history.replaceState(null, "", c.pathname + (c.search || "") + (token ? "#/t/" + token : c.hash)); };
    try {
      if (u.searchParams.get("errorCode")) return { kind, token, error: u.searchParams.get("errorMessage") || "Request rejected in Phantom" };
      if (kind === "connect") {
        const s = dlLoad(); const pp = u.searchParams.get("phantom_encryption_public_key");
        const shared = nacl.box.before(bs58.decode(pp), bs58.decode(s.dappSecret));
        const d = dlDecrypt(u.searchParams.get("data"), u.searchParams.get("nonce"), shared);
        dlSave({ ...s, phantomPub: pp, session: d.session, publicKey: d.public_key });
        state.kind = "phantom-deeplink"; state.adapter = null; state.publicKey = new PublicKey(d.public_key); emit();
        return { kind, token, publicKey: d.public_key };
      }
      if (kind === "sign") {
        const d = dlDecrypt(u.searchParams.get("data"), u.searchParams.get("nonce"), dlShared());
        return { kind, token, signedTx: Buffer.from(bs58.decode(d.transaction)).toString("base64") };
      }
    } catch (e) { return { kind, token, error: e.message }; }
    finally { clean(); }
    return null;
  },
};
{ const s = dlLoad(); if (s.session && s.publicKey) { state.kind = "phantom-deeplink"; state.publicKey = new PublicKey(s.publicKey); } }

// ---------- public API ----------
const api = {
  isMobile, isAndroid,
  hasInjected() { return [...adapters.values()].some((a) => a.readyState === WalletReadyState.Installed && !(a instanceof SolanaMobileWalletAdapter)); },
  list() {
    refreshStandard();
    const out = [...adapters.values()].map((a) => ({ name: a.name, icon: a.icon, ready: a.readyState, installed: a.readyState === WalletReadyState.Installed || a.readyState === WalletReadyState.Loadable, mobile: a instanceof SolanaMobileWalletAdapter }));
    const want = ["Phantom", "Solflare", "Backpack"];
    if (!out.some((w) => w.name === "Backpack")) out.push({ name: "Backpack", icon: "https://backpack.app/favicon.ico", ready: WalletReadyState.NotDetected, installed: false, url: "https://backpack.app/download" });
    out.sort((a, b) => (b.installed - a.installed) || ((want.indexOf(a.name) + 99) % 99 - (want.indexOf(b.name) + 99) % 99));
    return out;
  },
  status() { return { connected: !!state.publicKey, publicKey: state.publicKey ? state.publicKey.toBase58() : null, wallet: state.kind === "phantom-deeplink" ? "Phantom (app)" : state.adapter ? state.adapter.name : null, kind: state.kind }; },
  onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  async connect(name) {
    const a = adapters.get(name);
    if (!a) throw new Error(name + " not available");
    if (a.readyState === WalletReadyState.NotDetected && !(a instanceof SolanaMobileWalletAdapter)) { window.open(a.url, "_blank"); throw new Error(name + " is not installed"); }
    await a.connect();
    state.adapter = a; state.kind = "adapter"; state.publicKey = a.publicKey;
    a.on("disconnect", () => { if (state.adapter === a) { state.adapter = null; state.publicKey = null; state.kind = null; emit(); } });
    a.on("connect", (pk) => { if (state.adapter === a) { state.publicKey = pk; emit(); } });
    emit(); return api.status();
  },
  phantomDeeplink,
  async disconnect() {
    if (state.kind === "phantom-deeplink") phantomDeeplink.disconnect();
    if (state.adapter) try { await state.adapter.disconnect(); } catch {}
    state.adapter = null; state.publicKey = null; state.kind = null; emit();
  },
  // Build an unsigned tx that creates (idempotently) the wSOL associated token account of `owner`; payer = connected wallet.
  async buildCreateWsolAtaTx(owner) {
    if (!state.publicKey) throw new Error("Connect a wallet first");
    const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"), TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), MINT = new PublicKey("So11111111111111111111111111111111111111112");
    const own = new PublicKey(owner);
    const [ata] = PublicKey.findProgramAddressSync([own.toBuffer(), TOKEN.toBuffer(), MINT.toBuffer()], ATA);
    const ix = new TransactionInstruction({ programId: ATA, data: Buffer.from([1]), keys: [
      { pubkey: state.publicKey, isSigner: true, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: own, isSigner: false, isWritable: false }, { pubkey: MINT, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN, isSigner: false, isWritable: false } ] });
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({ payerKey: state.publicKey, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message();
    return { tx: Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64"), ata: ata.toBase58() };
  },
  // Sign + send a base64 v0 transaction from Jupiter. For deeplink sessions this redirects to Phantom and never returns.
  async signAndSend(base64Tx, returnToken) {
    if (state.kind === "phantom-deeplink") { phantomDeeplink.signTransaction(base64Tx, returnToken); return new Promise(() => {}); }
    if (!state.adapter) throw new Error("Connect a wallet first");
    const tx = VersionedTransaction.deserialize(Buffer.from(base64Tx, "base64"));
    return state.adapter.sendTransaction(tx, connection, { skipPreflight: false, maxRetries: 3, preflightCommitment: "confirmed" });
  },
};
window.SolWallet = api;
window.dispatchEvent(new Event("solwallet-ready"));
export default api;
