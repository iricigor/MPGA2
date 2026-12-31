import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { TestContext } from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { createGalleryApi, partitionKey, albumKey, batchKey, memberKey, photoKey } = require("./gallery");
const { TableClient } = require("@azure/data-tables");

export type Identity = { subject: string; name: string; emails: string[] };
export type Entry = { id: string; [field: string]: unknown };
export const person = (name: string): Identity => ({ subject: `user_${name}`, name, emails: [`${name.toLowerCase()}@example.com`] });
/** Ada is the admin of album "a", Bob a contributor and Carol a reader. Eve only has album "b". */
export const [ada, bob, carol, eve] = ["Ada", "Bob", "Carol", "Eve"].map(person);

export const batch = (upload: number) => `00000000-0000-4000-8000-${String(upload).padStart(12, "0")}`;
/** The ID of a photo: Ada's photos are from the first upload, Bob's from the second. */
export const id = (index: number, upload = 1) => `${String(upload).padStart(12, "0")}${String(index).padStart(9, "0")}-${batch(upload)}`;
export const uploadedAt = "2026-05-01T12:00:00Z";

export const linkTo = (prefix: string, variant: string) =>
  ({ url: `https://photos.blob.core.windows.net/${prefix}/${variant}`, expiresOn: "2126-05-01T12:05:00.000Z" });

/** A gallery with two albums, behind the real code of the service. */
export async function gallery(t: TestContext) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "PhotoList", { allowInsecureConnection: true });
  await table.createTable();
  const filters: string[] = [];
  const listEntities = table.listEntities.bind(table);
  table.listEntities = (options: { queryOptions: { filter: string } }) => {
    filters.push(options.queryOptions.filter);
    return listEntities(options);
  };
  const media = {
    remove: async () => {},
    link: async (prefix: string, variant: string) => {
      if (prefix === "broken") throw new Error("no address");
      return linkTo(prefix, variant);
    },
  };
  for (const albumId of ["a", "b"]) {
    await table.createEntity({
      partitionKey, rowKey: albumKey(albumId), kind: "album", id: albumId, title: albumId, description: "", location: "", date: "2020-01-01",
      photoCount: 9, coverPhotoId: "", revision: 0, createdAt: "2020-02-02T12:00:00Z",
    });
  }
  for (const [albumId, { subject, name, emails: [email] }, role] of
    [["a", ada, "Admin"], ["a", bob, "Contributor"], ["a", carol, "Reader"], ["b", eve, "Admin"]] as const) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, email), kind: "membership", id: name, albumId, email, name, role, subject });
  }
  for (const [upload, { subject }] of [[1, ada], [2, bob]] as const) {
    await table.createEntity({ partitionKey, rowKey: batchKey("a", batch(upload)), kind: "batch", albumId: "a", subject });
  }
  const row = (photoId: string, { properties = [], albumId = "a", ...fields }: { properties?: string[][]; albumId?: string; [field: string]: unknown } = {}) => ({
    partitionKey, rowKey: photoKey(albumId, photoId), kind: "photo", state: "ready", albumId, id: photoId, name: "Private name.jpg",
    contentType: "image/jpeg", size: 7, width: 40, height: 30, uploadedAt, blobPrefix: `files-of-${photoId}`, digest: "private-digest",
    properties: JSON.stringify(properties), ...fields,
  });
  const addPhoto = (photoId: string, fields = {}) => table.createEntity(row(photoId, fields));
  type Options = { resource?: string; recordId?: string; variant?: string; albumId?: string; query?: string; body?: unknown };
  const send = async (identity: Identity, method: string,
    { resource = "photo-list", recordId, variant, albumId = "a", query = "", body }: Options = {}) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(),
      url: `http://localhost/api/albums/${albumId}/${resource}${query}`, text: async () => JSON.stringify(body),
    });
  /** Answers the requests that the website sends for the given person. */
  const answer = (identity: Identity): typeof fetch => async (address, options) => {
    const url = new URL(String(address), "http://localhost");
    const [albumId, resource, recordId, variant] = url.pathname.split("/").slice(3).map(decodeURIComponent);
    const { status, jsonBody, headers } = await createGalleryApi({ table, media, authenticate: async () => identity })({
      method: options?.method ?? "GET", params: { albumId, resource, recordId, variant }, headers: new Headers(options?.headers),
      url: url.href, text: async () => String(options?.body ?? ""),
    });
    return new Response(jsonBody === undefined ? null : JSON.stringify(jsonBody), { status, headers });
  };
  const list = async (identity = ada, query = ""): Promise<{ items: Entry[]; cursor: string | null }> => {
    const { status, jsonBody } = await send(identity, "GET", { query });
    assert.equal(status, 200, JSON.stringify(jsonBody));
    return jsonBody;
  };
  const details = async (identity: Identity, ...photoIds: string[]): Promise<Entry[]> => {
    const { status, jsonBody } = await send(identity, "POST", { body: { photoIds } });
    assert.equal(status, 201, JSON.stringify(jsonBody));
    return jsonBody.items;
  };
  /** The filters of the queries that the given action needs. */
  const queries = async (action: () => Promise<unknown>) => {
    filters.length = 0;
    await action();
    return [...filters];
  };
  const photoQueries = async (action: () => Promise<unknown>) =>
    (await queries(action)).filter((filter) => /'p!|kind eq 'photo'/.test(filter));
  return { table, row, addPhoto, send, answer, list, details, queries, photoQueries };
}
