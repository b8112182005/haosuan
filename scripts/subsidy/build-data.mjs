#!/usr/bin/env node
/**
 * 把研究流程的輸出合併成 app 使用的資料檔。
 *
 *   node scripts/subsidy/build-data.mjs [--research research] [--version YYYY-MM-DD]
 *
 * 讀取順序：
 *   <research>/topics/<topic>.json  研究員原始輸出（items + general_faqs）
 *   <research>/verified/<id>.json   核對員重寫後的完整 item（有的話整筆取代）
 *   <research>/patches/<id>.json    核對員的重點核對結果：corrections（path + 新值）與 verified_at
 *   <research>/overrides.json       人工覆寫（{ "<id>": { ...欄位 } }），最後套用
 *   <research>/removed.json         要排除的 id 清單（跨主題重複、已失效的項目）
 *   <research>/kinds.json           每個項目是哪一類：benefit（可以領、可以用）、obligation（要繳、要辦的期限）、info（須知與工具）
 *
 * 輸出 src/data/subsidies.json 與 public/data/subsidies.json（兩份相同）、列表用的精簡索引 src/data/subsidies-index.json、
 * 只有 id 的清單 src/data/subsidy-ids.json。
 * 這支腳本會做 schema 檢查：缺必要欄位、enum 值不對、id 重複都會直接失敗，不讓壞資料進 app。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const researchDir = path.resolve(ROOT, argValue("--research", "research"));
// 版本是台灣的日期。用 UTC 算的話，台灣早上 8 點前在雲端或 CI 重建會得到前一天，版本字串往回走。
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());
const requestedVersion = argValue("--version", null);
if (requestedVersion !== null && !/^\d{4}-\d{2}-\d{2}$/.test(requestedVersion)) {
  console.error(`--version 要是 YYYY-MM-DD，收到「${requestedVersion}」。app 用字串比大小判斷哪一版比較新。`);
  process.exit(1);
}

const CATEGORIES = ["housing", "family", "tax", "labor", "senior_disability", "energy_transport", "youth", "health", "low_income", "other"];
const CATEGORY_ORDER = ["housing", "family", "tax", "labor", "youth", "health", "senior_disability", "low_income", "energy_transport", "other"];
const LEVELS = ["central", "local"];
const STATUSES = ["active", "ended", "pending", "unknown"];
const CONFIDENCES = ["high", "medium", "low"];
const IDENTITIES = ["indigenous", "farmer"];
// 和 src/lib/subsidy/types.ts 的 TAIWAN_CITIES 同一份清單；資料一律寫「台」不寫「臺」，試算是用字串比對縣市
const TAIWAN_CITIES = ["台北市", "新北市", "桃園市", "台中市", "台南市", "高雄市", "基隆市", "新竹市", "嘉義市", "新竹縣", "苗栗縣", "彰化縣", "南投縣", "雲林縣", "嘉義縣", "屏東縣", "宜蘭縣", "花蓮縣", "台東縣", "澎湖縣", "金門縣", "連江縣"];
const okMonth = (v) => Number.isInteger(v) && v >= 1 && v <= 12;
const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isMonthDay = (v) => typeof v === "string" && /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
// 格式對不代表日期存在：2026-11-31、04-31 都符合 regex，前端手動 split 後 new Date 會滾到下個月，倒數天數差一個月
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // 2 月算 29：year_end_notice 沒有年份，閏年的 02-29 要能寫
const isRealMonthDay = (v) => {
  if (!isMonthDay(v)) return false;
  const [m, d] = v.split("-").map(Number);
  return d <= DAYS_IN_MONTH[m - 1];
};
const isRealDate = (v) => {
  if (!isDate(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
// 同一個網址貼兩次只算一筆；結尾的 / 與 #片段不算不同頁
const sourceKey = (url) => String(url ?? "").trim().replace(/#.*$/, "").replace(/\/+$/, "");
// 「錯過會怎樣」與年底卡會放在期限卡第一屏、跟著提醒進到通知：一定要有法條原文（全國法規資料庫），
// 或至少 minGov 筆主管機關（gov.tw）來源。新聞與第三方整理不算
function officialSourcesOk(sources, minGov) {
  if (!Array.isArray(sources) || sources.length === 0) return false;
  // 先去重再數：同一個 gov.tw 網址貼兩次，不能湊成「兩筆來源」
  const unique = [...new Map(sources.map((s) => [sourceKey(s?.url), s])).values()];
  const hosts = unique.map((s) => {
    try {
      return new URL(s?.url).hostname;
    } catch {
      return "";
    }
  });
  if (hosts.includes("law.moj.gov.tw")) return true;
  // 臺北市政府的網域是 gov.taipei
  return hosts.filter((h) => h.endsWith(".gov.tw") || h.endsWith(".gov.taipei")).length >= minGov;
}
const okDay = (v) => Number.isInteger(v) && v >= 1 && v <= 31;
const EXCEPTION_KEYS = ["age", "must_rent", "no_home_ownership", "must_own_home", "children", "is_pregnant_or_newborn", "is_married", "has_labor_insurance", "has_national_pension", "is_disabled", "low_income", "is_student", "is_unemployed", "is_employed", "income", "vehicle", "vehicle_kind"];
const DEADLINE_TYPES = ["fixed_annual", "rolling", "window", "budget_until_exhausted", "event_based", "varies", "ended", "unknown"];
const CHANNEL_TYPES = ["online", "office", "mail", "phone", "app", "bank", "other"];
const REQUIRED = [
  "id", "name", "short_name", "category", "level", "city", "agency", "summary", "eligibility", "amount", "conditions",
  "documents", "how_to_apply", "channels", "deadline", "faqs", "pitfalls", "related_calculator", "official_url",
  "sources", "status_2026", "last_known_update", "confidence", "unverified_fields",
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function listJson(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => path.join(dir, f));
}

const problems = [];
function check(cond, msg) {
  if (!cond) problems.push(msg);
}

function validateItem(item, origin) {
  const where = `${origin} → ${item?.id ?? "(no id)"}`;
  for (const key of REQUIRED) check(key in item, `${where}: 缺欄位 ${key}`);
  check(/^[a-z0-9-]+$/.test(item.id ?? ""), `${where}: id 格式錯誤`);
  check(CATEGORIES.includes(item.category), `${where}: category「${item.category}」不在清單`);
  check(LEVELS.includes(item.level), `${where}: level 錯誤`);
  check(STATUSES.includes(item.status_2026), `${where}: status_2026 錯誤`);
  check(CONFIDENCES.includes(item.confidence), `${where}: confidence 錯誤`);
  check(item.deadline && DEADLINE_TYPES.includes(item.deadline.type), `${where}: deadline.type 錯誤`);
  const dl = item.deadline ?? {};
  for (const k of ["start_year", "end_year"]) {
    check(dl[k] == null || (Number.isInteger(dl[k]) && dl[k] >= 2020 && dl[k] <= 2100), `${where}: deadline.${k} 不是合理的年份`);
  }
  check(!(dl.end_year && !dl.end_month), `${where}: deadline.end_year 有填但沒有 end_month`);
  check(!(dl.start_year && !dl.end_year), `${where}: deadline.start_year 要搭配 end_year`);
  // 下面這些形狀錯了建置不會壞，但前端會判錯或丟例外（縣市比對不到、cities 不是陣列時 .includes 會炸、13 月 31 日）
  check(item.city == null || TAIWAN_CITIES.includes(item.city), `${where}: city「${item.city}」不在縣市清單（要寫「台北市」，不是「臺北市」）`);
  const cities = item.conditions?.cities;
  check(cities == null || (Array.isArray(cities) && cities.every((c) => TAIWAN_CITIES.includes(c))), `${where}: conditions.cities 要是縣市名稱的陣列（用「台」）`);
  check(dl.start_month == null || okMonth(dl.start_month), `${where}: deadline.start_month 要是 1～12`);
  check(dl.end_month == null || okMonth(dl.end_month), `${where}: deadline.end_month 要是 1～12`);
  check(dl.start_day == null || okDay(dl.start_day), `${where}: deadline.start_day 要是 1～31`);
  check(dl.end_day == null || okDay(dl.end_day), `${where}: deadline.end_day 要是 1～31`);
  check(!(dl.start_year && dl.end_year && dl.start_year > dl.end_year), `${where}: deadline.start_year 比 end_year 晚`);
  for (const k of ["min", "max"]) check(item.amount?.[k] == null || typeof item.amount[k] === "number", `${where}: amount.${k} 要是數字或 null`);
  for (const k of ["name", "summary", "agency"]) check(typeof item[k] === "string" && item[k].trim() !== "", `${where}: ${k} 是空的`);
  check(
    item.verification_summary == null ||
      (typeof item.verification_summary === "string" && !/\b(?:fixed_annual|start_year|end_year|overrides)\b/i.test(item.verification_summary)),
    `${where}: verification_summary 會顯示給使用者，維護筆記請放 overrides.json 的 _why`,
  );
  check(Array.isArray(item.eligibility) && item.eligibility.every((e) => typeof e === "string"), `${where}: eligibility 要是字串陣列`);
  check(item.conditions?.low_income == null || ["low", "mid_low", "either"].includes(item.conditions.low_income), `${where}: conditions.low_income 只能是 low／mid_low／either`);
  for (const k of ["min_age", "max_age", "child_age_min", "child_age_max", "income_limit_value"]) {
    check(item.conditions?.[k] == null || typeof item.conditions[k] === "number", `${where}: conditions.${k} 要是數字或 null`);
  }
  const identityAny = item.conditions?.identity_any;
  check(
    identityAny === undefined || (Array.isArray(identityAny) && identityAny.length > 0 && identityAny.every((identity) => IDENTITIES.includes(identity))),
    `${where}: conditions.identity_any 要是包含 indigenous 或 farmer 的陣列`,
  );
  const pickIncomeCap = item.conditions?.pick_income_cap;
  check(pickIncomeCap === undefined || (Number.isFinite(pickIncomeCap) && pickIncomeCap >= 0), `${where}: conditions.pick_income_cap 要是非負數字`);
  const hint = item.check_hint;
  check(hint === undefined || (typeof hint === "string" && hint.trim() !== "" && [...hint].length <= 40), `${where}: check_hint 要是有字、40 字以內的短句`);
  for (const w of dl.extra_windows ?? []) {
    check(okMonth(w.start_month) && okDay(w.start_day) && okMonth(w.end_month) && okDay(w.end_day), `${where}: deadline.extra_windows 的月日不完整`);
  }
  check(!(dl.extra_windows?.length && dl.end_year), `${where}: deadline.extra_windows 不能和 end_year 一起用`);
  // 期限補充行（購買期限、已經在領的人要盯的規則）：最多 3 行，標籤和內容都要有字
  if (dl.extra_lines != null) {
    check(
      Array.isArray(dl.extra_lines) &&
        dl.extra_lines.length <= 3 &&
        dl.extra_lines.every((l) => typeof l?.label === "string" && l.label.trim() !== "" && typeof l?.text === "string" && l.text.trim() !== ""),
      `${where}: deadline.extra_lines 要是最多 3 行的 {label, text}`,
    );
  }
  check(dl.budget_limited == null || typeof dl.budget_limited === "boolean", `${where}: deadline.budget_limited 要是 true／false`);
  check(dl.last_checked == null || isRealDate(dl.last_checked), `${where}: deadline.last_checked「${dl.last_checked}」要是存在的日期（YYYY-MM-DD）`);
  check(dl.confirmed_through == null || isRealDate(dl.confirmed_through), `${where}: deadline.confirmed_through「${dl.confirmed_through}」要是存在的日期（YYYY-MM-DD）`);
  // 只有每年固定的期間會被標成「照上一期推算」，其他型別填這個欄位沒有作用，多半是填錯地方
  check(dl.confirmed_through == null || dl.type === "fixed_annual", `${where}: deadline.confirmed_through 只用在 type=fixed_annual`);
  // 未來的日期代表還沒確認就先寫了「已確認」，貼文的 14 天新鮮度判斷會被騙過去
  check(!isRealDate(dl.last_checked) || dl.last_checked <= today, `${where}: deadline.last_checked ${dl.last_checked} 晚於建置當天（台灣 ${today}）`);
  check(item.needs_purchase == null || typeof item.needs_purchase === "boolean", `${where}: needs_purchase 要是 true／false`);
  const lc = item.late_consequence;
  if (lc != null) {
    check(typeof lc.text === "string" && lc.text.trim() !== "", `${where}: late_consequence.text 是空的`);
    check(
      typeof lc.short === "string" && lc.short.trim() !== "" && [...lc.short].length <= 24,
      `${where}: late_consequence.short 要有字、24 字以內（會接在通知的期限日期後面）`,
    );
    check(typeof lc.apply_now === "boolean", `${where}: late_consequence.apply_now 要是 true／false`);
    check(officialSourcesOk(lc.sources, 2), `${where}: late_consequence 要有一筆 law.moj.gov.tw 的法條，或兩筆 gov.tw 來源`);
  }
  const yn = item.year_end_notice;
  if (yn != null) {
    check(isRealMonthDay(yn.from) && isRealMonthDay(yn.to), `${where}: year_end_notice.from／to 要是存在的月日（MM-DD，04-31、02-30 不存在）`);
    check(typeof yn.title === "string" && yn.title.trim() !== "", `${where}: year_end_notice.title 是空的`);
    check(
      Array.isArray(yn.lines) && yn.lines.length > 0 && yn.lines.every((l) => typeof l === "string" && l.trim() !== ""),
      `${where}: year_end_notice.lines 要是有字的字串陣列`,
    );
    check(officialSourcesOk(yn.sources, 1), `${where}: year_end_notice 至少要一筆 gov.tw 來源`);
  }
  const also = item.conditions?.also_requires;
  check(also == null || (typeof also === "string" && also.trim() !== "" && also.length <= 40), `${where}: conditions.also_requires 要是 40 字以內的短句（會直接顯示在試算結果的一行裡）`);
  const showEx = item.conditions?.show_exceptions;
  check(showEx == null || typeof showEx === "boolean", `${where}: conditions.show_exceptions 要是 true／false`);
  for (const key of item.conditions?.any_of ?? []) {
    check(["low_income", "is_disabled"].includes(key), `${where}: conditions.any_of 只能放 low_income、is_disabled，收到「${key}」`);
  }
  const childMin = item.conditions?.student_child_min_age;
  check(childMin == null || (Number.isInteger(childMin) && childMin >= 6 && childMin <= 24), `${where}: conditions.student_child_min_age 要是 6～24 的整數`);
  // conditions.exceptions 的鍵打錯字會靜靜失效，在這裡擋
  for (const key of Object.keys(item.conditions?.exceptions ?? {})) {
    check(EXCEPTION_KEYS.includes(key), `${where}: conditions.exceptions 的鍵「${key}」不在清單`);
  }
  // varies 不該帶月日：帶了會讓人以為有固定日期
  if (dl.type === "varies") check(dl.end_month == null && dl.start_month == null, `${where}: deadline.type=varies 不要填月日，日期寫在 note`);
  check(typeof item.official_url === "string" && /^https?:\/\//.test(item.official_url), `${where}: official_url 不是網址`);
  check(Array.isArray(item.sources) && item.sources.length > 0, `${where}: sources 為空`);
  check(typeof item.amount?.text === "string", `${where}: amount.text 缺`);
  for (const c of item.channels ?? []) check(CHANNEL_TYPES.includes(c.type), `${where}: channel type「${c.type}」錯誤`);
  for (const f of item.faqs ?? []) check(typeof f.q === "string" && typeof f.a === "string", `${where}: faq 格式錯誤`);
  // 常見的「忘了標未驗證」：confidence low 但 unverified_fields 空
  if (item.confidence === "low") check((item.unverified_fields ?? []).length > 0, `${where}: confidence=low 但沒列 unverified_fields`);
}

function normalizeItem(item) {
  // 把研究員可能漏掉的選填欄位補成 null/空陣列，避免前端 undefined
  const d = item.deadline ?? {};
  return {
    ...item,
    short_name: item.short_name || item.name,
    city: item.city ?? null,
    eligibility: item.eligibility ?? [],
    amount: { text: "", min: null, max: null, unit: null, formula: null, ...(item.amount ?? {}) },
    conditions: item.conditions ?? {},
    documents: item.documents ?? [],
    how_to_apply: item.how_to_apply ?? [],
    channels: (item.channels ?? []).map((c) => ({ type: c.type, label: c.label, url: c.url ?? null })),
    deadline: {
      type: d.type ?? "unknown",
      start_month: d.start_month ?? null,
      start_day: d.start_day ?? null,
      end_month: d.end_month ?? null,
      end_day: d.end_day ?? null,
      // 只辦一次、跨年度的期間才有年份（見 research/README.md）
      start_year: d.start_year ?? null,
      end_year: d.end_year ?? null,
      // 一年有兩段以上申請期間時的第二段以後（見 research/README.md）
      extra_windows: d.extra_windows ?? null,
      note: d.note ?? "",
      extra_lines: d.extra_lines ?? null,
      budget_limited: d.budget_limited ?? null,
      last_checked: d.last_checked ?? null,
      confirmed_through: d.confirmed_through ?? null,
    },
    faqs: (item.faqs ?? []).map((f) => ({ q: f.q, a: f.a, source_url: f.source_url ?? null })),
    pitfalls: item.pitfalls ?? [],
    related_calculator: item.related_calculator ?? null,
    sources: (item.sources ?? []).map(normalizeSource),
    last_known_update: item.last_known_update ?? null,
    unverified_fields: item.unverified_fields ?? [],
    verified_at: item.verified_at ?? null,
    verification_summary: item.verification_summary ?? null,
    late_consequence: item.late_consequence
      ? {
          text: item.late_consequence.text,
          short: item.late_consequence.short,
          apply_now: item.late_consequence.apply_now,
          sources: (item.late_consequence.sources ?? []).map(normalizeSource),
        }
      : null,
    year_end_notice: item.year_end_notice
      ? {
          from: item.year_end_notice.from,
          to: item.year_end_notice.to,
          title: item.year_end_notice.title,
          lines: item.year_end_notice.lines,
          sources: (item.year_end_notice.sources ?? []).map(normalizeSource),
        }
      : null,
  };
}

function normalizeSource(s) {
  return { url: s.url, title: s.title, publisher: s.publisher ?? null, accessed: s.accessed ?? null };
}

// 1. 讀 topics
const topics = listJson(path.join(researchDir, "topics")).map((f) => ({ file: f, data: readJson(f) }));
if (topics.length === 0) {
  console.error(`找不到研究輸出：${path.join(researchDir, "topics")} 沒有 JSON`);
  process.exit(1);
}

// 2. 讀 verified / removed / overrides
const verified = new Map();
for (const f of listJson(path.join(researchDir, "verified"))) {
  const v = readJson(f);
  if (v && typeof v === "object" && v.id) verified.set(v.id, v);
}
// 重點核對補丁：只允許改這些欄位，型別不對的修正直接略過（印警告），不讓核對員的筆誤弄壞資料
const patches = new Map();
for (const f of listJson(path.join(researchDir, "patches"))) {
  const v = readJson(f);
  if (v && typeof v === "object" && v.id) patches.set(v.id, v);
}
const warnings = [];
const isNumOrNull = (v) => v === null || (typeof v === "number" && Number.isFinite(v));
const PATCH_RULES = {
  "amount.text": (v) => typeof v === "string" && v.length > 0,
  "amount.min": isNumOrNull,
  "amount.max": isNumOrNull,
  "amount.unit": (v) => v === null || typeof v === "string",
  "amount.formula": (v) => v === null || typeof v === "string",
  "deadline.type": (v) => DEADLINE_TYPES.includes(v),
  "deadline.start_month": (v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 12),
  "deadline.end_month": (v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 12),
  "deadline.start_day": (v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 31),
  "deadline.end_day": (v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 31),
  "deadline.note": (v) => typeof v === "string",
  status_2026: (v) => STATUSES.includes(v),
  official_url: (v) => typeof v === "string" && /^https?:\/\//.test(v),
  summary: (v) => typeof v === "string" && v.length > 0,
};

function applyPatch(item, patch) {
  const out = structuredClone(item);
  let applied = 0;
  for (const c of patch.corrections ?? []) {
    const rule = PATCH_RULES[c.path];
    let value;
    try {
      value = JSON.parse(c.new_value_json);
    } catch {
      value = c.new_value_json; // 核對員忘了加引號的字串
    }
    if (!rule || !rule(value)) {
      warnings.push(`${item.id}: 略過修正 ${c.path} = ${String(c.new_value_json).slice(0, 60)}（欄位不允許或型別不符）`);
      continue;
    }
    const [head, tail] = c.path.split(".");
    if (tail) out[head] = { ...out[head], [tail]: value };
    else out[head] = value;
    applied++;
  }
  if (patch.verdict === "confirmed" || patch.verdict === "corrected") {
    out.verified_at = patch.verified_at ?? null;
    out.verification_summary = patch.summary ?? null;
  }
  return { item: out, applied };
}

const removedFile = path.join(researchDir, "removed.json");
const removed = new Set(fs.existsSync(removedFile) ? readJson(removedFile) : []);
const overridesFile = path.join(researchDir, "overrides.json");
const overrides = fs.existsSync(overridesFile) ? readJson(overridesFile) : {};
// 三分類不放在主題檔裡：研究員寫的是內容，「這一項算補助還是繳費期限」是產品上的判斷，集中在一個檔好對照。
// 試算結果頁靠它把牌照稅、租約須知和「可以領的錢」分開列。
const KINDS = ["benefit", "obligation", "info"];
const kindsFile = path.join(researchDir, "kinds.json");
const kinds = fs.existsSync(kindsFile) ? readJson(kindsFile) : {};

// check-urls.mjs 查到的失效連結（404／410）：來源與問答的連結直接拿掉，官方網址失效則必須用 overrides 換掉
const deadFile = path.join(researchDir, "dead-urls.json");
const dead = new Set(fs.existsSync(deadFile) ? readJson(deadFile) : []);
function dropDeadUrls(item) {
  if (dead.size === 0) return item;
  const sources = item.sources.filter((s) => !dead.has(s.url));
  // late_consequence、year_end_notice 的來源詳情頁也會列出。這兩個不留「全失效就保留原樣」的退路：
  // 沒有來源的「錯過會怎樣」不能放，讓後面的來源數量檢查把它擋下
  const live = (list) => (list ?? []).filter((s) => !dead.has(s.url));
  return {
    ...item,
    late_consequence: item.late_consequence ? { ...item.late_consequence, sources: live(item.late_consequence.sources) } : item.late_consequence,
    year_end_notice: item.year_end_notice ? { ...item.year_end_notice, sources: live(item.year_end_notice.sources) } : item.year_end_notice,
    sources: sources.length > 0 ? sources : item.sources,
    channels: item.channels.map((c) => (c.url && dead.has(c.url) ? { ...c, url: null } : c)),
    faqs: item.faqs.map((f) => (f.source_url && dead.has(f.source_url) ? { ...f, source_url: null } : f)),
  };
}

// 3. 合併
const items = [];
const generalFaqs = [];
const seen = new Map();
let verifiedCount = 0;
let patchedCount = 0;
let correctionCount = 0;
let overrideCount = 0;
const seenFaq = new Set();
for (const { file, data } of topics) {
  const topic = data.topic ?? path.basename(file, ".json");
  for (const raw of data.items ?? []) {
    if (removed.has(raw.id)) continue;
    let item = raw;
    if (verified.has(raw.id)) {
      item = verified.get(raw.id);
      verifiedCount++;
    }
    item = normalizeItem({ ...item, topic });
    if (patches.has(raw.id)) {
      const r = applyPatch(item, patches.get(raw.id));
      item = r.item;
      correctionCount += r.applied;
      if (item.verified_at) patchedCount++;
    }
    if (overrides[raw.id]) {
      // _why 只是給人看的理由，不進資料；conditions／amount／deadline 逐欄合併，其餘欄位整個取代
      const { _why, ...ov } = overrides[raw.id];
      void _why;
      for (const [key, value] of Object.entries(ov)) {
        const nested = ["conditions", "amount", "deadline"].includes(key) && value && typeof value === "object";
        item = { ...item, [key]: nested ? { ...item[key], ...value } : value };
      }
      overrideCount++;
    }
    item = dropDeadUrls(item);
    check(KINDS.includes(kinds[item.id]), `${item.id}: research/kinds.json 沒有這一項的分類，補上 ${KINDS.join("／")} 其中一個（寫法見 research/README.md）`);
    item = { ...item, kind: kinds[item.id] };
    check(!dead.has(item.official_url), `${item.id}: official_url 在 dead-urls.json 裡，請在 overrides.json 換成有效網址`);
    validateItem(item, path.basename(file));
    if (seen.has(item.id)) {
      problems.push(`id 重複：${item.id}（${seen.get(item.id)} 與 ${path.basename(file)}）`);
      continue;
    }
    seen.set(item.id, path.basename(file));
    items.push(item);
  }
  for (const f of data.general_faqs ?? []) {
    if (!f?.q || !f?.a) continue;
    // 不同主題的研究員會寫到同一題（例如「房東不同意可以申請嗎」），留先出現的那則
    const key = f.q.replace(/[\s？?。，,！!]/g, "");
    if (seenFaq.has(key)) continue;
    seenFaq.add(key);
    generalFaqs.push({ q: f.q, a: f.a, source_url: f.source_url && !dead.has(f.source_url) ? f.source_url : null, tags: Array.isArray(f.tags) ? f.tags : [], topic });
  }
}

for (const id of Object.keys(overrides)) check(seen.has(id) || removed.has(id), `overrides.json 的 ${id} 不存在於任何主題檔`);
for (const id of Object.keys(kinds)) check(seen.has(id) || removed.has(id), `kinds.json 的 ${id} 不存在於任何主題檔`);

if (problems.length > 0) {
  console.error(`資料檢查失敗（${problems.length} 個問題）：`);
  for (const p of problems) console.error(" -", p);
  process.exit(1);
}

// 4. 排序：分類順序 → 全國在前 → 名稱
items.sort((a, b) => {
  const c = CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category);
  if (c !== 0) return c;
  const l = (a.level === "central" ? 0 : 1) - (b.level === "central" ? 0 : 1);
  if (l !== 0) return l;
  return a.name.localeCompare(b.name, "zh-Hant");
});

// 版本只有日期，同一天重建兩次會是同一個版本字串，已安裝的 app 分不出哪一份比較新。
// 所以另外帶內容雜湊與產生時間：版本相同時，雜湊不同而且產生時間較晚的才算新。
// 內容沒變就沿用上次的產生時間，重跑建置不會讓沒改過的資料看起來變新，也不會每次都產生 git 差異。
const hash = crypto.createHash("sha256").update(JSON.stringify({ items, general_faqs: generalFaqs })).digest("hex").slice(0, 16);
let previous = null;
try {
  previous = JSON.parse(fs.readFileSync(path.join(ROOT, "src/data/subsidies.json"), "utf8"));
} catch {
  // 第一次建置，沒有舊檔
}
const previousVersion = typeof previous?.version === "string" ? previous.version : "";
const unchanged = previous?.hash === hash;

// 已安裝的 app 用字串比大小判斷哪一版新，版本只能往前。
// 沒指定版本時：內容沒變就沿用上一版的日期（重跑建置不產生差異）；內容變了用今天，但不早於上一版。
let version;
if (requestedVersion !== null) {
  if (previousVersion && requestedVersion < previousVersion) {
    console.error(`--version ${requestedVersion} 比上一版 ${previousVersion} 舊。已安裝的 app 會把它當成舊資料而不更新。`);
    process.exit(1);
  }
  version = requestedVersion;
} else if (unchanged && previousVersion) {
  version = previousVersion;
} else {
  version = previousVersion > today ? previousVersion : today;
}

let generatedAt = new Date().toISOString();
if (unchanged && previousVersion === version && typeof previous.generated_at === "string") generatedAt = previous.generated_at;
const dataset = { version, generated_at: generatedAt, hash, items, general_faqs: generalFaqs };
const json = JSON.stringify(dataset, null, 2) + "\n";
for (const out of ["src/data/subsidies.json", "public/data/subsidies.json"]) {
  const target = path.join(ROOT, out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, json);
}

// 列表、試算、時程表只需要這些欄位。完整資料約 1 MB，若整包當 props 傳給 client component，
// 每個列表頁的 HTML 都會被撐到 900 KB 以上；精簡索引讓它們共用一個約四分之一大小的 chunk。
// year_end_notice 只有少數項目有，補助首頁和時程表要拿它組年底卡
// kind、late_consequence、needs_purchase 給試算結果頁：分「可以領的／要繳要辦的／須知」、挑出「現在就能送件」的項目、
// 不把要先買東西才領得到的補助放進「先處理」
const INDEX_FIELDS = ["id", "name", "short_name", "category", "kind", "level", "city", "agency", "summary", "eligibility", "amount", "conditions", "deadline", "status_2026", "confidence", "topic", "year_end_notice", "late_consequence", "needs_purchase", "check_hint"];
const index = {
  version,
  generated_at: generatedAt,
  hash,
  items: items.map((item) => Object.fromEntries(INDEX_FIELDS.map((k) => [k, item[k]]))),
};
fs.writeFileSync(path.join(ROOT, "src/data/subsidies-index.json"), JSON.stringify(index) + "\n");

// 只有 id 的清單（約 3 KB）。提醒頁與通知點擊要判斷「這個補助頁在這一版還在不在」，
// 為了這件事載入 370 KB 的精簡索引不划算。
fs.writeFileSync(path.join(ROOT, "src/data/subsidy-ids.json"), JSON.stringify(items.map((item) => item.id)) + "\n");

const byCat = {};
for (const i of items) byCat[i.category] = (byCat[i.category] ?? 0) + 1;
console.log(`版本 ${version}：${items.length} 個項目、${generalFaqs.length} 則一般問答、${topics.length} 個主題檔`);
console.log(`二次核對：${patchedCount + verifiedCount} 個項目（補丁修正 ${correctionCount} 個欄位）；人工覆寫 ${overrideCount} 個項目；排除 ${removed.size} 個重複項目`);
for (const w of warnings) console.warn("警告：", w);
console.log("分類：", Object.entries(byCat).map(([k, v]) => `${k} ${v}`).join("，"));
console.log(`信心：high ${items.filter((i) => i.confidence === "high").length}／medium ${items.filter((i) => i.confidence === "medium").length}／low ${items.filter((i) => i.confidence === "low").length}`);
