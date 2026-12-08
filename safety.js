// Safety scoring. Thresholds mirror the "safe mode" rules of the user's meme trading bot
// (rug check + X/social check), using GMGN fields, with RugCheck as a fallback/extra source.
export const RULES = {
  max_top10_rate: 0.25, max_dev_hold_rate: 0.03, max_tax: 0.05, max_rug_ratio: 0.2,
  max_insider_rate: 0.1, max_sniper_rate: 0.2, max_bundler_rate: 0.3, max_bot_degen_rate: 0.6,
  serial_creator_min_launches: 50, serial_creator_max_open_ratio: 0.05, migrated_min_lp_burn_or_lock: 0.9,
  // social
  max_rename_count: 2, max_handle_token_count: 5, min_followers: 300, famous_followers: 500000,
};
const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const truthy = (v) => v === true || v === 1 || v === "1" || v === "true" || v === "True";
const falsy = (v) => v === false || v === 0 || v === "0" || v === "false" || v === "False";
const pct = (x, d = 1) => (x * 100).toFixed(d).replace(/\.0$/, "") + "%";
const words = (x) => new Set(((x || "").toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 3));
const first = (...v) => { for (const x of v) if (x !== undefined && x !== null && x !== "") return x; return null; };

export function computeSafety({ token, info, sec, rc, listItem }) {
  const checks = [];
  const add = (group, key, status, label, detail, critical = false) => checks.push({ group, key, status, label, detail, critical });
  const stat = info?.stat || {}; const dev = info?.dev || {}; const li = listItem || {};
  const rcRisks = (rc?.risks || []).map((r) => ({ name: r.name || "", level: r.level || "", value: r.value || "", description: r.description || "" }));
  const rcHas = (re) => rcRisks.find((r) => re.test(r.name));

  // 1. Mint authority
  {
    const v = first(sec?.renounced_mint, li.renounced_mint);
    const rcBad = rcHas(/mint authority/i);
    if (v !== null ? falsy(v) : !!rcBad) add("Contract", "mint", "fail", "Mint authority NOT renounced", "Creator can mint more tokens and dilute holders.", true);
    else if (v !== null || rc) add("Contract", "mint", "pass", "Mint authority renounced", "No one can mint new supply.");
    else add("Contract", "mint", "info", "Mint authority unknown", "Security data unavailable.");
  }
  // 2. Freeze authority
  {
    const v = first(sec?.renounced_freeze_account, li.renounced_freeze_account);
    const rcBad = rcHas(/freeze authority/i);
    if (v !== null ? falsy(v) : !!rcBad) add("Contract", "freeze", "fail", "Freeze authority NOT renounced", "Creator can freeze your tokens so you cannot sell.", true);
    else if (v !== null || rc) add("Contract", "freeze", "pass", "Freeze authority renounced", "Wallets cannot be frozen.");
    else add("Contract", "freeze", "info", "Freeze authority unknown", "Security data unavailable.");
  }
  // 3. Honeypot / tax
  if (sec) {
    const hp = truthy(sec.is_honeypot) || sec.honeypot === 1 || sec.can_not_sell === 1;
    const tax = Math.max(num(sec.buy_tax) || 0, num(sec.sell_tax) || 0);
    if (hp) add("Contract", "honeypot", "fail", "Honeypot / cannot sell flag", "GMGN flags this token as not sellable.", true);
    else if (tax > RULES.max_tax) add("Contract", "tax", "fail", `High tax ${pct(tax)}`, `Buy/sell tax above ${pct(RULES.max_tax)}.`, true);
    else add("Contract", "tax", "pass", "No honeypot, tax " + pct(tax), "Sell is possible, tax within limits.");
  }
  // 4. Top 10 holders
  {
    const t10 = num(first(stat.top_10_holder_rate, sec?.top_10_holder_rate, dev.top_10_holder_rate, li.top_10_holder_rate));
    if (t10 === null) add("Holders", "top10", "info", "Top-10 holders unknown", "Holder data unavailable.");
    else if (t10 > RULES.max_top10_rate) add("Holders", "top10", "fail", `Top 10 hold ${pct(t10)}`, `Above ${pct(RULES.max_top10_rate, 0)}: a few wallets can dump the chart.`);
    else if (t10 > 0.18) add("Holders", "top10", "warn", `Top 10 hold ${pct(t10)}`, `Close to the ${pct(RULES.max_top10_rate, 0)} limit.`);
    else add("Holders", "top10", "pass", `Top 10 hold ${pct(t10)}`, "Supply is reasonably spread out.");
  }
  // 5. Dev holdings
  {
    const d = Math.max(num(stat.dev_team_hold_rate) || 0, num(stat.creator_hold_rate) || 0, num(li.dev_team_hold_rate) || 0, num(li.creator_balance_rate) || 0);
    const known = [stat.dev_team_hold_rate, stat.creator_hold_rate, li.dev_team_hold_rate, li.creator_balance_rate].some((x) => num(x) !== null);
    const st = dev.creator_token_status || li.creator_token_status || "";
    const stTxt = st === "creator_close" ? " Dev has sold out." : st === "creator_hold" ? " Dev still holds." : "";
    if (!known) add("Holders", "dev", "info", "Dev holdings unknown", "Creator data unavailable.");
    else if (d > RULES.max_dev_hold_rate) add("Holders", "dev", "fail", `Dev/team hold ${pct(d)}`, `Above ${pct(RULES.max_dev_hold_rate, 0)}.${stTxt}`);
    else add("Holders", "dev", "pass", `Dev/team hold ${pct(d)}`, `Within the ${pct(RULES.max_dev_hold_rate, 0)} limit.${stTxt}`);
  }
  // 6. LP burned / locked (only meaningful once migrated to an AMM pool)
  {
    const lp = (token.launchpad || "").toLowerCase();
    const progress = num(first(info?.launchpad_progress, li.progress));
    const migrated = (num(info?.migrated_timestamp) || 0) > 0 || token.launchpadStatus === 2 || (progress !== null && progress >= 1) || !lp;
    const onCurve = !migrated && /pump|bonk|moon|bags|believe|boop/.test(lp);
    const burn = num(first(sec?.burn_ratio, li.burn_ratio)) || 0;
    const lock = Math.max(num(sec?.lock_summary?.lock_percent) || 0, num(li.lock_percent) || 0, (num(rc?.lpLockedPct) || 0) / 100);
    const burnStatus = sec?.burn_status || li.burn_status || "";
    const known = sec || rc || li.burn_ratio !== undefined;
    if (onCurve) add("Liquidity", "lp", "info", `On ${token.launchpad} bonding curve${progress !== null ? " (" + pct(progress, 0) + ")" : ""}`, "No LP to burn yet; liquidity is held by the launchpad until it migrates.");
    else if (!known) add("Liquidity", "lp", "info", "LP burn/lock unknown", "No LP data.");
    else if (Math.max(burn, lock) < RULES.migrated_min_lp_burn_or_lock && burnStatus !== "burn" && (token.liq || 0) > 1e6) add("Liquidity", "lp", "warn", `LP not burned/locked (burn ${pct(burn, 0)}, lock ${pct(lock, 0)})`, "Common for large, established tokens with deep multi-pool liquidity; still a risk for new ones.");
    else if (Math.max(burn, lock) < RULES.migrated_min_lp_burn_or_lock && burnStatus !== "burn") add("Liquidity", "lp", "fail", `LP not burned/locked (burn ${pct(burn, 0)}, lock ${pct(lock, 0)})`, `Needs ≥ ${pct(RULES.migrated_min_lp_burn_or_lock, 0)} burned or locked; liquidity can be pulled.`, true);
    else add("Liquidity", "lp", "pass", `LP ${burnStatus === "burn" || burn >= lock ? "burned " + pct(Math.max(burn, burnStatus === "burn" ? 1 : 0), 0) : "locked " + pct(lock, 0)}`, "Liquidity cannot be pulled.");
  }
  // 7. Serial creator
  {
    const created = num(first(stat.creator_created_count, li.creator_created_count));
    let ratio = num(li.creator_created_open_ratio);
    if (ratio === null && created && num(dev.creator_open_count) !== null) ratio = num(dev.creator_open_count) / created;
    if (created === null) add("Creator", "serial", "info", "Creator history unknown", "No creator data.");
    else if (created >= RULES.serial_creator_min_launches && (ratio ?? 0) < RULES.serial_creator_max_open_ratio)
      add("Creator", "serial", "fail", `Serial creator: ${created} launches, ${pct(ratio ?? 0, 0)} graduated`, "Dev mass-launches tokens; a common rug pattern.", true);
    else if (created >= 10 && (ratio ?? 0) < 0.2) add("Creator", "serial", "warn", `Creator made ${created} tokens, ${pct(ratio ?? 0, 0)} graduated`, "Many launches, few succeeded.");
    else if (created === 0) add("Creator", "serial", "pass", "No other launches by this creator", "Not a serial launcher.");
    else add("Creator", "serial", "pass", `Creator made ${created} token${created === 1 ? "" : "s"}`, ratio !== null ? `${pct(ratio, 0)} graduated.` : "Not a serial launcher.");
  }
  // 8. Trading-quality extras (bot rejects these too)
  {
    const ex = [
      ["rug", "Rug ratio", num(li.rug_ratio), RULES.max_rug_ratio, (x) => x.toFixed(2)],
      ["insider", "Insiders hold", num(first(li.suspected_insider_hold_rate)), RULES.max_insider_rate, pct],
      ["sniper", "Snipers hold", num(first(stat.top70_sniper_hold_rate, li.top70_sniper_hold_rate)), RULES.max_sniper_rate, pct],
      ["bundler", "Bundler volume", num(first(stat.top_bundler_trader_percentage, li.bundler_rate, li.bundler_trader_amount_rate)), RULES.max_bundler_rate, pct],
      ["bots", "Bot traders", num(first(stat.bot_degen_rate, li.bot_degen_rate)), RULES.max_bot_degen_rate, pct],
    ];
    for (const [k, label, v, lim, f] of ex) {
      if (v === null) continue;
      if (v > lim) add("Trading", k, "warn", `${label} ${f(v)}`, `Above ${f(lim)}.`);
      else add("Trading", k, "pass", `${label} ${f(v)}`, `Below ${f(lim)}.`);
    }
    if (truthy(li.is_wash_trading)) add("Trading", "wash", "fail", "Wash trading detected", "Volume looks faked by self-trading.");
  }
  // 9. RugCheck extra risks
  if (rc) {
    const danger = rcRisks.filter((r) => r.level === "danger" && !/mint authority|freeze authority/i.test(r.name));
    const warn = rcRisks.filter((r) => r.level === "warn");
    if (danger.length) add("RugCheck", "rc", "warn", `RugCheck: ${danger.map((r) => r.name + (r.value ? " " + r.value : "")).join(", ")}`, `RugCheck score ${rc.score_normalised ?? "?"}/100 (lower is safer).`);
    else add("RugCheck", "rc", warn.length ? "warn" : "pass", `RugCheck score ${rc.score_normalised ?? "?"}/100`, warn.length ? "Warnings: " + warn.map((r) => r.name + (r.value ? " " + r.value : "")).join(", ") : "No RugCheck risks.");
  }

  // 10. X / social check (same order and rules as social_check() in the bot)
  const social = socialCheck({ token, info, li });
  for (const c of social.checks) checks.push(c);

  // ---- score ----
  let score = 100;
  for (const c of checks) score -= c.status === "fail" ? (c.critical ? 35 : 20) : c.status === "warn" ? 7 : 0;
  score = Math.max(0, Math.min(100, score));
  const fails = checks.filter((c) => c.status === "fail");
  const critical = fails.some((c) => c.critical);
  const unknownCore = checks.filter((c) => c.status === "info" && ["mint", "freeze", "top10"].includes(c.key)).length;
  let level = "green";
  if (critical || fails.length >= 2 || score < 45) level = "red";
  else if (fails.length || checks.some((c) => c.status === "warn") || unknownCore) level = "yellow";
  const summary = level === "green" ? "Passes the safe-mode checks" : level === "yellow" ? "Some risks, read the reasons" : "Fails the safe-mode checks";
  return { level, score, summary, checks, social: social.info, rules: RULES };
}

function socialCheck({ token, info: gi, li }) {
  const out = [];
  const add = (status, label, detail, key = "x") => out.push({ group: "X / Social", key, status, label, detail, critical: false });
  const dev = gi?.dev || {}; const link = gi?.link || {}; const xc = li.xc || {};
  let tw = String(first(li.twitter, li.twitter_username, link.twitter_username, token.socials?.twitter) || "").trim();
  const isComm = !!li.twitter_community_id || tw.includes("/communities/");
  const isTweet = !!li.twitter_is_tweet || tw.includes("/status/");
  const kind = !tw && !isComm ? "none" : isComm ? "community" : isTweet ? "tweet" : "profile";
  let handle = first(li.twitter_handle, xc.h);
  if (!handle && tw) { const m = tw.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:[/?]|$)/i); handle = m ? m[1] : (/^[A-Za-z0-9_]{1,15}$/.test(tw) ? tw : null); }
  if (handle && ["i", "home", "intent", "search"].includes(handle.toLowerCase())) handle = null;
  let followers = num(first(li.x_user_follower, xc.fl));
  const rename = num(first(li.twitter_rename_count, Array.isArray(dev.twitter_name_change_history) ? dev.twitter_name_change_history.length : null)) || 0;
  const handleTokens = num(first(li.twitter_create_token_count, dev.twitter_create_token_count));
  const extras = [["website", token.socials?.website], ["telegram", token.socials?.telegram]].filter((x) => x[1]).map((x) => x[0]);
  const info = { kind, handle, followers, rename, handleTokens, extras, url: tw ? (/^https?:/.test(tw) ? tw : `https://x.com/${tw.replace(/^@/, "")}`) : null };

  if (kind === "none") { add("fail", "No X link", "No X account, tweet or community attached to the token."); }
  else {
    const kindTxt = kind === "community" ? "X community" : kind === "tweet" ? "X post (tweet)" : `X account${handle ? " @" + handle : ""}`;
    let rejected = false;
    if (rename > RULES.max_rename_count) { add("fail", `X handle renamed ${rename}x`, `More than ${RULES.max_rename_count} renames: likely a recycled account.`); rejected = true; }
    else if (handleTokens !== null && handleTokens > RULES.max_handle_token_count) { add("fail", `X handle reused for ${handleTokens} tokens`, `Same X used by more than ${RULES.max_handle_token_count} tokens.`); rejected = true; }
    else if (kind === "tweet" && xc.rh) { add("fail", `X link is a tweet by another account (@${xc.rh})`, "Token borrows someone else's post."); rejected = true; }
    else if (kind === "profile" && followers && followers >= RULES.famous_followers) {
      const symW = new Set([...words(token.symbol), ...words(token.name)]);
      const accW = new Set([...words(handle), ...words(xc.nm)]);
      const match = [...symW].some((a) => [...accW].some((b) => a.includes(b) || b.includes(a)));
      if (symW.size && !match) { add("fail", `Famous account not matching token (@${handle}, ${followers.toLocaleString("en-US")} followers)`, "Token links a big account that has nothing to do with it."); rejected = true; }
    }
    if (!rejected && kind !== "community") {
      if (followers === null) { /* bot: no follower data -> cannot enforce */ }
      else if (followers < RULES.min_followers) { add("warn", `Low X followers: ${followers.toLocaleString("en-US")}`, `Below ${RULES.min_followers}.`); rejected = true; }
    }
    if (!rejected) add("pass", `${kindTxt}${followers !== null ? `, ${followers.toLocaleString("en-US")} followers` : ""}`, `Renamed ${rename}x${handleTokens !== null ? `, used by ${handleTokens} token${handleTokens === 1 ? "" : "s"}` : ""}${followers === null && kind !== "community" ? ". Follower count not available, so the follower rule was skipped" : ""}.`);
  }
  if (extras.length) add("pass", `Has ${extras.join(" + ")}`, "Extra socials are a small plus.", "extras");
  else add("warn", "No website or Telegram", "Only X (or nothing) is linked.", "extras");
  return { checks: out, info };
}
