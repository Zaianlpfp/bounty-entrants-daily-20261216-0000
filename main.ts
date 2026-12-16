// bounty-entrants-daily-20261216-0000 — entrypoint.
//
// The house counts the distinct entrants of the sponsor bounties named in
// BOUNTY.json; this program's only job is to validate that file's shape and
// copy it byte-for-byte into the output directory, with a small deterministic
// report beside it. No network, no clock, no randomness: the same input
// always produces the same bytes.
//
// Status contract:
//   PENDING  BOUNTY.json names no bounty yet (honest placeholder) -> exit 0
//   PASS     BOUNTY.json names 1..100 well-formed bounties        -> exit 0
//   FAIL     BOUNTY.json is missing or malformed                  -> exit 1

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_FILE_BYTES = 16384;
const MAX_BOUNTIES = 100;
const MAX_ITEM_CHARS = 2048;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// One named bounty: a make.fun address, a bare slug, or the bounty's id.
// Returns the normalised identity used for duplicate detection, or null.
function bountyIdentity(item: unknown): string | null {
  if (typeof item !== "string") return null;
  if (item.length === 0 || item.length > MAX_ITEM_CHARS) return null;
  if (UUID_RE.test(item)) return `id:${item}`;
  if (SLUG_RE.test(item)) return `slug:${item}`;
  let url: URL;
  try {
    url = new URL(item);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "make.fun" && !host.endsWith(".make.fun")) return null;
  const parts = url.pathname.split("/").filter((p) => p.length > 0);
  if (parts.length !== 2) return null;
  if (parts[0] !== "bounty" && parts[0] !== "c") return null;
  if (!SLUG_RE.test(parts[1])) return null;
  return `slug:${parts[1]}`;
}

type Verdict = {
  status: "PENDING" | "PASS" | "FAIL";
  named: string[];
  problems: string[];
};

function judge(raw: Buffer): Verdict {
  const problems: string[] = [];
  if (raw.length > MAX_FILE_BYTES) {
    problems.push(`BOUNTY.json is ${raw.length} bytes, over the 16384 cap`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return { status: "FAIL", named: [], problems: ["BOUNTY.json is not valid JSON"] };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "FAIL", named: [], problems: ["BOUNTY.json is not a JSON object"] };
  }
  const record = parsed as Record<string, unknown>;
  const hasList = Object.prototype.hasOwnProperty.call(record, "bounties");
  const hasUrl = Object.prototype.hasOwnProperty.call(record, "url");
  if (hasList === hasUrl) {
    problems.push(
      hasList
        ? "BOUNTY.json names both bounties and url; exactly one is allowed"
        : "BOUNTY.json names neither bounties nor url",
    );
    return { status: "FAIL", named: [], problems };
  }

  const items: unknown[] = hasUrl ? [record.url] : (record.bounties as unknown[]);
  if (!Array.isArray(items)) {
    return { status: "FAIL", named: [], problems: ["bounties is not an array"] };
  }
  if (items.length > MAX_BOUNTIES) {
    problems.push(`bounties names ${items.length} entries, over the 100 cap`);
  }
  const seen = new Set<string>();
  const named: string[] = [];
  for (const item of items) {
    const identity = bountyIdentity(item);
    if (identity === null) {
      problems.push(`not a make.fun bounty address, slug or id: ${String(item)}`);
      continue;
    }
    if (identity === "slug:bounty-entrants-daily-20261216-0000") {
      problems.push("BOUNTY.json names this bounty itself, which never counts");
      continue;
    }
    if (seen.has(identity)) {
      problems.push(`bounty named twice: ${identity}`);
      continue;
    }
    seen.add(identity);
    named.push(item as string);
  }
  if (problems.length > 0) return { status: "FAIL", named, problems };
  if (named.length === 0) return { status: "PENDING", named, problems };
  return { status: "PASS", named, problems };
}

function pickOutputDir(): string {
  const fromEnv = process.env.MAKEFUN_OUTPUT_DIR;
  if (fromEnv) return resolve(fromEnv);
  // Grader first, then a local ./output, then beside main.ts itself.
  const candidates = ["/output", join(process.cwd(), "output"), join(HERE, "output")];
  for (const candidate of candidates) {
    try {
      mkdirSync(candidate, { recursive: true });
      return candidate;
    } catch {
      // Not writable here; fall through to the next candidate.
    }
  }
  return join(HERE, "output");
}

function main(): number {
  const botDir = process.env.MAKEFUN_BOT_DIR
    ? resolve(process.env.MAKEFUN_BOT_DIR)
    : HERE;
  const sourcePath = join(botDir, "BOUNTY.json");
  const outDir = pickOutputDir();
  mkdirSync(outDir, { recursive: true });

  let verdict: Verdict;
  if (!existsSync(sourcePath)) {
    verdict = { status: "FAIL", named: [], problems: ["BOUNTY.json is missing"] };
  } else {
    const raw = readFileSync(sourcePath);
    // Byte-for-byte copy, whatever the verdict: the house reads this file.
    writeFileSync(join(outDir, "BOUNTY.json"), raw);
    verdict = judge(raw);
  }

  const report = {
    schema: "bounty-entrants/report/v1",
    competition: "bounty-entrants-daily-20261216-0000",
    status: verdict.status,
    bounties_named: verdict.named.length,
    bounties: verdict.named,
    problems: verdict.problems,
    note:
      verdict.status === "PENDING"
        ? "No sponsor bounty is listed yet; BOUNTY.json is an honest placeholder and this entry names nothing for the house to count."
        : verdict.status === "PASS"
          ? "Every named bounty is well-formed; the house counts their distinct entrants itself."
          : "BOUNTY.json does not meet the bounty-file shape; fix it before submitting.",
  };
  writeFileSync(
    join(outDir, "bounty-report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    `${verdict.status}: ${verdict.named.length} bounty(ies) named` +
      (verdict.problems.length ? ` — ${verdict.problems.join("; ")}` : ""),
  );
  return verdict.status === "FAIL" ? 1 : 0;
}

process.exitCode = main();
