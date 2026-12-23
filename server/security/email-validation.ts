import { promises as dns } from "node:dns";

/**
 * Production email hygiene: reject addresses that are syntactically invalid,
 * use reserved/example domains, or belong to known disposable inbox providers,
 * and confirm the domain can actually receive mail (MX or A/AAAA record).
 */

const DISPOSABLE_DOMAINS = new Set([
  "10minutemail.com",
  "10minutemail.net",
  "20minutemail.com",
  "burnermail.io",
  "dispostable.com",
  "emailondeck.com",
  "fakeinbox.com",
  "getnada.com",
  "grr.la",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "mailcatch.com",
  "maildrop.cc",
  "mailinator.com",
  "mailnesia.com",
  "mailnull.com",
  "mail.tm",
  "mintemail.com",
  "mohmal.com",
  "mytemp.email",
  "nada.email",
  "sharklasers.com",
  "spamgourmet.com",
  "temp-mail.io",
  "temp-mail.org",
  "tempmail.com",
  "tempmail.net",
  "tempmailaddress.com",
  "throwawaymail.com",
  "trashmail.com",
  "trashmail.net",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
]);

const RESERVED_DOMAINS = new Set(["example.com", "example.net", "example.org", "localhost"]);
const RESERVED_SUFFIXES = [".test", ".example", ".invalid", ".localhost"];

export function emailDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at === -1 ? "" : email.slice(at + 1).trim().toLowerCase();
}

/** Returns a human-readable problem, or null when the address is acceptable. */
export function emailAddressProblem(email: string): string | null {
  const value = email.trim().toLowerCase();
  if (value.length < 6 || value.length > 254) return "Enter a valid email address.";
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return "Enter a valid email address.";
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64) return "Enter a valid email address.";
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return "Enter a valid email address.";
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return "Enter a valid email address.";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)) {
    return "Enter a valid email address.";
  }
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  if (tld.length < 2 || /^\d+$/.test(tld)) return "Enter a valid email address.";
  if (RESERVED_DOMAINS.has(domain) || RESERVED_SUFFIXES.some((suffix) => domain.endsWith(suffix))) {
    return "Use a real email address. Example and test domains are not accepted.";
  }
  if (DISPOSABLE_DOMAINS.has(domain)) {
    return "Use a permanent email address. Temporary email providers are not accepted.";
  }
  return null;
}

/**
 * Checks whether the domain has MX records (or, per RFC 5321 fallback, an
 * A/AAAA record). Transient DNS failures and timeouts do not block sign-up;
 * only a definitive "no such domain / no mail record" result returns false.
 */
export async function emailDomainAcceptsMail(domain: string, timeoutMs = 3500): Promise<boolean> {
  const lookup = async (): Promise<boolean> => {
    try {
      const records = await dns.resolveMx(domain);
      if (records.length > 0) return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTFOUND" && code !== "ENODATA") return true;
    }
    try {
      const addresses = await dns.resolve4(domain);
      if (addresses.length > 0) return true;
    } catch {
      /* fall through to IPv6 */
    }
    try {
      const addresses = await dns.resolve6(domain);
      if (addresses.length > 0) return true;
    } catch {
      /* no address record */
    }
    return false;
  };
  return Promise.race([
    lookup(),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
  ]);
}
