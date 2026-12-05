import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import dataset from "../../src/data/subsidies.json";
import { evaluate } from "../../src/lib/subsidy/eligibility";
import { EMPTY_PROFILE } from "../../src/lib/subsidy/profile";
import type { Subsidy } from "../../src/lib/subsidy/types";

const items = dataset.items as Subsidy[];
function item(id: string): Subsidy {
  const match = items.find((entry) => entry.id === id);
  if (!match) throw new Error(`資料裡找不到 ${id}`);
  return match;
}

describe("模擬測試後的補助資料修正", () => {
  it("每筆主要官方連結可通過遠端資料的 HTTPS 檢查", () => {
    expect(items.filter(({ official_url }) => new URL(official_url).protocol !== "https:").map(({ id }) => id)).toEqual([]);
  });

  it("勞保老年給付要核對過往加保和退保，國保繳費期限只適用承保年齡", () => {
    const retired = { ...EMPTY_PROFILE, age: 62, hasLaborInsurance: false };
    const pension = evaluate(item("labor-insurance-old-age-pension-age"), retired);
    expect(pension.verdict).toBe("maybe");
    expect(pension.unknown.join(" ")).toContain("曾加保勞保，且已離職退保");

    const premium = item("national-pension-premium-bimonthly-deadline");
    expect(premium.conditions).toMatchObject({ min_age: 25, max_age: 64 });
    expect(evaluate(premium, { ...EMPTY_PROFILE, age: 65, hasNationalPension: true }).verdict).toBe("not_eligible");
  });

  it.each([
    ["childcare-allowance-0-2", 2],
    ["toddler-care-subsidy-0-2", 3],
    ["parental-leave-allowance", 3],
  ] as const)("%s 不包含已滿 %i 歲的孩子", (id, age) => {
    const subsidy = item(id);
    expect(subsidy.conditions.child_age_max).toBe(age - 1);
    expect(evaluate(subsidy, {
      ...EMPTY_PROFILE, hasChildren: true, childrenAges: [age], isPregnantOrNewborn: false,
    }).verdict).toBe("not_eligible");
  });

  it("新青安先確認是否購屋，公益出租人的稅賦優惠限出租住宅的房東", () => {
    expect(item("youth-safe-home-loan-3").needs_purchase).toBe(true);
    expect(item("public-welfare-landlord-tax-benefits").conditions.special_identity).toBe("出租住宅的房東");
  });

  it("失業給付用法定比率，通勤月票用票價說明，各自不顯示為金額區間", () => {
    const unemployment = item("unemployment-benefit");
    expect(unemployment.amount).toMatchObject({ min: null, max: null });
    expect(unemployment.amount.text).toMatch(/^平均月投保薪資的 60%（有眷屬最高 80%），最長 6 或 9 個月/);
    expect(item("tpass-commuter-pass-2026").amount).toMatchObject({ min: null, max: null });
    expect(item("tpass-commuter-pass-2026").amount.text).toContain("票價");
  });

  it("116 年 5 月報稅使用 115 年度數字，房屋稅另列自住稅率申請期限", () => {
    const filing = item("income-tax-filing-2026");
    expect(filing.name).toContain("116 年 5 月申報 115 年度所得");
    expect(filing.amount.text).toEqual(expect.stringContaining("101,000 元"));
    expect(filing.amount.text).toEqual(expect.stringContaining("136,000 元"));
    expect(filing.amount.text).toEqual(expect.stringContaining("272,000 元"));
    expect(item("house-tax-may").deadline.extra_lines).toContainEqual({
      label: "自住稅率申請", text: "每年 3/22 前辦妥戶籍並申請（遇假日順延）。",
    });
  });

  it("老農津貼摘要採勞保局列的現行金額，移除已過的入帳日", () => {
    const allowance = item("elderly-farmer-allowance");
    expect(allowance.summary).toContain("全額 8,110 元、半額 4,055 元");
    expect(allowance.summary).not.toMatch(/11\s*(?:\/|月\s*)20/);
  });

  it("勞保紓困貸款連結不指向複利計算機，繳款說明同時涵蓋受僱和會員", () => {
    expect(item("labor-insurance-relief-loan").related_calculator).toBeNull();
    const premium = item("nhi-labor-insurance-premium-monthly-deadline");
    expect(premium.eligibility[0]).toContain("受僱者由投保單位扣繳");
    expect(premium.eligibility[0]).toContain("職業工會、農漁會會員");
  });

  it("提醒家長送育兒津貼、說明成長津貼仍待公告，並在摘要標出已截止的勞保貸款", () => {
    const notice = item("childcare-allowance-0-2").year_end_notice;
    expect(notice?.title).toBe("還沒送育兒津貼的 2 歲以下孩子，12/31 前送");
    expect(notice?.lines.join(" ")).toContain("去年出生");
    expect(item("child-growth-allowance").summary).toMatch(/^目前還不能領：申請方式、開始日期、受理單位都還沒公告/);
    const loan = item("labor-insurance-relief-loan");
    expect(loan.summary).toMatch(/^115 年度已截止/);
    expect(loan.deadline.extra_lines?.[0]?.text).toContain("115 年度已截止");
  });
});

it("資料建置擋下 patch 核對摘要中的維護欄位名稱", () => {
  const dir = mkdtempSync(join(tmpdir(), "haosuan-verification-"));
  try {
    const script = join(dir, "scripts", "subsidy", "build-data.mjs");
    mkdirSync(join(dir, "scripts", "subsidy"), { recursive: true });
    mkdirSync(join(dir, "research", "topics"), { recursive: true });
    mkdirSync(join(dir, "research", "patches"), { recursive: true });
    copyFileSync(new URL("../../scripts/subsidy/build-data.mjs", import.meta.url), script);
    const words = ["fixed_annual", "start_year", "end_year", "overrides"];
    const fixtures = words.map((word, index) => {
      const id = `sample-${index}`;
      writeFileSync(join(dir, "research", "patches", `${id}.json`), JSON.stringify({
        id, verdict: "confirmed", summary: `維護 ${word} 欄位`,
      }));
      return { ...item("culture-coin-youth-2026"), id };
    });
    writeFileSync(join(dir, "research", "topics", "test.json"), JSON.stringify({ items: fixtures }));
    writeFileSync(join(dir, "research", "kinds.json"), JSON.stringify(
      Object.fromEntries(fixtures.map(({ id }) => [id, "benefit"])),
    ));
    const result = spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8" });
    expect(result.status).toBe(1);
    for (const { id } of fixtures) {
      expect(result.stderr).toContain(`${id}: verification_summary 會顯示給使用者`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
