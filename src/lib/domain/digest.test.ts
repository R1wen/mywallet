import { describe, expect, it } from "vitest";
import { buildDigest, DIGEST_HOUR, isDigestTime, parisHour } from "./digest";

const all = { upcoming: true, pending: true };

describe("buildDigest", () => {
  it("lists tomorrow's labels and the occurrences to validate, never an amount", () => {
    expect(buildDigest({ tomorrow: ["Loyer", "Netflix"], pendingCount: 1, prefs: all })).toEqual({
      title: "myWallet",
      body: "Demain : Loyer, Netflix · 1 échéance à valider",
      badge: 1,
    });
  });

  it.each([
    [["Loyer"], 0, "Demain : Loyer"],
    [[], 2, "2 échéances à valider"],
    [["A", "B", "C", "D"], 0, "Demain : A, B, C et 1 autre"],
    [["A", "B", "C", "D", "E"], 3, "Demain : A, B, C et 2 autres · 3 échéances à valider"],
  ])("tomorrow %j with %i pending -> %j", (tomorrow, pendingCount, body) => {
    expect(buildDigest({ tomorrow, pendingCount, prefs: all })?.body).toBe(body);
  });

  it("shortens a long label", () => {
    const body = buildDigest({ tomorrow: ["x".repeat(60)], pendingCount: 0, prefs: all })?.body;
    expect(body).toBe(`Demain : ${"x".repeat(39)}…`);
  });

  it("sends nothing when there is nothing to say", () => {
    expect(buildDigest({ tomorrow: [], pendingCount: 0, prefs: all })).toBeNull();
  });

  it("follows the preferences but keeps the badge up to date", () => {
    expect(
      buildDigest({
        tomorrow: ["Loyer"],
        pendingCount: 2,
        prefs: { upcoming: false, pending: true },
      }),
    ).toEqual({ title: "myWallet", body: "2 échéances à valider", badge: 2 });
    expect(
      buildDigest({
        tomorrow: ["Loyer"],
        pendingCount: 2,
        prefs: { upcoming: true, pending: false },
      }),
    ).toEqual({ title: "myWallet", body: "Demain : Loyer", badge: 2 });
    expect(
      buildDigest({
        tomorrow: ["Loyer"],
        pendingCount: 2,
        prefs: { upcoming: false, pending: false },
      }),
    ).toBeNull();
  });
});

describe("digest time", () => {
  it.each([
    // Hiver (UTC+1) : 6 h UTC = 7 h à Paris.
    ["2026-12-26T06:00:00Z", 7, true],
    ["2026-12-26T06:59:00Z", 7, true],
    ["2026-12-26T05:30:00Z", 6, false],
    // Été (UTC+2) : 5 h UTC = 7 h à Paris, 6 h UTC = 8 h.
    ["2027-07-01T05:10:00Z", 7, true],
    ["2027-07-01T06:10:00Z", 8, false],
    // Changement d'heure (28 mars 2027, 2 h -> 3 h).
    ["2027-03-28T05:00:00Z", 7, true],
  ])("%s is %i h in Paris (digest: %s)", (iso, hour, digest) => {
    expect(parisHour(new Date(iso))).toBe(hour);
    expect(isDigestTime(new Date(iso))).toBe(digest);
  });

  it("sends at 7 h", () => {
    expect(DIGEST_HOUR).toBe(7);
  });
});
