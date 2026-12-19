import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getProjectDir, getProjectSessionsDir } from "../../storage/paths.ts";
import type { ToolContext } from "../types.ts";
import { SessionSearchTool } from "./index.ts";

const PROJECT = `sessionsearch-test-${process.pid}`;
const A = "aaaaaaaa-1111-4000-8000-000000000001";
const B = "aaaaaaab-2222-4000-8000-000000000002";

const line = (type: string, fields: Record<string, unknown> = {}): string =>
    JSON.stringify({ ts: "2026-12-19T10:00:00.000Z", type, ...fields });

const exchange = (user: string, reply: string): string[] => [
    line("user.message", { content: user }),
    line("turn.start"),
    line("model.text", { delta: reply }),
    line("turn.end"),
];

const ctx = {
    cwd: "/tmp",
    projectId: PROJECT,
    sessionId: A,
    signal: new AbortController().signal,
} as unknown as ToolContext;

const run = async (args: Record<string, unknown>): Promise<string> => {
    const r = await SessionSearchTool.execute(args, ctx);
    return r.ok ? (r.value as string) : `ERROR ${r.error}`;
};

beforeAll(async () => {
    const dir = getProjectSessionsDir(PROJECT);
    await mkdir(dir, { recursive: true });
    const a = [line("session.title", { title: "Parser crash" })];
    for (let i = 1; i <= 10; i++) a.push(...exchange(`question ${i}`, `answer ${i}`));
    a.push(...exchange("the tokenizer drops unicode", "Fixed the tokenizer for unicode input."));
    await writeFile(join(dir, `${A}.jsonl`), `${a.join("\n")}\n`);
    await writeFile(
        join(dir, `${B}.jsonl`),
        `${[line("session.title", { title: "Deploy notes" }), ...exchange("how do we deploy", "Run the release script.")].join("\n")}\n`,
    );
});

afterAll(async () => {
    await rm(getProjectDir(PROJECT), { recursive: true, force: true });
});

describe("SessionSearch", () => {
    test("a query finds the session and the numbered message", async () => {
        const out = await run({ query: "tokenizer unicode" });
        expect(out).toContain(
            '1 of 2 sessions in this project match "tokenizer unicode" (1 holds every term):',
        );
        expect(out).toContain(`Parser crash`);
        expect(out).toContain(`session ${A}`);
        expect(out).toContain("this session");
        expect(out).toContain("#21 user 2026-12-19 10:00: the tokenizer drops unicode");
        expect(out).not.toContain("Deploy notes");
    });

    test("a quoted phrase is not quoted twice, and a common word does not inflate the count", async () => {
        const out = await run({ query: '"the tokenizer" deploy' });
        expect(out).toContain('match "the tokenizer" deploy (0 hold every term)');
        expect(out).not.toContain('""');
    });

    test("no match says how many were searched", async () => {
        expect(await run({ query: "kubernetes" })).toContain("No session in this project matches");
    });

    test("no query lists sessions", async () => {
        const out = await run({});
        expect(out).toContain("2 sessions in this project");
        expect(out).toContain("Deploy notes");
    });

    test("session_id reads a window around a message", async () => {
        const out = await run({ session_id: A.slice(0, 8), message: 21, count: 3 });
        expect(out).toContain('messages="20-22 of 22"');
        expect(out).toContain("#21 user");
        expect(out).toContain("the tokenizer drops unicode");
        expect(out).toContain("earlier: message");
    });

    test("session_id without message reads the newest messages", async () => {
        const out = await run({ session_id: B });
        expect(out).toContain('messages="1-2 of 2"');
        expect(out).toContain("Run the release script.");
    });

    test("session_id with a query lists the matching messages in it", async () => {
        const out = await run({ session_id: A, query: "question" });
        expect(out).toContain("10 messages in session");
        expect(out).toContain("#1 user");
    });

    test("empty strings and zeros count as left out, as GPT's strict mode sends them", async () => {
        const search = await run({
            query: "tokenizer",
            session_id: "",
            message: 0,
            count: 0,
            all_projects: false,
            limit: 0,
        });
        expect(search).toContain("1 of 2 sessions in this project match");
        const read = await run({ query: "", session_id: B, message: 0, count: 0, limit: 0 });
        expect(read).toContain('messages="1-2 of 2"');
    });

    test("an ambiguous or short id is refused with a reason", async () => {
        expect(await run({ session_id: "aaaaaaa" })).toContain("matches 2 sessions");
        expect(await run({ session_id: "aaa" })).toContain("at least 6 characters");
        expect(await run({ session_id: "ffffffff" })).toContain("no session with id");
    });
});
