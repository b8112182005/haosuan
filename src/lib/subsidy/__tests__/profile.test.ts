import { describe, it, expect, vi } from "vitest";
import { EMPTY_PROFILE, PROFILE_STEPS, answeredCount, unansweredSteps, type Profile } from "../profile";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: storage.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => { storage.set(key, value); },
    remove: async ({ key }: { key: string }) => { storage.delete(key); },
  },
}));

const FULL: Profile = {
  city: "新北市",
  age: 32,
  monthlyIncome: 42000,
  isRenting: true,
  ownsHome: false,
  hasChildren: true,
  childrenAges: [1],
  isPregnantOrNewborn: false,
  isMarried: true,
  hasLaborInsurance: true,
  hasNationalPension: false,
  isDisabled: false,
  lowIncome: "none",
  isStudent: false,
  isUnemployed: false,
  isIndigenous: false,
  isFarmer: false,
  ownsVehicle: "scooter",
};

describe("unansweredSteps", () => {
  it("空白條件回 7 題，順序同問答", () => {
    expect(unansweredSteps(EMPTY_PROFILE)).toEqual(PROFILE_STEPS);
    expect(unansweredSteps(EMPTY_PROFILE)).toHaveLength(7);
  });

  it("全填回空陣列", () => {
    expect(unansweredSteps(FULL)).toEqual([]);
  });

  it("只填縣市與車輛，回其餘 5 題", () => {
    const p = { ...EMPTY_PROFILE, city: "台北市", ownsVehicle: "none" as const };
    expect(unansweredSteps(p)).toEqual(["age", "income", "housing", "family", "status"]);
  });

  it("答「沒有」「0」「不是」也算回答", () => {
    const p = { ...EMPTY_PROFILE, monthlyIncome: 0, isStudent: false, ownsHome: false };
    expect(unansweredSteps(p)).toEqual(["city", "age", "family", "vehicle"]);
  });

  it.each(["isIndigenous", "isFarmer"] as const)("%s 回答「不是」也算答過身分題", (field) => {
    expect(unansweredSteps({ ...EMPTY_PROFILE, [field]: false })).not.toContain("status");
  });
});

describe("個人條件與草稿儲存", () => {
  const profileKey = "haoti.profile.v1";
  const draftKey = "haoti.profileDraft.v1";

  async function reloadProfileModule() {
    vi.resetModules();
    return import("../profile");
  }

  it("清理不合法的縣市、身分及數字，舊資料缺少的新欄位當作沒答", async () => {
    const profile = await reloadProfileModule();
    storage.set(profileKey, JSON.stringify({
      city: "臺灣".repeat(500),
      age: 121,
      monthlyIncome: 100_000_001,
      lowIncome: "low".repeat(500),
      isRenting: true,
      isFarmer: "true",
    }));
    expect(await profile.loadProfile()).toEqual({ ...EMPTY_PROFILE, isRenting: true });
    await profile.saveProfile({ ...EMPTY_PROFILE, city: "台東縣", age: 120, monthlyIncome: 100_000_000, isIndigenous: true });
    expect(await profile.loadProfile()).toMatchObject({
      city: "台東縣", age: 120, monthlyIncome: 100_000_000, isIndigenous: true,
    });
    await profile.clearProfile();
  });

  it("重載後草稿保留答案與題號，獨立於正式條件，重填時可以清除", async () => {
    let profile = await reloadProfileModule();
    const draft = { ...EMPTY_PROFILE, city: "台北市", isFarmer: false };
    await profile.saveProfileDraft(draft, 5);
    profile = await reloadProfileModule();
    expect(storage.has(profileKey)).toBe(false);
    expect(await profile.loadProfile()).toBeNull();
    expect(await profile.loadProfileDraft()).toEqual({ profile: draft, step: 5 });
    await Promise.all([profile.saveProfileDraft(draft, 6), profile.clearProfileDraft()]);
    expect(await profile.loadProfileDraft()).toBeNull();
  });

  it("清除已過 24 小時與題號不合法的草稿", async () => {
    const profile = await reloadProfileModule();
    storage.set(draftKey, JSON.stringify({ profile: FULL, step: 6, savedAt: Date.now() - 86_400_000 }));
    expect(await profile.loadProfileDraft()).toBeNull();
    expect(storage.has(draftKey)).toBe(false);
    storage.set(draftKey, JSON.stringify({ profile: FULL, step: 7, savedAt: Date.now() }));
    expect(await profile.loadProfileDraft()).toBeNull();
    expect(storage.has(draftKey)).toBe(false);
  });
});

describe("answeredCount", () => {
  it("等於題數減沒回答的題數", () => {
    expect(answeredCount(EMPTY_PROFILE)).toBe(0);
    expect(answeredCount(FULL)).toBe(7);
    expect(answeredCount({ ...EMPTY_PROFILE, city: "台北市" })).toBe(1);
  });
});

describe("peekProfile：不等 Preferences 就拿得到這次存過的條件", () => {
  it("還沒讀過是 undefined；存過之後馬上拿得到；清除後是 null", async () => {
    vi.resetModules();
    const fresh = await import("../profile");
    expect(fresh.peekProfile()).toBeUndefined();
    await fresh.saveProfile({ ...fresh.EMPTY_PROFILE, city: "新北市", age: 32 });
    expect(fresh.peekProfile()?.city).toBe("新北市");
    expect(await fresh.loadProfile()).toEqual(fresh.peekProfile());
    await fresh.clearProfile();
    expect(fresh.peekProfile()).toBeNull();
    expect(await fresh.loadProfile()).toBeNull();
  });
});
