import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ebayEnvironment, trading, TradingRejected, userToken } from "./ebay.ts";
import { RUNS } from "./lib.ts";

type Kind = "question" | "offer";
const directory = join(RUNS, "inbox-outcomes", ebayEnvironment);

function outcomeFile(kind: Kind, id: string) {
  return join(directory, kind + "-" + createHash("sha256").update(id).digest("hex") + ".json");
}

function flushDirectory() {
  const fd = openSync(directory, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// A partial or unreadable claim must never authorize another send.
export function held(kind: Kind, id: string): boolean {
  const path = outcomeFile(kind, id);
  let saved: string;
  try { saved = readFileSync(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  let sent = false;
  try { sent = JSON.parse(saved)?.status === "sent"; } catch { /* review incomplete claim */ }
  if (!sent) console.warn("Inbox action needs review before retry", path);
  return true;
}

export async function sendOnce(kind: Kind, id: string, listingId: string, body: string) {
  await userToken(); // Keep credential failures outside the claim.
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = outcomeFile(kind, id);
  const call = kind === "question" ? "AddMemberMessageRTQ" : "RespondToBestOffer";
  const record = { kind, id, listingId, at: new Date().toISOString() };
  const options = { flag: "wx", mode: 0o600, flush: true };
  // Exclusive creation coordinates simultaneous pollers and survives process death.
  try { writeFileSync(path, JSON.stringify({ ...record, status: "needs_review" }), options); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error("policy: inbox action already sent or awaiting review");
  }
  flushDirectory();
  try {
    const result = await trading(call, body);
    if (result.Ack !== "Success" || result.Errors !== undefined) throw new Error("unconfirmed acknowledgement");
    const temp = path + "." + randomUUID();
    writeFileSync(temp, JSON.stringify({ ...record, status: "sent" }), options);
    renameSync(temp, path);
    flushDirectory();
  } catch (error) {
    if (error instanceof TradingRejected) {
      // Only a definite application rejection releases the claim.
      renameSync(path, path + ".rejected-" + randomUUID());
      flushDirectory();
      throw error;
    }
    console.warn("Check eBay before retrying inbox action", path);
    throw new Error("policy: inbox send uncertain, needs review before retry");
  }
}
