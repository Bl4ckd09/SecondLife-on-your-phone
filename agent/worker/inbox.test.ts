import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "inbox-test-"));
const runs = join(root, "runs");
const state = join(runs, "intake", "sample");
const outcomes = join(runs, "inbox-outcomes", "sandbox");
const originalFetch = globalThis.fetch;
const originalEnv = process.env.EBAY_ENV;
let session = "terminated";
let ack = "Failure";
let sends = 0;

function messages() {
  return ["same", "lost", "partial", "race", "legacy"].map(id =>
    `<Message><MessageID>${id}</MessageID><ItemID>L</ItemID><MessageType>AskSellerQuestion</MessageType><Sender>buyer</Sender></Message>`
  ).join("");
}

// No worker import happens before fetch is replaced. The fixture contains no user configuration.
globalThis.fetch = async (url, init) => {
  const path = new URL(String(url)).pathname;
  if (path === "/identity/v1/oauth2/token") return Response.json({ access_token: "fake", expires_in: 3600 });
  if (path === "/v1/sessions") return Response.json({ id: "fixture" });
  if (path === "/v1/sessions/fixture") return Response.json({ status: session, outcome_evaluations: [{ result: "satisfied" }] });
  if (path === "/v1/sessions/fixture/events" || path === "/v1/files") return Response.json({ data: [] });
  assert.equal(path, "/ws/api.dll");
  const call = new Headers(init?.headers).get("x-ebay-api-call-name");
  const xml = (body: string) => new Response(`<${call}Response>${body}</${call}Response>`);
  switch (call) {
    case "GetMyMessages": return xml(`<Ack>Success</Ack><Messages>${messages()}</Messages>`);
    case "GetBestOffers": return xml("<Ack>Success</Ack><BestOfferArray><BestOffer><BestOfferID>same</BestOfferID><Price>24</Price></BestOffer></BestOfferArray>");
    case "ReviseMyMessages": return xml("<Ack>Failure</Ack>");
    case "RespondToBestOffer":
    case "AddMemberMessageRTQ":
      sends++;
      if (ack === "timeout") throw new Error("lost response");
      return xml(`<Ack>${ack}</Ack>`);
    default: throw new Error("unexpected request");
  }
};

async function load(name: string) {
  // Separate module paths give each worker fresh process-local maps and the same durable storage.
  const dir = join(root, name);
  mkdirSync(dir);
  for (const file of ["package.json", "tools.ts", "pipeline.ts", "ebay.ts", "inbox-outcomes.ts",
                      "policy.ts", "lib.ts", "grok.ts", "tavily.ts"]) {
    copyFileSync(join(source, file), join(dir, file));
  }
  const worker = await import(pathToFileURL(join(dir, "tools.ts")).href);
  const pipeline = await import(pathToFileURL(join(dir, "pipeline.ts")).href);
  return { tool: worker.runSellerTool, once: pipeline.runInboxOnce };
}

try {
  mkdirSync(state, { recursive: true });
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "dir");
  copyFileSync(join(source, "..", "policy.json"), join(root, "policy.json"));
  for (const file of ["first_prompt-inbox.txt", "outcome-reply.md"]) writeFileSync(join(root, file), "mock");
  writeFileSync(join(root, ".env"), "EBAY_APP_ID=fake\nEBAY_CERT_ID=fake\nANTHROPIC_API_KEY=fake");
  writeFileSync(join(root, ".ebay-token.json"), JSON.stringify({ refresh_token: "fake", refresh_expires_at: "2099-01-01" }));
  writeFileSync(join(state, "state.json"), JSON.stringify({ item: "sample", listingId: "L", listedGbp: 25, status: "live" }));
  writeFileSync(join(runs, "ebay-seen.json"), '["legacy"]');
  process.env.EBAY_ENV = "sandbox";
  const { tool, once } = await load("one");
  const inbox = { action: "get_inbox" };
  const reply = (id: string) => ({ action: "reply", message_id: id, text: "Yes." });
  const offer = { action: "respond_offer", offer_id: "same", listing_id: "L", decision: "decline" };
  const ids = (result: {questions: {message_id: string}[]}) => result.questions.map(q => q.message_id);
  const initial = ["same", "lost", "partial", "race"];
  await once(); // terminated
  assert.deepEqual(ids(await tool(inbox)), initial);
  session = "idle";
  await once(); // a satisfied verdict without a tool action is still not evidence of delivery
  assert.deepEqual(ids(await tool(inbox)), initial);
  assert.equal(sends, 0);

  assert.equal((await tool(reply("same"))).error, "ebay");
  assert.equal((await tool(offer)).error, "ebay");
  assert.deepEqual(ids(await tool(inbox)), initial);
  assert.equal((await tool(inbox)).offers.length, 1);
  ack = "Success";
  assert.deepEqual(await tool(reply("same")), { replied: true, message_id: "same", read_sync_pending: true });
  assert.equal((await tool(inbox)).offers.length, 1);
  assert.equal((await tool(offer)).responded, true);
  assert.equal((await tool(inbox)).offers.length, 0);

  ack = "timeout";
  assert.match((await tool(reply("lost"))).detail, /needs review/);
  ack = "PartialFailure";
  assert.match((await tool(reply("partial"))).detail, /needs review/);
  const next = await load("two");
  assert.deepEqual(ids(await next.tool(inbox)), ["race"]);
  assert.equal((await next.tool(inbox)).offers.length, 0);
  const count = sends;
  for (const id of ["same", "lost", "partial"]) assert.ok((await tool(reply(id))).error);
  assert.ok((await tool(offer)).error);
  assert.equal(sends, count);
  ack = "Success";
  const replies = await Promise.all([tool(reply("race")), next.tool(reply("race"))]);
  assert.equal(replies.filter(r => r.replied).length, 1);
  assert.equal(sends, count + 1);
  const records = readdirSync(outcomes).filter(f => f.endsWith(".json")).map(f => JSON.parse(readFileSync(join(outcomes, f), "utf8")));
  assert.deepEqual(records.filter(r => r.status === "needs_review").map(r => r.id).sort(), ["lost","partial"]);
  assert.equal(records.filter(r => r.status === "sent").length, 3);
  console.log("inbox tests passed");
} finally {
  globalThis.fetch = originalFetch;
  if (originalEnv === undefined) delete process.env.EBAY_ENV;
  else process.env.EBAY_ENV = originalEnv;
  rmSync(root, { recursive: true, force: true });
}
