import { describe, expect, it } from "vitest";
import { canonicalStudentId, isValidStudentId, normalizeStudentId, STUDENT_ID_MESSAGE } from "../server/security/registry.js";
import { schemas } from "../server/validation.js";

describe("student ID format", () => {
  it("accepts PUIT/ IDs and plain digits, canonicalising them to the same unique ID", () => {
    expect(canonicalStudentId("PUIT/23210060")).toBe("PUIT/23210060");
    expect(canonicalStudentId("puit/23210060")).toBe("PUIT/23210060");
    expect(canonicalStudentId("PUIT23210060")).toBe("PUIT/23210060");
    expect(canonicalStudentId("23210060")).toBe("PUIT/23210060");
    expect(canonicalStudentId("2321006000")).toBe("PUIT/2321006000");
    expect(normalizeStudentId("  puit / 23210060 ")).toBe("PUIT/23210060");
    expect(normalizeStudentId("23210060")).toBe(normalizeStudentId("PUIT/23210060"));
  });

  it("rejects IDs that are not 8 to 10 digits with an optional PUIT/ prefix", () => {
    for (const value of ["UG-2024-0001", "PUIT/123", "1234567", "12345678901", "PUIT/23A10060", ""]) {
      expect(isValidStudentId(value)).toBe(false);
      expect(canonicalStudentId(value)).toBeNull();
    }
  });

  it("enforces the format on registration and registry writes outside tests", () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const base = {
        fullName: "Test Student",
        studentId: "PUIT/23210060",
        email: "format@test.dev",
        phone: "0244000000",
        password: "K3lvin@Wave#2026",
        confirmPassword: "K3lvin@Wave#2026",
        consent: true as const,
      };
      expect(schemas.registerStart.safeParse(base).success).toBe(true);
      const bad = schemas.registerStart.safeParse({ ...base, studentId: "UG-2024-0001" });
      expect(bad.success).toBe(false);
      if (!bad.success) expect(bad.error.issues[0].message).toBe(STUDENT_ID_MESSAGE);
      expect(schemas.registryEntry.safeParse({ studentId: "23210060", fullName: "Test Student" }).success).toBe(true);
      expect(schemas.registryEntry.safeParse({ studentId: "HACK-1", fullName: "Hacker" }).success).toBe(false);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});
