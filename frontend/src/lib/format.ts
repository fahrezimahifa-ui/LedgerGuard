export type DisplayCurrency = "USD" | "IDR";

export const DEFAULT_FX_USD_IDR = 15850;

export function formatMoneyFromCents(
  cents: number,
  currency: DisplayCurrency = "USD",
  fxRate: number = DEFAULT_FX_USD_IDR,
  compact: boolean = false
): string {
  const usd = cents / 100;
  return formatMoneyFromUsd(usd, currency, fxRate, compact);
}

export function formatMoneyFromUsd(
  usd: number,
  currency: DisplayCurrency = "USD",
  fxRate: number = DEFAULT_FX_USD_IDR,
  compact: boolean = false
): string {
  const absVal = Math.abs(currency === "IDR" ? usd * fxRate : usd);
  const sign = usd < 0 ? "-" : "";

  if (currency === "IDR") {
    if (compact) {
      if (absVal >= 1_000_000_000_000) return `${sign}Rp ${(absVal / 1_000_000_000_000).toFixed(2)}T`;
      if (absVal >= 1_000_000_000) return `${sign}Rp ${(absVal / 1_000_000_000).toFixed(2)}B`;
      if (absVal >= 1_000_000) return `${sign}Rp ${(absVal / 1_000_000).toFixed(1)}M`;
    }
    return `${sign}Rp ${Math.round(absVal).toLocaleString("en-US")}`;
  }

  if (compact) {
    if (absVal >= 1_000_000) return `${sign}$${(absVal / 1_000_000).toFixed(2)}M`;
    if (absVal >= 1_000) return `${sign}$${(absVal / 1_000).toFixed(1)}K`;
  }
  return `${sign}$${absVal.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatShortTime(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function randomIdemKey(prefix = "lg"): string {
  const rand = Math.random().toString(36).slice(2, 10).toUpperCase();
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

const ACRONYMS = new Set([
  "BNPL",
  "SME",
  "SAR",
  "AML",
  "KYC",
  "PD",
  "LGD",
  "EAD",
  "PSI",
  "GL",
  "ID",
  "US",
  "SG",
  "DLQ",
  "HMAC",
  "API",
]);

export function humanizeLabel(raw: string): string {
  return raw
    .replace(/_/g, " ")
    .split(/\s+/)
    .map((word) => {
      const upper = word.toUpperCase();
      if (ACRONYMS.has(upper)) return upper;
      return word.toLowerCase().replace(/^[a-z]/, (c) => c.toUpperCase());
    })
    .join(" ");
}
