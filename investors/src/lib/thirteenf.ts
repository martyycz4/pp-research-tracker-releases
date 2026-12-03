// 13F: zpracování čtvrtletních reportů velkých investorů (SEC EDGAR, formulář 13F-HR).
// Čisté funkce bez sítě: rozparsování tabulky pozic z XML, sloučení po CUSIP a porovnání se starším čtvrtletím.
// Používá je skript scripts/build-investors.mjs (stahuje data) i testy.

export interface RawRow {
  name: string;
  cusip: string;
  value: number; // v dolarech (od 2023 SEC hlásí celé dolary)
  shares: number;
  /** SH = akcie, PRN = dluhopisy. */
  kind: string;
  /** "PUT" | "CALL" | "" */
  option: string;
}

const tag = (xml: string, name: string): string => {
  const m = new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(xml);
  return m ? m[1].trim() : "";
};

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");

/** Rozparsuje tabulku pozic (informationTable) z XML souboru reportu. */
export function parseInfoTable(xml: string): RawRow[] {
  const out: RawRow[] = [];
  const re = /<(?:\w+:)?infoTable>([\s\S]*?)<\/(?:\w+:)?infoTable>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const b = m[1];
    const cusip = tag(b, "cusip").toUpperCase();
    const value = Number(tag(b, "value"));
    if (!cusip || !Number.isFinite(value)) continue;
    out.push({
      name: decode(tag(b, "nameOfIssuer")),
      cusip,
      value,
      shares: Number(tag(b, "sshPrnamt")) || 0,
      kind: tag(b, "sshPrnamtType") || "SH",
      option: tag(b, "putCall").toUpperCase(),
    });
  }
  return out;
}

/**
 * Některé fondy pořád uvádějí hodnoty v tisících dolarů (starý formát). Poznáme to podle ceny na kus:
 * medián hodnota/kusy je u akcií v dolarech výrazně nad 1, v tisících vychází pod 1. Vrací násobek (1 nebo 1000).
 */
export function unitFactor(rows: RawRow[]): number {
  const ratios = rows.filter((r) => r.kind === "SH" && !r.option && r.shares > 0 && r.value > 0).map((r) => r.value / r.shares).sort((a, b) => a - b);
  if (ratios.length < 3) return 1;
  const median = ratios[Math.floor(ratios.length / 2)];
  return median < 1 ? 1000 : 1;
}

/** Celková hodnota a počet řádků z primary_doc.xml (údaje, které fond sám uvádí). */
export function parseSummary(primaryXml: string): { total: number | null; entries: number | null } {
  const num = (s: string) => (s !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
  const t = num(tag(primaryXml, "tableValueTotal"));
  return { total: t != null && t > 0 ? t : null, entries: num(tag(primaryXml, "tableEntryTotal")) };
}

export interface Position {
  cusip: string;
  name: string;
  value: number;
  shares: number;
}

/** Sloučí řádky po CUSIP (fond může mít jednu akcii na víc řádcích). Opce a dluhopisy se vynechají. */
export function aggregate(rows: RawRow[]): Position[] {
  const m = new Map<string, Position>();
  for (const r of rows) {
    if (r.option || r.kind !== "SH") continue;
    const p = m.get(r.cusip);
    if (p) {
      p.value += r.value;
      p.shares += r.shares;
    } else m.set(r.cusip, { cusip: r.cusip, name: r.name, value: r.value, shares: r.shares });
  }
  return [...m.values()].sort((a, b) => b.value - a.value);
}

export type Status = "new" | "added" | "reduced" | "same";

export interface Holding extends Position {
  weight: number;
  status: Status;
  /** Změna počtu kusů proti minulému čtvrtletí (0.25 = +25 %), u nových null. */
  change: number | null;
}

export interface Exited {
  cusip: string;
  name: string;
  prevValue: number;
  prevWeight: number;
}

/** Změna nad ±1 % kusů se bere jako navýšení/snížení (menší je jen drobný šum, třeba po splitu rozdělení řádků). */
const THRESHOLD = 0.01;

export function compare(cur: Position[], prev: Position[] | null, total: number): { holdings: Holding[]; exited: Exited[] } {
  const prevMap = new Map((prev ?? []).map((p) => [p.cusip, p]));
  const prevTotal = (prev ?? []).reduce((s, p) => s + p.value, 0) || 1;
  const holdings = cur.map((p) => {
    const before = prevMap.get(p.cusip);
    let status: Status = "same";
    let change: number | null = null;
    if (prev && !before) status = "new";
    else if (before && before.shares > 0) {
      change = p.shares / before.shares - 1;
      status = change > THRESHOLD ? "added" : change < -THRESHOLD ? "reduced" : "same";
    }
    return { ...p, weight: total ? p.value / total : 0, status, change };
  });
  const curSet = new Set(cur.map((p) => p.cusip));
  const exited = (prev ?? [])
    .filter((p) => !curSet.has(p.cusip))
    .sort((a, b) => b.value - a.value)
    .map((p) => ({ cusip: p.cusip, name: p.name, prevValue: p.value, prevWeight: p.value / prevTotal }));
  return { holdings, exited };
}
