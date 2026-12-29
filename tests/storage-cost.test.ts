import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { blobMonthlyCost, formatStorageCost, tableMonthlyCost } from "../src/storage-cost.ts";
import type { StoragePricing } from "../src/store.ts";

const require = createRequire(import.meta.url);
const { createStoragePricing } = require("../api/storage-pricing.js");
const GiB = 1024 ** 3;
const pricing: StoragePricing = {
  currency: "USD",
  region: "westeurope", source: "live", checkedAt: "2026-12-28T00:00:00.000Z",
  blobTiers: [
    { fromGiB: 0, perGiBMonth: 0.0196 },
    { fromGiB: 51200, perGiBMonth: 0.018816 },
    { fromGiB: 512000, perGiBMonth: 0.018032 },
  ],
  tablePerGiBMonth: 0.045,
};

const items = [
  ...pricing.blobTiers.map((tier) => ({
    productName: "General Block Blob v2", skuName: "Hot LRS", meterName: "Hot LRS Data Stored",
    retailPrice: tier.perGiBMonth, tierMinimumUnits: tier.fromGiB,
  })),
  { productName: "Tables", skuName: "Standard LRS", meterName: "LRS Data Stored",
    retailPrice: 0.045, tierMinimumUnits: 0 },
].map((item) => ({
  ...item, currencyCode: "USD", type: "Consumption", armRegionName: "westeurope",
  unitOfMeasure: "1 GB/Month", effectiveStartDate: "2020-01-01T00:00:00Z",
}));

test("monthly capacity costs use binary GB and charge each volume band only once", () => {
  assert.equal(blobMonthlyCost(0, pricing), 0);
  assert.equal(tableMonthlyCost(GiB, pricing), 0.045);
  assert.equal(blobMonthlyCost(GiB, pricing), 0.0196);
  assert.equal(blobMonthlyCost(51200 * GiB, pricing), 51200 * 0.0196);
  assert.equal(blobMonthlyCost(51201 * GiB, pricing), 51200 * 0.0196 + 0.018816);
  assert.equal(blobMonthlyCost(512001 * GiB, pricing), 51200 * 0.0196 + 460800 * 0.018816 + 0.018032);
});

test("month/year costs share one currency symbol and annualize before rounding", () => {
  const number = (value: number) => value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  for (const [amount, month, year] of [
    [0, `~${number(0)}`, `~${number(0)}`],
    [0.0001, `<${number(0.01)}`, `<${number(0.01)}`],
    [0.001, `<${number(0.01)}`, `~${number(0.01)}`],
    [0.0196, `~${number(0.02)}`, `~${number(0.24)}`],
    [0.1, `~${number(0.1)}`, `~${number(1.2)}`],
  ] as const) {
    assert.equal(formatStorageCost(amount, "USD"), `${month[0]}$${month.slice(1)} / ${year}`);
    assert.equal(formatStorageCost(amount, "EUR"), `${month[0]}\u20ac${month.slice(1)} / ${year}`);
    assert.equal(formatStorageCost(amount, "CZK"), `${month} / ${year} K\u010d`);
  }
});

test("each currency uses its own online rates and independent cache", async () => {
  const calls: string[] = [];
  const get = createStoragePricing({ GALLERY_STORAGE_REGION: "westeurope" }, async (url: URL) => {
    const currency = url.searchParams.get("currencyCode")!;
    calls.push(currency);
    const multiplier = currency === "EUR" ? 0.9 : 22;
    return Response.json({ Items: items.map((item) => ({
      ...item, currencyCode: currency, retailPrice: item.retailPrice * multiplier,
    })) });
  });
  const eur = await get("EUR");
  const czk = await get("CZK");
  assert.equal(eur.source, "live");
  assert.equal(eur.currency, "EUR");
  assert.equal(eur.blobTiers[0].perGiBMonth, 0.0196 * 0.9);
  assert.equal(czk.source, "live");
  assert.equal(czk.currency, "CZK");
  assert.equal(czk.blobTiers[0].perGiBMonth, 0.0196 * 22);
  assert.equal(await get("EUR"), eur);
  assert.deepEqual(calls, ["EUR", "CZK"]);
  await assert.rejects(get("GBP"), /Unsupported/);
});

test("retail rates match region, product, redundancy, units and currency and are cached", async () => {
  let calls = 0;
  const get = createStoragePricing({ GALLERY_STORAGE_REGION: "westeurope" }, async (url: URL, options: RequestInit) => {
    calls++;
    assert.equal(url.origin, "https://prices.azure.com");
    assert.match(url.searchParams.get("$filter")!, /armRegionName eq 'westeurope'/);
    assert.ok(options.signal);
    return Response.json({ Items: [
      ...items,
      { ...items[0], productName: "Blob Storage", retailPrice: 100 },
      { ...items[0], skuName: "Hot GRS", retailPrice: 100 },
      { ...items[0], currencyCode: "EUR", retailPrice: 100 },
      { ...items[0], unitOfMeasure: "10K", retailPrice: 100 },
      { ...items[0], armRegionName: "eastus", retailPrice: 100 },
      { ...items[0], effectiveStartDate: "2999-01-01T00:00:00Z", retailPrice: 100 },
    ], NextPageLink: null });
  });
  const [first, second] = await Promise.all([get(), get()]);
  assert.equal(first.source, "live");
  assert.deepEqual(first.blobTiers, pricing.blobTiers);
  assert.equal(first.tablePerGiBMonth, 0.045);
  assert.equal(first.warning, undefined);
  assert.equal(first, second);
  assert.equal(await get(), first);
  assert.equal(calls, 1);
});

test("missing region, network failures and incomplete rates visibly use the captured estimate", async () => {
  const missing = await createStoragePricing({}, () => assert.fail("no region must not query an invented one"))();
  assert.equal(missing.source, "estimate");
  assert.match(missing.warning, /region is not configured/);
  for (const currency of ["EUR", "CZK"]) {
    const saved = await createStoragePricing({})(currency);
    assert.equal(saved.currency, currency);
    assert.equal(saved.blobTiers[0].perGiBMonth, currency === "EUR" ? 0.0179 : 0.4362);
    assert.equal(saved.tablePerGiBMonth, currency === "EUR" ? 0.041 : 1.0014);
  }
  for (const fetcher of [
    async () => { throw new Error("Offline"); },
    async () => new Response("", { status: 503 }),
    async () => Response.json({ Items: [] }),
    async () => Response.json({ Items: items.slice(0, 3) }),
    async () => Response.json({ Items: [...items, items[0]] }),
    async () => Response.json({ Items: items, NextPageLink: "https://prices.azure.com/next" }),
    async () => Response.json({ Items: items.map((item) => ({ ...item, retailPrice: -1 })) }),
  ]) {
    const result = await createStoragePricing({ GALLERY_STORAGE_REGION: "westeurope" }, fetcher)();
    assert.equal(result.source, "estimate");
    assert.equal(result.region, "westeurope", "a reference rate must never be labelled as the actual region");
    assert.equal(result.checkedAt, "2026-12-28T00:00:00.000Z");
    assert.deepEqual(result.blobTiers, pricing.blobTiers);
    assert.match(result.warning, /saved West Europe price estimate/);
  }
});

test("the storage route includes prices only after authorization and a complete measurement", async () => {
  const { createGalleryApi } = require("../api/gallery.js");
  let priceReads = 0;
  const storagePricing = async (currency: string) => { priceReads++; return { ...pricing, currency }; };
  const identity = { subject: "user_admin", emails: ["admin@example.com"] };
  const album = { partitionKey: "gallery", rowKey: "a!one", kind: "album", id: "one", title: "Album" };
  const table = {
    async getEntity() { return album; },
    async *listEntities(options?: unknown) {
      if (options) yield { subject: identity.subject, albumId: "one" };
      else yield album;
    },
  };
  const media = { async *files() { yield { name: "one/photo/batch/original", size: GiB }; } };
  const request = { method: "GET", params: { resource: "storage" }, url: "http://localhost/api/storage?currency=USD" };
  const call = (globalAdminEmail: string) => createGalleryApi({
    table, media, globalAdminEmail, storagePricing, authenticate: async () => identity,
  })(request, { error() {} });
  const denied = await call("other@example.com");
  assert.equal(denied.status, 403);
  assert.equal(priceReads, 0);
  const result = await call("admin@example.com");
  assert.equal(result.status, 200);
  assert.deepEqual(result.jsonBody.pricing, pricing);
  assert.equal(result.jsonBody.blobs.total, GiB);
  assert.equal(result.jsonBody.albums[0].total, GiB);
  assert.equal(priceReads, 1);
  request.url = "http://localhost/api/storage";
  assert.equal((await call("admin@example.com")).jsonBody.pricing, undefined);
  request.url = "http://localhost/api/storage?currency=none";
  assert.equal((await call("admin@example.com")).jsonBody.pricing, undefined);
  assert.equal(priceReads, 1, "default and None do not request prices");
  request.url = "http://localhost/api/storage?currency=GBP";
  assert.equal((await call("admin@example.com")).status, 400);
  assert.equal(priceReads, 1);
  request.url = "http://localhost/api/storage?currency=CZK";
  assert.equal((await call("admin@example.com")).jsonBody.pricing.currency, "CZK");
  assert.equal(priceReads, 2);
  media.files = async function* () { throw new Error("Offline"); };
  assert.equal((await call("admin@example.com")).status, 503);
  assert.equal(priceReads, 2, "an incomplete measurement does not fetch or return prices");
});
