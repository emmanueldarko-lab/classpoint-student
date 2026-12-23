import { describe, expect, it } from "vitest";
import { emailAddressProblem, emailDomain } from "../server/security/email-validation.js";

describe("production email validation", () => {
  it("accepts real-world addresses", () => {
    expect(emailAddressProblem("ama.mensah@gmail.com")).toBeNull();
    expect(emailAddressProblem("kofi+attendance@outlook.com")).toBeNull();
    expect(emailAddressProblem("student@university.edu.gh")).toBeNull();
  });

  it("rejects malformed addresses", () => {
    for (const bad of ["", "ama", "ama@", "@gmail.com", "ama@gmail", "ama..mensah@gmail.com", "ama@gmail..com", "ama@-gmail.com"]) {
      expect(emailAddressProblem(bad), bad).toBe("Enter a valid email address.");
    }
  });

  it("rejects reserved example/test domains and disposable inboxes", () => {
    expect(emailAddressProblem("ama@example.com")).toMatch(/real email address/i);
    expect(emailAddressProblem("ama@school.test")).toMatch(/real email address/i);
    expect(emailAddressProblem("ama@mailinator.com")).toMatch(/permanent email address/i);
    expect(emailAddressProblem("ama@yopmail.com")).toMatch(/permanent email address/i);
  });

  it("extracts the domain", () => {
    expect(emailDomain("Ama.Mensah@Gmail.COM")).toBe("gmail.com");
    expect(emailDomain("not-an-email")).toBe("");
  });
});
