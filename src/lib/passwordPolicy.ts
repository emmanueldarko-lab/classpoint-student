export interface PasswordChecks {
  length: boolean;
  lower: boolean;
  upper: boolean;
  number: boolean;
  special: boolean;
  noSpaces: boolean;
  noRepeats: boolean;
}

/** Client-side mirror of the server password policy (hints only). */
export function passwordChecks(password: string): PasswordChecks {
  return {
    length: password.length >= 10,
    lower: /[a-z]/.test(password),
    upper: /[A-Z]/.test(password),
    number: /[0-9]/.test(password),
    special: /[^A-Za-z0-9]/.test(password),
    noSpaces: password.length > 0 && !/\s/.test(password),
    noRepeats: password.length > 0 && !/(.)\1{3,}/.test(password.toLowerCase()),
  };
}

export function passwordPolicyReady(password: string) {
  const checks = passwordChecks(password);
  return Object.values(checks).every(Boolean);
}

export const PASSWORD_RULES: Array<{ key: keyof PasswordChecks; label: string }> = [
  { key: "length", label: "At least 10 characters" },
  { key: "upper", label: "One uppercase letter (A–Z)" },
  { key: "lower", label: "One lowercase letter (a–z)" },
  { key: "number", label: "One number (0–9)" },
  { key: "special", label: "One special character (! @ # $ % …)" },
  { key: "noSpaces", label: "No spaces" },
  { key: "noRepeats", label: "No character repeated 4+ times in a row" },
];
