// estimate: West Europe Hot LRS / Standard LRS rates captured in each currency from
// https://prices.azure.com/api/retail/prices on 2026-12-28.
const estimates = {
  USD: [0.0196, 0.018816, 0.018032, 0.045],
  EUR: [0.0179, 0.0172, 0.0164, 0.041],
  CZK: [0.4362, 0.4187, 0.4013, 1.0014],
};
const estimate = (currency) => ({
  currency,
  region: "westeurope",
  source: "estimate",
  checkedAt: "2026-12-28T00:00:00.000Z",
  blobTiers: [0, 51200, 512000].map((fromGiB, index) => ({ fromGiB, perGiBMonth: estimates[currency][index] })),
  tablePerGiBMonth: estimates[currency][3],
});

/** Public retail rates only; no account details or gallery data leave the API. */
function createStoragePricing(env, fetcher = fetch) {
  const region = env.GALLERY_STORAGE_REGION;
  const cache = new Map();
  const pending = new Map();

  async function load(currency) {
    try {
      if (!region || !/^[a-z0-9]+$/.test(region)) throw new Error("Storage region is not configured.");
      const filter = `serviceName eq 'Storage' and armRegionName eq '${region}' and priceType eq 'Consumption' and ` +
        "((productName eq 'General Block Blob v2' and skuName eq 'Hot LRS') or " +
        "(productName eq 'Tables' and skuName eq 'Standard LRS'))";
      const url = new URL("https://prices.azure.com/api/retail/prices");
      url.searchParams.set("currencyCode", currency);
      url.searchParams.set("$filter", filter);
      const response = await fetcher(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("Azure retail pricing is unavailable.");
      const data = await response.json();
      if (!Array.isArray(data.Items) || data.NextPageLink) throw new Error("Azure retail pricing is incomplete.");
      const rates = data.Items.filter((item) => item.currencyCode === currency && item.type === "Consumption" &&
        item.armRegionName === region && item.unitOfMeasure === "1 GB/Month" &&
        Number.isFinite(item.retailPrice) && item.retailPrice > 0 &&
        Number.isSafeInteger(item.tierMinimumUnits) && item.tierMinimumUnits >= 0 &&
        Date.parse(item.effectiveStartDate) <= Date.now());
      const blobTiers = rates.filter((item) => item.productName === "General Block Blob v2" &&
        item.skuName === "Hot LRS" && item.meterName === "Hot LRS Data Stored")
        .map((item) => ({ fromGiB: item.tierMinimumUnits, perGiBMonth: item.retailPrice }))
        .sort((a, b) => a.fromGiB - b.fromGiB);
      const tables = rates.filter((item) => item.productName === "Tables" &&
        item.skuName === "Standard LRS" && item.meterName === "LRS Data Stored" && item.tierMinimumUnits === 0);
      if (blobTiers[0]?.fromGiB !== 0 || blobTiers.some((tier, i) => i && tier.fromGiB === blobTiers[i - 1].fromGiB) ||
          tables.length !== 1) throw new Error("Azure retail storage rates are missing or ambiguous.");
      return {
        currency, region, source: "live", checkedAt: new Date().toISOString(),
        blobTiers, tablePerGiBMonth: tables[0].retailPrice,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Azure retail pricing could not be read.";
      return { ...estimate(currency), warning: `${detail} Using the saved West Europe price estimate.` };
    }
  }

  return async (currency = "USD") => {
    if (!Object.hasOwn(estimates, currency)) throw new Error("Unsupported storage currency.");
    const cached = cache.get(currency);
    if (cached && Date.now() < cached.expires) return cached.result;
    if (!pending.has(currency)) pending.set(currency, load(currency).then((result) => {
      cache.set(currency, { result, expires: Date.now() + (result.source === "live" ? 24 * 60 : 15) * 60_000 });
      return result;
    }).finally(() => { pending.delete(currency); }));
    return pending.get(currency);
  };
}

module.exports = { createStoragePricing };
