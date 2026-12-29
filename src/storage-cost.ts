import type { StorageCurrency, StoragePricing } from "./store.ts";

export const currencySymbol: Record<StorageCurrency, string> = { USD: "$", EUR: "\u20ac", CZK: "K\u010d" };

export function formatStorageCost(amount: number, currency: StorageCurrency): string {
  const estimate = (value: number, symbol = "") => {
    const tiny = value > 0 && value < 0.01;
    const number = (tiny ? 0.01 : value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${tiny ? "<" : "~"}${symbol}${number}`;
  };
  const symbol = currencySymbol[currency];
  return `${estimate(amount, currency === "CZK" ? "" : symbol)} / ${estimate(amount * 12)}` +
    (currency === "CZK" ? ` ${symbol}` : "");
}

/** Azure storage's billed GB is binary (GiB), despite the retail meter's label. */
export function blobMonthlyCost(bytes: number, pricing: StoragePricing): number {
  const gib = bytes / 1024 ** 3;
  return pricing.blobTiers.reduce((cost, tier, index, tiers) => cost +
    Math.max(0, Math.min(gib, tiers[index + 1]?.fromGiB ?? Infinity) - tier.fromGiB) * tier.perGiBMonth, 0);
}

export function tableMonthlyCost(bytes: number, pricing: StoragePricing): number {
  return bytes / 1024 ** 3 * pricing.tablePerGiBMonth;
}
