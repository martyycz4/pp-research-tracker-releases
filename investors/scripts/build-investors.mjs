// SUPERINVESTOŘI: stáhne z SEC EDGAR poslední dva 13F reporty vybraných investorů, zpracuje je a uloží
// do src/data/superinvestors.json (aplikace to má v sobě, nepotřebuje internet ani server).
//
// Spuštění (SEC vyžaduje, aby stahující uvedl kontakt, proto si ho skript bere z proměnné prostředí):
//   SEC_CONTACT=tvuj@email.cz node scripts/build-investors.mjs
//   (v PowerShellu:  $env:SEC_CONTACT="tvuj@email.cz"; node scripts/build-investors.mjs)
// Přepínače: --only=berkshire,bridgewater   zpracuje jen vybrané investory (podle id)
//
// Tickery z CUSIP dělá OpenFIGI (bez klíče, zdarma); výsledek se pamatuje v scripts/data/cusip-map.json.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { aggregate, compare, parseInfoTable, parseSummary, unitFactor } from "../src/lib/thirteenf.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, "../src/data/superinvestors.json");
const MAP_FILE = resolve(HERE, "data/cusip-map.json");

// Bez neviditelných znaků (BOM z PowerShellu by rozbil hlavičku požadavku).
const CONTACT = (process.env.SEC_CONTACT ?? "").replace(/\uFEFF/g, "").trim();
if (!CONTACT) {
  console.error("Chybí SEC_CONTACT: SEC vyžaduje kontakt (e-mail) v hlavičce stahování.\nPříklad: SEC_CONTACT=tvuj@email.cz node scripts/build-investors.mjs");
  process.exit(1);
}
const UA = `PPResearchTracker ${CONTACT}`;
const only = (process.argv.find((a) => a.startsWith("--only=")) ?? "").slice(7).split(",").filter(Boolean);

/** Vybraní investoři. `expect` = část názvu v EDGARu pro kontrolu, že CIK sedí. `search` = hledat podle názvu, když CIK neznáme. */
const INVESTORS = [
  { id: "berkshire", name: "Warren Buffett", fund: "Berkshire Hathaway", cik: 1067983, expect: "BERKSHIRE", style: "Hodnotové", blurb: "Legendární investor, který léta buduje Berkshire Hathaway. Dlouhodobé držení kvalitních firem." },
  { id: "bridgewater", name: "Ray Dalio", fund: "Bridgewater Associates", cik: 1350694, expect: "BRIDGEWATER", style: "Makro", blurb: "Zakladatel největšího hedgeového fondu světa, průkopník systematického makro investování." },
  { id: "pershing", name: "Bill Ackman", fund: "Pershing Square Capital Management", cik: 1336528, expect: "PERSHING", style: "Aktivista", blurb: "Koncentrované portfolio několika velkých pozic a aktivní tlak na management." },
  { id: "duquesne", name: "Stanley Druckenmiller", fund: "Duquesne Family Office", cik: 1536411, expect: "DUQUESNE", style: "Makro", blurb: "Jeden z nejúspěšnějších makro investorů, rychle mění pozice podle prostředí." },
  { id: "appaloosa", name: "David Tepper", fund: "Appaloosa", cik: 1656456, expect: "APPALOOSA", style: "Příležitostné", blurb: "Hedgeový fond zaměřený na příležitostné nákupy v krizových situacích." },
  { id: "baupost", name: "Seth Klarman", fund: "Baupost Group", cik: 1061768, expect: "BAUPOST", style: "Hodnotové", blurb: "Autor knihy Margin of Safety, disciplinované hodnotové investování." },
  { id: "thirdpoint", name: "Daniel Loeb", fund: "Third Point", cik: 1040273, expect: "THIRD POINT", style: "Aktivista", blurb: "Event-driven a aktivistický fond." },
  { id: "greenlight", name: "David Einhorn", fund: "Greenlight Capital", cik: 1079114, expect: "GREENLIGHT", style: "Hodnotové", blurb: "Hodnotové investování s důrazem na analýzu a krátké pozice." },
  { id: "himalaya", name: "Li Lu", fund: "Himalaya Capital Management", cik: 1709323, expect: "HIMALAYA", style: "Hodnotové", blurb: "Koncentrované dlouhodobé portfolio, blízký Charlie Mungerovi." },
  { id: "scion", name: "Michael Burry", fund: "Scion Asset Management", cik: 1649339, expect: "SCION", style: "Kontrariánské", blurb: "Kontrariánský investor, známý sázkou proti americkému trhu s hypotékami před krizí 2008." },
  { id: "oaktree", name: "Howard Marks", fund: "Oaktree Capital Management", cik: 949509, expect: "OAKTREE", style: "Úvěry a hodnotové", blurb: "Specialista na rizikové úvěry a pozice s nižším rizikem. Známé memo o cyklech." },
  { id: "icahn", name: "Carl Icahn", fund: "Icahn Enterprises", cik: 921669, expect: "ICAHN", style: "Aktivista", blurb: "Korporátní raider, který kupuje podíly a tlačí na změny ve firmách." },
  { id: "citadel", name: "Ken Griffin", fund: "Citadel Advisors", cik: 1423053, expect: "CITADEL", style: "Multistrategie", blurb: "Jeden z největších multistrategických fondů, rychlý obrat pozic." },
  { id: "point72", name: "Steve Cohen", fund: "Point72 Asset Management", cik: 1603466, expect: "POINT72", style: "Multistrategie", blurb: "Multistrategický fond, velmi vysoký obrat portfolia." },
  { id: "soros", name: "George Soros", fund: "Soros Fund Management", cik: 1029160, expect: "SOROS", style: "Makro", blurb: "Slavný makro investor, známý sázkou proti britské libře." },
  { id: "tiger", name: "Chase Coleman", fund: "Tiger Global Management", cik: 1167483, expect: "TIGER GLOBAL", style: "Růstové", blurb: "Růstové a technologické investice." },
  { id: "coatue", name: "Philippe Laffont", fund: "Coatue Management", cik: 1135730, expect: "COATUE", style: "Růstové", blurb: "Technologicky zaměřený růstový fond." },
  { id: "susquehanna", name: "Jeff Yass", fund: "Susquehanna International Group", cik: 1446194, expect: "SUSQUEHANNA", style: "Kvantitativní", blurb: "Obchodní a investiční skupina, velké portfolio včetně opcí." },
  { id: "dailyjournal", name: "Charlie Munger", fund: "Daily Journal Corporation", cik: 783412, expect: "DAILY JOURNAL", style: "Hodnotové", blurb: "Portfolio společnosti, kde byl Charlie Munger předsedou. Velmi koncentrované." },
  { id: "lonepine", name: "Stephen Mandel", fund: "Lone Pine Capital", cik: 1061165, expect: "LONE PINE", style: "Růstové", blurb: "Fundamentální akciový long/short fond ze školy Tiger." },
  { id: "viking", name: "Andreas Halvorsen", fund: "Viking Global Investors", cik: 1103804, expect: "VIKING GLOBAL", style: "Long/short", blurb: "Fundamentální long/short fond z prostředí Tiger Management." },
  { id: "elliott", name: "Paul Singer", fund: "Elliott Investment Management", cik: 1791786, expect: "ELLIOTT", style: "Aktivista", blurb: "Aktivistický fond, známý spory s dluhopisy a tlakem na management." },
  { id: "trian", name: "Nelson Peltz", fund: "Trian Fund Management", cik: 1345471, expect: "TRIAN", style: "Aktivista", blurb: "Aktivistický fond zaměřený na zlepšování provozu firem." },
  { id: "valueact", name: "Jeffrey Ubben", fund: "ValueAct Capital", cik: 1105510, expect: "VALUEACT", style: "Aktivista", blurb: "Aktivistické a spolupracující investování." },
  { id: "akre", name: "Chuck Akre", fund: "Akre Capital Management", cik: 1112520, expect: "AKRE", style: "Kvalitní růst", blurb: "Koncentrované portfolio kvalitních firem s vysokou návratností kapitálu." },
  { id: "gates", name: "Bill & Melinda Gates Foundation", fund: "Gates Foundation Trust", cik: 1166559, expect: "GATES", style: "Nadace", blurb: "Portfolio nadace, z velké části dlouhodobé pozice." },
  { id: "situational", name: "Leopold Aschenbrenner", fund: "Situational Awareness LP", cik: null, search: "SITUATIONAL AWARENESS", expect: "SITUATIONAL", style: "Technologické", blurb: "Mladý fond zaměřený na umělou inteligenci a související technologie." },
  { id: "whalerock", name: "Alexander Sacerdote", fund: "Whale Rock Capital Management", cik: null, search: "WHALE ROCK CAPITAL", expect: "WHALE ROCK", style: "Růstové", blurb: "Technologicky zaměřený fundamentální fond." },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastSec = 0;
/** SEC povoluje max. 10 požadavků za vteřinu; držíme se hluboko pod tím. */
async function sec(url, as = "text") {
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = 150 - (Date.now() - lastSec);
    if (wait > 0) await sleep(wait);
    lastSec = Date.now();
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" } });
      if (r.status === 429 || r.status >= 500) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      return as === "json" ? await r.json() : await r.text();
    } catch (e) {
      if (attempt === 3) throw e;
      await sleep(1000 * (attempt + 1));
    }
  }
}

const pad = (cik) => String(cik).padStart(10, "0");

async function findCik(search) {
  const xml = await sec(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&company=${encodeURIComponent(search)}&type=13F-HR&dateb=&owner=include&count=10&output=atom`);
  const m = /<cik>0*(\d+)<\/cik>/i.exec(xml) ?? /CIK=0*(\d+)/i.exec(xml);
  return m ? Number(m[1]) : null;
}

/** Poslední dva (rozdílná čtvrtletí) původní reporty 13F-HR. */
async function latestFilings(cik) {
  const sub = await sec(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`, "json");
  const f = sub.filings.recent;
  const list = [];
  for (let i = 0; i < f.form.length; i++) {
    if (f.form[i] === "13F-HR") list.push({ acc: f.accessionNumber[i], period: f.reportDate[i], filed: f.filingDate[i] });
  }
  list.sort((a, b) => b.period.localeCompare(a.period));
  const uniq = [];
  for (const x of list) if (!uniq.some((u) => u.period === x.period)) uniq.push(x);
  return { name: sub.name, filings: uniq.slice(0, 2) };
}

async function loadFiling(cik, acc) {
  const dir = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, "")}`;
  const idx = await sec(`${dir}/index.json`, "json");
  const files = idx.directory.item.map((i) => i.name);
  const xmls = files.filter((n) => n.toLowerCase().endsWith(".xml") && n !== "primary_doc.xml");
  if (!xmls.length) throw new Error(`žádná tabulka pozic v ${acc}`);
  let rows = [];
  for (const x of xmls) rows = rows.concat(parseInfoTable(await sec(`${dir}/${x}`)));
  let summary = { total: null, entries: null };
  if (files.includes("primary_doc.xml")) summary = parseSummary(await sec(`${dir}/primary_doc.xml`));
  // Starší formát: hodnoty v tisících dolarů → přepočet na dolary.
  const k = unitFactor(rows);
  if (k !== 1) {
    rows = rows.map((r) => ({ ...r, value: r.value * k }));
    if (summary.total) summary = { ...summary, total: summary.total * k };
  }
  return { rows, summary };
}

// ---- tickery z CUSIP (OpenFIGI)
const cusipMap = existsSync(MAP_FILE) ? JSON.parse(readFileSync(MAP_FILE, "utf8")) : {};
/** Yahoo zápis: BRK/B → BRK-B, bez divných znaků (např. hvězdička). */
const cleanTicker = (t) => (t ? t.replaceAll("/", "-").replace(/[^A-Za-z0-9.-]/g, "") || null : null);
const pickTicker = (data) => {
  const us = data.filter((d) => d.exchCode === "US") ;
  const pick = us.find((d) => /Common Stock|ETP|ADR|REIT|Depositary/i.test(d.securityType2 ?? d.securityType ?? "")) ?? us[0] ?? data[0];
  return pick ? { ticker: cleanTicker(pick.ticker), name: pick.name } : null;
};
async function mapCusips(list) {
  const todo = [...new Set(list)].filter((c) => !(c in cusipMap));
  for (let i = 0; i < todo.length; i += 10) {
    const batch = todo.slice(i, i + 10);
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch("https://api.openfigi.com/v3/mapping", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(batch.map((c) => ({ idType: "ID_CUSIP", idValue: c }))),
      });
      if (r.status === 429) {
        await sleep(15000);
        continue;
      }
      if (!r.ok) throw new Error(`OpenFIGI ${r.status}`);
      const res = await r.json();
      batch.forEach((c, k) => (cusipMap[c] = res[k]?.data ? (pickTicker(res[k].data) ?? false) : false));
      break;
    }
    mkdirSync(dirname(MAP_FILE), { recursive: true });
    writeFileSync(MAP_FILE, JSON.stringify(cusipMap));
    await sleep(2600); // bez klíče je limit 25 dávek za minutu
  }
}

const TOP = 40;
const out = { updated: new Date().toISOString().slice(0, 10), source: "SEC EDGAR, formulář 13F-HR", investors: [] };
let before = null;
if (existsSync(OUT)) {
  try {
    before = JSON.parse(readFileSync(OUT, "utf8"));
  } catch {
    /* začneme od nuly */
  }
}
if (before && only.length) out.investors = before.investors.filter((i) => !only.includes(i.id));
// Když se některý fond nepovede stáhnout, zůstanou u něj dřívější data (jinak by z přehledu zmizel).
let failed = 0;
const keepOld = (id) => {
  failed++;
  const old = before?.investors.find((i) => i.id === id);
  if (old) out.investors.push(old);
};

for (const inv of INVESTORS.filter((i) => !only.length || only.includes(i.id))) {
  try {
    const cik = inv.cik ?? (await findCik(inv.search));
    if (!cik) {
      console.log(`- ${inv.id}: CIK nenalezen, přeskakuji`);
      keepOld(inv.id);
      continue;
    }
    const { name, filings } = await latestFilings(cik);
    if (!filings.length) {
      console.log(`- ${inv.id}: žádný 13F-HR, přeskakuji`);
      continue;
    }
    // Fond, který už dlouho nepodal report (zrušený nebo přesunutý pod jiné CIK), do přehledu nepatří.
    if (Date.now() - Date.parse(filings[0].period) > 300 * 86400000) {
      console.log(`- ${inv.id}: poslední report je z ${filings[0].period} (starší než 10 měsíců), přeskakuji`);
      continue;
    }
    if (!name.toUpperCase().includes(inv.expect)) console.log(`  ⚠ ${inv.id}: v EDGARu je "${name}", čekal jsem "${inv.expect}". Zkontroluj CIK ${cik}.`);
    const cur = await loadFiling(cik, filings[0].acc);
    const prev = filings[1] ? await loadFiling(cik, filings[1].acc) : null;
    const curPos = aggregate(cur.rows);
    const prevPos = prev ? aggregate(prev.rows) : null;
    const sum = (pos) => pos.reduce((s, p) => s + p.value, 0);
    // Váhy počítáme z akciových pozic (bez opcí a dluhopisů), ať dávají v součtu 100 %.
    const total = sum(curPos);
    const { holdings, exited } = compare(curPos, prevPos, total);
    const top = holdings.slice(0, TOP);
    const exitTop = exited.slice(0, 10);
    // Největší pohyby (i mimo top 40) pro přehled nákupů a prodejů
    const moves = holdings
      .filter((h) => h.status === "new" || h.status === "added" || h.status === "reduced")
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 12);
    await mapCusips([...top, ...exitTop, ...moves].map((x) => x.cusip));
    const withTicker = (h) => ({ ...h, ticker: cusipMap[h.cusip]?.ticker ?? null });
    const round = (n, d = 4) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
    const slim = (h) => ({ cusip: h.cusip, ticker: h.ticker, name: h.name, value: Math.round(h.value), shares: Math.round(h.shares), weight: round(h.weight), status: h.status, change: round(h.change) });
    const topIds = new Set(top.map((t) => t.cusip));
    out.investors.push({
      id: inv.id,
      name: inv.name,
      fund: inv.fund,
      cik,
      style: inv.style,
      blurb: inv.blurb,
      period: filings[0].period,
      filed: filings[0].filed,
      prevPeriod: filings[1]?.period ?? null,
      aum: Math.round(cur.summary.total ?? total),
      aumPrev: prev ? Math.round(prev.summary.total ?? sum(prevPos)) : null,
      positions: curPos.length,
      top5: round(holdings.slice(0, 5).reduce((s, h) => s + h.weight, 0)),
      holdings: top.map(withTicker).map(slim),
      moves: moves.filter((m) => !topIds.has(m.cusip)).map(withTicker).map(slim),
      exited: exitTop.map((e) => ({ cusip: e.cusip, ticker: cusipMap[e.cusip]?.ticker ?? null, name: e.name, prevValue: Math.round(e.prevValue), prevWeight: round(e.prevWeight) })),
    });
    console.log(`✓ ${inv.id}: ${filings[0].period}, ${curPos.length} pozic, ${(total / 1e9).toFixed(1)} mld. $`);
  } catch (e) {
    console.log(`✗ ${inv.id}: ${e.message}`);
    keepOld(inv.id);
  }
}

out.investors.sort((a, b) => b.aum - a.aum);
// Datum aktualizace posouváme jen při skutečné změně, ať aplikace neupozorňuje na „nové reporty“ každý týden.
if (before && JSON.stringify(before.investors) === JSON.stringify(out.investors)) out.updated = before.updated;
if (failed > 5) {
  console.error(`Nepovedlo se stáhnout ${failed} fondů, data neukládám.`);
  process.exit(1);
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(out));
console.log(`\nHotovo: ${out.investors.length} investorů → ${OUT}`);
