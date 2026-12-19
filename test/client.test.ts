import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	type SearchParams,
	type ZoteroConfig,
	ZoteroError,
	resetZoteroLocalState,
	addItemsToCollection,
	listGroups,
	createCollections,
	createItems,
	deleteCollection,
	deleteItem,
	downloadAttachmentFile,
	exportItems,
	getChildren,
	getCollection,
	getItem,
	itemTemplate,
	listCollectionItems,
	listCollections,
	listCreatorFields,
	listCreatorTypes,
	listItemFields,
	listItemTypeFields,
	listItemTypes,
	listTags,
	removeItemsFromCollection,
	searchItems,
	searchItemsWithVersion,
	getFullTextIndexMap,
	setFullText,
	setItemTags,
	updateCollection,
	updateItem,
	uploadAttachmentFile,
	resolveUploadFilename,
	getFullText,
} from "../client.ts";
import { assertHeader, mockFetch, type FetchCall } from "./_mock.ts";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const CFG = { apiKey: "KEY123", userId: "42" };
const GROUP_CFG = { apiKey: "KEY123", userId: "42", groupId: "7" };

function json(status: number, body: object): { status: number; body: object } {
	return { status, body };
}

afterEach(() => {
	// mockFetch.restore() is called inside each test via the returned handle.
});

describe("client.searchItems", () => {
	it("builds the correct URL, query, and headers for a personal library", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/items/top?") ? json(200, [{ key: "AAAA", version: 1, data: {} }]) : undefined,
		);
		const params: SearchParams = { q: "diffusion", qmode: "everything", limit: 10, top: true };
		const items = await searchItems(CFG, params);
		const call = handle.calls[0];
		assert.equal(items.length, 1);
		assert.match(call!.url, /\/users\/42\/items\/top\?/);
		assert.match(call!.url, /q=diffusion/);
		assert.match(call!.url, /qmode=everything/);
		assert.match(call!.url, /limit=10/);
		assert.match(call!.url, /format=json/);
		assertHeader(call, "Zotero-API-Key", "KEY123");
		assertHeader(call, "Zotero-API-Version", "3");
		handle.restore();
	});

	it("uses the collections path when collectionKey is set", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/collections/COL1/items?") ? json(200, []) : undefined,
		);
		await searchItems(CFG, { q: "x", collectionKey: "COL1" });
		assert.match(handle.calls[0]!.url, /\/collections\/COL1\/items\?/);
		handle.restore();
	});

	it("passes sort, direction, start, and since as query params", async () => {
		const handle = mockFetch((c) => {
			assert.match(c.url, /sort=title/);
			assert.match(c.url, /direction=asc/);
			assert.match(c.url, /start=100/);
			assert.match(c.url, /since=17/);
			assert.match(c.url, /format=json/);
			return json(200, []);
		});
		await searchItems(CFG, { q: "x", sort: "title", direction: "asc", start: 100, since: 17 });
		handle.restore();
	});

	it("start=0 must still be sent (0 is a valid pagination index)", async () => {
		const handle = mockFetch((c) => {
			assert.match(c.url, /start=0/);
			return json(200, []);
		});
		await searchItems(CFG, { q: "x", start: 0 });
		handle.restore();
	});

	it("itemKey hits the plain items path and sets the itemKey query param", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/items?") ? json(200, [{ key: "K1", version: 1, data: {} }]) : undefined,
		);
		const items = await searchItems(CFG, { itemKey: "K1,K2" });
		assert.equal(items.length, 1);
		assert.match(handle.calls[0]!.url, /itemKey=K1%2CK2/);
		assert.doesNotMatch(handle.calls[0]!.url, /\/top\?/);
		handle.restore();
	});

	it("searchItemsWithVersion returns the Last-Modified-Version header as libraryVersion", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/items?")
				? { status: 200, body: [{ key: "K1", version: 1, data: {} }], headers: { "Last-Modified-Version": "42" } }
				: undefined,
		);
		const { items, libraryVersion } = await searchItemsWithVersion(CFG, { q: "x" });
		assert.equal(items.length, 1);
		assert.equal(libraryVersion, 42);
		handle.restore();
	});

	it("searchItemsWithVersion tolerates a missing Last-Modified-Version header", async () => {
		const handle = mockFetch((c) => (c.url.includes("/users/42/items?") ? json(200, []) : undefined));
		const { items, libraryVersion } = await searchItemsWithVersion(CFG, { q: "x" });
		assert.equal(items.length, 0);
		assert.equal(libraryVersion, undefined);
		handle.restore();
	});

	it("uses the group prefix for a group library", async () => {
		const handle = mockFetch((c) => (c.url.includes("/groups/7/items?") ? json(200, []) : undefined));
		await searchItems(GROUP_CFG, { q: "x" });
		assert.match(handle.calls[0]!.url, /\/groups\/7\/items\?/);
		handle.restore();
	});

	it("throws ZoteroError on non-ok", async () => {
		const handle = mockFetch(() => ({ status: 403, body: "Forbidden" }));
		await assert.rejects(() => searchItems(CFG, { q: "x" }), (err: unknown) => {
			assert(err instanceof ZoteroError);
			assert.equal((err as ZoteroError).status, 403);
			return true;
		});
		handle.restore();
	});
});

describe("client.getItem / getChildren / itemTemplate", () => {
	it("getItem fetches a single item by key", async () => {
		const handle = mockFetch((c) =>
			c.url === "https://api.zotero.org/users/42/items/ABCD?format=json" ? json(200, { key: "ABCD", version: 5, data: {} }) : undefined,
		);
		const item = await getItem(CFG, "ABCD");
		assert.equal(item.key, "ABCD");
		handle.restore();
	});

	it("getChildren fetches children", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/items/PARENT/children?format=json") ? json(200, [{ key: "C1", data: { itemType: "note" } }]) : undefined,
		);
		const kids = await getChildren(CFG, "PARENT");
		assert.equal(kids.length, 1);
		handle.restore();
	});

	it("itemTemplate builds the itemType query and linkMode", async () => {
		const handle = mockFetch((c) =>
			c.url.startsWith("https://api.zotero.org/items/new?") && c.url.includes("itemType=attachment") && c.url.includes("linkMode=imported_file")
				? json(200, { itemType: "attachment" })
				: undefined,
		);
		const t = await itemTemplate("attachment", "imported_file");
		assert.equal((t as { itemType: string }).itemType, "attachment");
		handle.restore();
	});
});

describe("client write operations", () => {
	it("createItems POSTs JSON with a Zotero-Write-Token", async () => {
		const handle = mockFetch((c) =>
			c.method === "POST" && c.url.endsWith("/users/42/items")
				? json(200, { successful: { "0": { key: "NEW1", version: 1, data: {} } }, success: { "0": "NEW1" }, unchanged: {}, failed: {} })
				: undefined,
		);
		const created = await createItems(CFG, [{ itemType: "journalArticle", title: "T" }]);
		const call = handle.calls[0];
		assert.equal(created.length, 1);
		assert.equal(call!.headers["content-type"], "application/json");
		assert.ok(call!.headers["zotero-write-token"], "missing Zotero-Write-Token");
		assert.match(call!.body as string, /journalArticle/);
		handle.restore();
	});

	it("updateItem PATCHes with If-Unmodified-Since-Version", async () => {
		const handle = mockFetch((c) =>
			c.method === "PATCH" && c.url.endsWith("/users/42/items/K1") ? { status: 200, body: "" } : undefined,
		);
		await updateItem(CFG, "K1", 9, { title: "new" });
		const call = handle.calls[0];
		assert.equal(call!.headers["if-unmodified-since-version"], "9");
		assert.match(call!.body as string, /new/);
		handle.restore();
	});

	it("deleteItem DELETEs with If-Unmodified-Since-Version", async () => {
		const handle = mockFetch((c) =>
			c.method === "DELETE" && c.url.endsWith("/users/42/items/K2") ? { status: 200, body: "" } : undefined,
		);
		await deleteItem(CFG, "K2", 3);
		const call = handle.calls[0];
		assert.equal(call!.method, "DELETE");
		assert.equal(call!.headers["if-unmodified-since-version"], "3");
		handle.restore();
	});
});

describe("client file upload", () => {
	it("runs the full 4-step upload flow", async () => {
		const dir = await mkdtemp(join(tmpdir(), "zotero-"));
		const filePath = join(dir, "paper.pdf");
		const content = Buffer.from("%PDF-1.4 fake pdf bytes");
		await writeFile(filePath, content);

		const calls: FetchCall[] = [];
		const handle = mockFetch((c) => {
			calls.push(c);
			// 1. create attachment item
			if (c.method === "POST" && c.url.endsWith("/users/42/items")) {
				return json(200, { successful: { "0": { key: "ATT1", version: 1, data: { itemType: "attachment" } } }, success: { "0": "ATT1" }, unchanged: {}, failed: {} });
			}
			// 2. upload authorization
			if (c.method === "POST" && c.url.endsWith("/users/42/items/ATT1/file") && (c.body as string).startsWith("md5=") && !(c.body as string).startsWith("upload=")) {
				return json(200, {
					url: "https://s3.example.com/upload",
					contentType: "multipart/form-data; boundary=xyz",
					prefix: "--xyz\r\nContent-Disposition: form-data; name=\"key\"\r\n\r\nVALUE\r\n--xyz\r\nContent-Disposition: form-data; name=\"file\"\r\n\r\n",
					suffix: "\r\n--xyz--\r\n",
					uploadKey: "UPLOADKEY",
				});
			}
			// 3. S3 upload
			if (c.method === "POST" && c.url === "https://s3.example.com/upload") {
				return { status: 201, body: "" };
			}
			// 4. register upload
			if (c.method === "POST" && c.url.endsWith("/users/42/items/ATT1/file") && (c.body as string) === "upload=UPLOADKEY") {
				return { status: 200, body: "" };
			}
			return undefined;
		});

		const created = await uploadAttachmentFile(CFG, { parentKey: "PARENT", filePath, title: "paper.pdf" });

		assert.equal(created.key, "ATT1");
		// 1 zotero create + 2 zotero file POSTs + 1 S3 POST = 4 calls
		assert.equal(calls.length, 4, `expected 4 calls, got ${calls.length}`);
		// upload-auth and register must both carry If-None-Match: *
		const authCall = calls[1];
		const registerCall = calls[3];
		assert.equal(authCall.headers["if-none-match"], "*");
		assert.equal(authCall.headers["content-type"], "application/x-www-form-urlencoded");
		assert.equal(registerCall.headers["if-none-match"], "*");
		assert.equal(registerCall.body, "upload=UPLOADKEY");
		// S3 body = prefix + file + suffix concatenated
		const s3Call = calls[2];
		const s3Buf = s3Call.body as Buffer;
		const prefix = "--xyz\r\nContent-Disposition: form-data; name=\"key\"\r\n\r\nVALUE\r\n--xyz\r\nContent-Disposition: form-data; name=\"file\"\r\n\r\n";
		const suffix = "\r\n--xyz--\r\n";
		assert.equal(s3Buf.toString("latin1"), prefix + content.toString("latin1") + suffix);

		handle.restore();
		await rm(dir, { recursive: true, force: true });
	});

	it("derives the stored filename from the title and %20-encodes spaces", async () => {
		assert.equal(resolveUploadFilename("/tmp/KEY12345.pdf", {}), "KEY12345.pdf");
		assert.equal(
			resolveUploadFilename("/tmp/KEY12345.pdf", { title: "Flatt et al. 2023 - Rhombus" }),
			"Flatt et al. 2023 - Rhombus.pdf",
		);
		assert.equal(
			resolveUploadFilename("/tmp/x.pdf", { title: "A/B: C?", filename: "custom name.pdf" }),
			"custom name.pdf",
		);
		assert.equal(resolveUploadFilename("/tmp/x.pdf", { title: "A/B: C?" }), "A-B- C-.pdf");

		const dir = await mkdtemp(join(tmpdir(), "zotero-"));
		const filePath = join(dir, "KEY12345.pdf");
		await writeFile(filePath, Buffer.from("%PDF-1.4 fake pdf bytes"));
		const calls: FetchCall[] = [];
		const handle = mockFetch((c) => {
			calls.push(c);
			if (c.method === "POST" && c.url.endsWith("/users/42/items")) {
				return json(200, { successful: { "0": { key: "ATT1", version: 1, data: { itemType: "attachment" } } }, success: { "0": "ATT1" }, unchanged: {}, failed: {} });
			}
			if (c.method === "POST" && c.url.endsWith("/users/42/items/ATT1/file") && (c.body as string).startsWith("md5=")) {
				return json(200, { url: "https://s3.example.com/upload", contentType: "application/pdf", prefix: "", suffix: "", uploadKey: "UPLOADKEY" });
			}
			if (c.method === "POST" && c.url === "https://s3.example.com/upload") return { status: 201, body: "" };
			if (c.method === "POST" && c.url.endsWith("/users/42/items/ATT1/file")) return { status: 200, body: "" };
			return undefined;
		});
		await uploadAttachmentFile(CFG, { parentKey: "PARENT", filePath, title: "Flatt et al. 2023 - Rhombus" });
		const createBody = JSON.parse(calls[0].body as string) as Array<Record<string, unknown>>;
		assert.equal(createBody[0].filename, "Flatt et al. 2023 - Rhombus.pdf");
		assert.match(calls[1].body as string, /filename=Flatt%20et%20al\.%202023%20-%20Rhombus\.pdf/);
		assert.doesNotMatch(calls[1].body as string, /filename=[^&]*\+/);
		handle.restore();
		await rm(dir, { recursive: true, force: true });
	});

	it("short-circuits when the server reports the file already exists", async () => {
		const dir = await mkdtemp(join(tmpdir(), "zotero-"));
		const filePath = join(dir, "paper.pdf");
		await writeFile(filePath, Buffer.from("bytes"));

		const calls: FetchCall[] = [];
		const handle = mockFetch((c) => {
			calls.push(c);
			if (c.method === "POST" && c.url.endsWith("/users/42/items")) {
				return json(200, { successful: { "0": { key: "ATT1", version: 1, data: {} } }, success: { "0": "ATT1" }, unchanged: {}, failed: {} });
			}
			if (c.method === "POST" && c.url.endsWith("/users/42/items/ATT1/file")) {
				return json(200, { exists: 1 });
			}
			return undefined;
		});

		await uploadAttachmentFile(CFG, { parentKey: "PARENT", filePath });
		// Only create + auth calls; no S3 POST, no register.
		assert.equal(calls.length, 2);
		handle.restore();
		await rm(dir, { recursive: true, force: true });
	});
});

describe("client file download", () => {
	it("writes the file to disk and returns the ETag", async () => {
		const dir = await mkdtemp(join(tmpdir(), "zotero-"));
		const outPath = join(dir, "out.pdf");
		const handle = mockFetch((c) =>
			c.url.endsWith("/users/42/items/ATT2/file")
				? { status: 200, body: Buffer.from("PDFBYTES"), headers: { ETag: '"abc123"' } }
				: undefined,
		);
		const result = await downloadAttachmentFile(CFG, { itemKey: "ATT2", outputPath: outPath });
		assert.equal(result.bytes, 8);
		assert.equal(result.md5, '"abc123"');
		assert.equal(await readFile(outPath, "utf8"), "PDFBYTES");
		handle.restore();
		await rm(dir, { recursive: true, force: true });
	});
});

describe("client tags", () => {
	it("listTags lists library tags by default", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/tags?") ? { status: 200, body: [{ tag: "to-read", type: 0, items: 3 }] } : undefined,
		);
		const tags = await listTags(CFG, { limit: 50 });
		assert.equal(tags.length, 1);
		assert.equal(tags[0].tag, "to-read");
		handle.restore();
	});

	it("listTags targets an item's tags when itemKey is given", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/items/K1/tags?") ? { status: 200, body: [{ tag: "ML", type: 1 }] } : undefined,
		);
		const tags = await listTags(CFG, { itemKey: "K1" });
		assert.equal(tags[0].tag, "ML");
		handle.restore();
	});

	it("setItemTags PATCHes the item with the normalized tags array", async () => {
		const handle = mockFetch((c) =>
			c.method === "PATCH" && c.url.endsWith("/users/42/items/K1") ? { status: 200, body: "" } : undefined,
		);
		await setItemTags(
			CFG,
			"K1",
			9,
			[{ tag: "a", type: 0 }, { tag: "b" }],
		);
		const call = handle.calls[0];
		assert.equal(call!.headers["if-unmodified-since-version"], "9");
		const body = JSON.parse(call!.body as string);
		assert.deepEqual(body.tags, [{ tag: "a", type: 0 }, { tag: "b", type: 0 }]);
		handle.restore();
	});
});

describe("client collections", () => {
	it("listCollections lists top-level by default", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/collections?") && !c.url.includes("/collections/")
				? { status: 200, body: [{ key: "C1", version: 1, data: { name: "Read", parentCollection: false } }] }
				: undefined,
		);
		const cols = await listCollections(CFG, { limit: 50 });
		assert.equal(cols.length, 1);
		assert.equal(cols[0].data.name, "Read");
		handle.restore();
	});

	it("listCollections targets subcollections when parentKey is given", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/collections/PARENT/collections?") ? { status: 200, body: [] } : undefined,
		);
		await listCollections(CFG, { parentKey: "PARENT" });
		assert.match(handle.calls[0]!.url, /\/collections\/PARENT\/collections\?/);
		handle.restore();
	});

	it("getCollection fetches one collection", async () => {
		const handle = mockFetch((c) =>
			c.url.endsWith("/users/42/collections/CK?format=json") ? { status: 200, body: { key: "CK", version: 3, data: { name: "X" } } } : undefined,
		);
		const col = await getCollection(CFG, "CK");
		assert.equal(col.key, "CK");
		handle.restore();
	});

	it("listCollectionItems uses /items/top when top=true", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/collections/CK/items/top?") ? { status: 200, body: [{ key: "I1", version: 1, data: {} }] } : undefined,
		);
		const items = await listCollectionItems(CFG, "CK", { top: true });
		assert.equal(items.length, 1);
		handle.restore();
	});

	it("createCollections POSTs with a write token and parses the multi-object write response", async () => {
		const handle = mockFetch((c) =>
			c.method === "POST" && c.url.endsWith("/users/42/collections")
				? json(200, {
						successful: { "0": { key: "NC", version: 1, data: { name: "New" } } },
						unchanged: {},
						failed: {},
					})
				: undefined,
		);
		const created = await createCollections(CFG, [{ name: "New" }]);
		const call = handle.calls[0];
		assert.equal(created.length, 1);
		assert.equal(created[0]!.key, "NC");
		assert.equal(created[0]!.data.name, "New");
		assert.ok(call!.headers["zotero-write-token"]);
		assert.match(call!.body as string, /New/);
		handle.restore();
	});

	it("createCollections throws on a failed write entry", async () => {
		const handle = mockFetch((c) =>
			c.method === "POST" && c.url.endsWith("/users/42/collections")
				? json(200, {
						successful: { "0": { key: "OK1", version: 1, data: { name: "A" } } },
						unchanged: {},
						failed: { "1": { code: 400, message: "invalid parentCollection" } },
					})
				: undefined,
		);
		await assert.rejects(() => createCollections(CFG, [{ name: "A" }, { name: "B" }]), /invalid parentCollection/);
		handle.restore();
	});

	it("updateCollection PATCHes with If-Unmodified-Since-Version", async () => {
		const handle = mockFetch((c) =>
			c.method === "PATCH" && c.url.endsWith("/users/42/collections/CK") ? { status: 200, body: "" } : undefined,
		);
		await updateCollection(CFG, "CK", 7, { name: "Renamed" });
		const call = handle.calls[0];
		assert.equal(call!.headers["if-unmodified-since-version"], "7");
		assert.match(call!.body as string, /Renamed/);
		handle.restore();
	});

	it("deleteCollection DELETEs with version", async () => {
		const handle = mockFetch((c) =>
			c.method === "DELETE" && c.url.endsWith("/users/42/collections/CK") ? { status: 200, body: "" } : undefined,
		);
		await deleteCollection(CFG, "CK", 4);
		const call = handle.calls[0];
		assert.equal(call!.method, "DELETE");
		assert.equal(call!.headers["if-unmodified-since-version"], "4");
		handle.restore();
	});

	it("addItemsToCollection merges collection keys without duplicates", async () => {
		const handle = mockFetch((c) =>
			c.method === "PATCH" && c.url.endsWith("/users/42/items/I1") ? { status: 200, body: "" } : undefined,
		);
		await addItemsToCollection(CFG, "COL", [{ key: "I1", version: 2, collections: ["COL", "OTHER"] }]);
		const body = JSON.parse(handle.calls[0]!.body as string);
		assert.deepEqual(body.collections, ["COL", "OTHER"]);
		handle.restore();
	});

	it("removeItemsFromCollection drops the collection key", async () => {
		const handle = mockFetch((c) =>
			c.method === "PATCH" && c.url.endsWith("/users/42/items/I1") ? { status: 200, body: "" } : undefined,
		);
		await removeItemsFromCollection(CFG, "COL", [{ key: "I1", version: 2, collections: ["COL", "OTHER"] }]);
		const body = JSON.parse(handle.calls[0]!.body as string);
		assert.deepEqual(body.collections, ["OTHER"]);
		handle.restore();
	});
});

describe("client export", () => {
	it("exportItems requests the given format for selected itemKeys", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/items?") && c.url.includes("format=bibtex") && /itemKey=A(?:%2C|,)B/.test(c.url)
				? { status: 200, body: "@misc{A,}\n" }
				: undefined,
		);
		const out = await exportItems(CFG, { format: "bibtex", itemKeys: ["A", "B"] });
		assert.equal(out, "@misc{A,}\n");
		handle.restore();
	});

	it("exportItems targets a collection path when collectionKey is given", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/collections/CK/items?") && c.url.includes("format=csljson")
				? { status: 200, body: "[]" }
				: undefined,
		);
		const out = await exportItems(CFG, { format: "csljson", collectionKey: "CK" });
		assert.equal(out, "[]");
		handle.restore();
	});

	it("exportItems uses format=bib for the bibliography format", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("format=bib") ? { status: 200, body: "<div>ref</div>" } : undefined,
		);
		const out = await exportItems(CFG, { format: "bib", itemKeys: ["A"] });
		assert.equal(out, "<div>ref</div>");
		handle.restore();
	});
});

describe("client schema", () => {
	it("listItemTypes hits /itemTypes", async () => {
		const handle = mockFetch((c) =>
			c.url === "https://api.zotero.org/itemTypes" ? { status: 200, body: [{ itemType: "book", localized: "Book" }] } : undefined,
		);
		const types = await listItemTypes();
		assert.equal(types[0].itemType, "book");
		handle.restore();
	});

	it("listItemFields hits /itemFields", async () => {
		const handle = mockFetch((c) =>
			c.url === "https://api.zotero.org/itemFields" ? { status: 200, body: [{ field: "title", localized: "Title" }] } : undefined,
		);
		const fields = await listItemFields();
		assert.equal(fields[0].field, "title");
		handle.restore();
	});

	it("listItemTypeFields passes itemType in the query", async () => {
		const handle = mockFetch((c) =>
			c.url.startsWith("https://api.zotero.org/itemTypeFields?") && c.url.includes("itemType=book")
				? { status: 200, body: [{ field: "title", localized: "Title" }] }
				: undefined,
		);
		const fields = await listItemTypeFields("book");
		assert.equal(fields[0].field, "title");
		handle.restore();
	});

	it("listCreatorTypes passes itemType in the query", async () => {
		const handle = mockFetch((c) =>
			c.url.startsWith("https://api.zotero.org/itemTypeCreatorTypes?") && c.url.includes("itemType=book")
				? { status: 200, body: [{ creatorType: "author", localized: "Author" }] }
				: undefined,
		);
		const types = await listCreatorTypes("book");
		assert.equal(types[0].creatorType, "author");
		handle.restore();
	});

	it("listCreatorFields hits /creatorFields", async () => {
		const handle = mockFetch((c) =>
			c.url === "https://api.zotero.org/creatorFields" ? { status: 200, body: [{ field: "firstName", localized: "First" }] } : undefined,
		);
		const fields = await listCreatorFields();
		assert.equal(fields[0].field, "firstName");
		handle.restore();
	});
});

describe("client full-text index map", () => {
	it("getFullTextIndexMap GETs /fulltext?since=0 and returns the key map", async () => {
		const handle = mockFetch((c) =>
			c.url.endsWith("/users/42/fulltext?since=0") ? json(200, { ATT1: 9, ATT2: 3 }) : undefined,
		);
		const map = await getFullTextIndexMap(CFG);
		assert.deepEqual(map, { ATT1: 9, ATT2: 3 });
		handle.restore();
	});
});

describe("client search totalResults", () => {
	it("searchItemsWithVersion returns the Total-Results header as totalResults", async () => {
		const handle = mockFetch((c) =>
			c.url.includes("/users/42/items?")
				? { status: 200, body: [{ key: "K1", version: 1, data: {} }], headers: { "Total-Results": "30" } }
				: undefined,
		);
		const { items, totalResults } = await searchItemsWithVersion(CFG, { q: "x", limit: 25 });
		assert.equal(items.length, 1);
		assert.equal(totalResults, 30);
		handle.restore();
	});

	it("searchItemsWithVersion tolerates a missing Total-Results header", async () => {
		const handle = mockFetch((c) => (c.url.includes("/users/42/items?") ? json(200, []) : undefined));
		const { totalResults } = await searchItemsWithVersion(CFG, { q: "x" });
		assert.equal(totalResults, undefined);
		handle.restore();
	});
});

describe("client full text", () => {
	it("getFullText GETs /items/<key>/fulltext", async () => {
		const handle = mockFetch((c) =>
			c.url.endsWith("/users/42/items/ATT/fulltext") ? { status: 200, body: { content: "hello", indexedPages: 1, totalPages: 1 } } : undefined,
		);
		const ft = await getFullText(CFG, "ATT");
		assert.equal(ft.content, "hello");
		assert.equal(ft.indexedPages, 1);
		handle.restore();
	});

	it("setFullText PUTs the payload as JSON", async () => {
		const handle = mockFetch((c) =>
			c.method === "PUT" && c.url.endsWith("/users/42/items/ATT/fulltext") ? { status: 200, body: "" } : undefined,
		);
		await setFullText(CFG, "ATT", { content: "txt", indexedChars: 3, totalChars: 3 });
		const call = handle.calls[0];
		assert.equal(call!.method, "PUT");
		assert.equal(call!.headers["content-type"], "application/json");
		const body = JSON.parse(call!.body as string);
		assert.equal(body.content, "txt");
		assert.equal(body.indexedChars, 3);
		handle.restore();
	});
});
describe("client local mode", () => {
	const LOCAL_CFG: ZoteroConfig = { mode: "local", apiKey: "STORED", userId: "0" };

	beforeEach(() => {
		resetZoteroLocalState();
	});

	it("reads go to 127.0.0.1:23119/api/users/0 without a Server-ID", async () => {
		const handle = mockFetch((c) =>
			c.url === "http://127.0.0.1:23119/api/users/0/items?format=json" ? { status: 200, body: [] } : undefined,
		);
		const items = await searchItems(LOCAL_CFG, {});
		assert.equal(items.length, 0);
		const call = handle.calls[0]!;
		assert.match(call.url, /127\.0\.0\.1:23119\/api\/users\/0\/items/);
		assert.equal(call.headers["zotero-server-id"], undefined);
		handle.restore();
	});

	it("writes discover the Zotero-Server-ID first and echo it", async () => {
		const handle = mockFetch((c) => {
			if (c.method === "GET" && c.url === "http://127.0.0.1:23119/api/") {
				return { status: 200, body: "Nothing to see here.", headers: { "Zotero-Server-ID": "SID123" } };
			}
			if (c.method === "PATCH" && c.url === "http://127.0.0.1:23119/api/users/0/items/K") return { status: 204, body: "" };
			return undefined;
		});
		await updateItem(LOCAL_CFG, "K", 7, { title: "n" });
		const [root, patch] = handle.calls;
		assert.equal(root!.headers["zotero-server-id"], undefined); // discovery itself sends none
		assert.equal(patch!.headers["zotero-server-id"], "SID123");
		assert.equal(patch!.headers["if-unmodified-since-version"], "7");
		handle.restore();
	});

	it("retries a 401 write via /api/local/authorize and uses the fresh key", async () => {
		const handle = mockFetch((c) => {
			if (c.method === "GET" && c.url === "http://127.0.0.1:23119/api/") {
				return { status: 200, body: "x", headers: { "Zotero-Server-ID": "SID1" } };
			}
			if (c.method === "PATCH" && c.url.endsWith("/users/0/items/K")) {
				// note: _mock pushes the current call *before* the matcher runs, so the
				// first PATCH already counts itself: 1 = first (401), 2 = retry (204)
				const attempted = handle.calls.filter((x) => x.method === "PATCH").length;
				return attempted === 1
					? { status: 401, body: "API key required -- POST /api/local/authorize to obtain one", headers: { "WWW-Authenticate": 'Zotero-API-Key realm="Zotero Local API"' } }
					: { status: 204, body: "" };
			}
			if (c.method === "POST" && c.url === "http://127.0.0.1:23119/api/local/authorize") {
				return { status: 200, body: { key: "FRESHKEY", remember: true } };
			}
			return undefined;
		});
		await updateItem(LOCAL_CFG, "K", 7, { title: "n" });
		const patches = handle.calls.filter((x) => x.method === "PATCH");
		assert.equal(patches.length, 2);
		assert.equal(patches[0]!.headers["zotero-api-key"], "STORED");
		assert.equal(patches[1]!.headers["zotero-api-key"], "FRESHKEY");
		const authorize = handle.calls.find((x) => x.method === "POST" && x.url.includes("/local/authorize"));
		assert.deepEqual(JSON.parse(authorize!.body as string), { appName: "pi" });
		handle.restore();
	});

	it("surfaces real 412 version conflicts without retrying", async () => {
		const handle = mockFetch((c) => {
			if (c.method === "GET" && c.url === "http://127.0.0.1:23119/api/") {
				return { status: 200, body: "x", headers: { "Zotero-Server-ID": "SID1" } };
			}
			if (c.method === "PATCH" && c.url.endsWith("/users/0/items/K")) {
				return { status: 412, body: "item has been modified since specified version (expected 7, found 9)" };
			}
			return undefined;
		});
		await assert.rejects(
			() => updateItem(LOCAL_CFG, "K", 7, { title: "n" }),
			(err: unknown) => {
				const z = err as ZoteroError;
				return z.status === 412 && /item has been modified/.test(z.body);
			},
		);
		assert.equal(handle.calls.filter((c) => c.method === "PATCH").length, 1);
		handle.restore();
	});

	it("refreshes the library version when a keyed multi-object write 412s", async () => {
		let libraryVersion = 5;
		const handle = mockFetch((c) => {
			if (c.method === "GET" && c.url === "http://127.0.0.1:23119/api/") {
				return { status: 200, body: "x", headers: { "Zotero-Server-ID": "SID1" } };
			}
			if (c.method === "GET" && c.url.endsWith("/users/0/items?limit=1&format=json")) {
				const v = libraryVersion;
				libraryVersion = 9; // the (stale) first read is 5; the retry's re-read sees 9
				return { status: 200, body: [], headers: { "Last-Modified-Version": String(v) } };
			}
			if (c.method === "POST" && c.url.endsWith("/users/0/items")) {
				const posted = handle.calls.filter((x) => x.method === "POST").length;
				return posted === 1
					? { status: 412, body: "Library has been modified since specified version (expected 5, found 9)" }
					: { status: 200, body: { successful: {}, success: {}, unchanged: {}, failed: {} } };
			}
			return undefined;
		});
		await createItems({ mode: "local", apiKey: "STORED" }, [{ key: "EXISTS1", itemType: "note" }]);
		const posts = handle.calls.filter((c) => c.method === "POST");
		assert.equal(posts.length, 2);
		assert.equal(posts[0]!.headers["if-unmodified-since-version"], "5");
		assert.equal(posts[1]!.headers["if-unmodified-since-version"], "9");
		handle.restore();
	});

	it("uses the group prefix in local mode", async () => {
		const handle = mockFetch((c) => (c.url.includes("/groups/7/items?") ? { status: 200, body: [] } : undefined));
		await searchItems({ ...LOCAL_CFG, groupId: "7" }, {});
		assert.match(handle.calls[0]!.url, /\/groups\/7\/items\?/);
		handle.restore();
	});

	it("download follows the 302 file:// redirect locally", async () => {
		const dir = await mkdtemp(join(tmpdir(), "zotero-local-"));
		const source = join(dir, "stored.pdf");
		const target = join(dir, "paper.pdf");
		await writeFile(source, "PDFBYTES");
		const handle = mockFetch((c) =>
			c.url === "http://127.0.0.1:23119/api/users/0/items/ATT/file"
				? { status: 302, body: "", headers: { Location: pathToFileURL(source).href } }
				: undefined,
		);
		const result = await downloadAttachmentFile(LOCAL_CFG, { itemKey: "ATT", outputPath: target });
		assert.equal(result.path, target);
		assert.equal(result.bytes, 8);
		assert.equal(result.md5, createHash("md5").update("PDFBYTES").digest("hex"));
		assert.equal(await readFile(target, "utf8"), "PDFBYTES");
		handle.restore();
		await rm(dir, { recursive: true, force: true });
	});

	it("itemTemplate uses the Local API when available and 404-falls back to the Web API", async () => {
		const handle = mockFetch((c) => {
			if (c.url === "http://127.0.0.1:23119/api/items/new?itemType=note") return { status: 200, body: { itemType: "note" } };
			return undefined;
		});
		const tpl = (await itemTemplate("note", undefined, undefined, LOCAL_CFG)) as { itemType: string };
		assert.equal(tpl.itemType, "note");
		handle.restore();

		const handle2 = mockFetch((c) => {
			if (c.url === "http://127.0.0.1:23119/api/items/new?itemType=note") return { status: 404, body: "Not found" };
			if (c.url === "https://api.zotero.org/items/new?itemType=note") return { status: 200, body: { itemType: "note", via: "web" } };
			return undefined;
		});
		const tpl2 = (await itemTemplate("note", undefined, undefined, LOCAL_CFG)) as { itemType: string; via?: string };
		assert.equal(tpl2.via, "web");
		handle2.restore();
	});

	it("schema helpers read from the Local API in local mode", async () => {
		const handle = mockFetch((c) =>
			c.url === "http://127.0.0.1:23119/api/itemTypes" ? { status: 200, body: [{ itemType: "note", localized: "Note" }] } : undefined,
		);
		const types = await listItemTypes(LOCAL_CFG);
		assert.equal(types[0]!.itemType, "note");
		handle.restore();
	});
});

describe("client.listGroups", () => {
	it("lists group memberships via the Web API", async () => {
		const handle = mockFetch((c) =>
			c.url === "https://api.zotero.org/users/21530066/groups?limit=100&start=0"
				? {
						status: 200,
						body: [
							{
								id: 6664215,
								data: { id: 6664215, name: "Luciano's share", type: "Private" },
								meta: { numItems: 15, isAdmin: true },
							},
						],
					}
				: undefined,
		);
		const groups = await listGroups({ mode: "web", apiKey: "K", userId: "21530066" });
		assert.deepEqual(groups, [{ id: "6664215", name: "Luciano's share", type: "Private", numItems: 15, role: "admin" }]);
		handle.restore();
	});

	it("in local mode falls back to the stored Web credential", async () => {
		const handle = mockFetch((c) =>
			c.url === "https://api.zotero.org/users/42/groups?limit=100&start=0"
				? { status: 200, body: [{ id: 5, data: { name: "G2", type: "Private" } }] }
				: undefined,
		);
		const groups = await listGroups({ mode: "local", apiKey: "LOCAL", userId: "0", webCredentials: { apiKey: "WEB", userId: "42" } });
		assert.equal(groups[0]!.id, "5");
		assert.equal(groups[0]!.role, "member");
		assert.equal(handle.calls[0]!.headers["zotero-api-key"], "WEB");
		handle.restore();
	});

	it("without any Web credential explains what to do", async () => {
		await assert.rejects(() => listGroups({ mode: "local", apiKey: "LOCAL", userId: "0" }), /login zotero/);
	});
});
