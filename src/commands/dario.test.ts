import { describe, expect, test } from "bun:test";
import type { ChatGptSeat } from "../dario/accounts.ts";
import type { ClaudeAccount } from "../dario/pool.ts";
import { DEFAULT_CONFIG } from "../config/index.ts";
import { buildDarioCommand, validName, versionNotes, type DarioCommandDeps } from "./dario.ts";
import type { PickerPayload, SlashCommandContext } from "./types.ts";

const account = (alias: string, extra: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
    alias,
    email: `${alias}***@example.com`,
    status: "allowed",
    action: "none",
    used5h: 0.1,
    used7d: 0.5,
    served: 10,
    limited: 0,
    daysToSignIn: 25,
    ...extra,
});

const setup = (
    opts: {
        claude?: ClaudeAccount[] | null;
        chatgpt?: ChatGptSeat[] | null;
        running?: boolean;
        installed?: boolean;
        picks?: (string | null)[];
        texts?: (string | null)[];
        signIn?: boolean;
        version?: string;
        installedVersion?: string;
        onDisk?: string[];
    } = {},
) => {
    const messages: string[] = [];
    const interactive: string[][] = [];
    const quiet: string[][] = [];
    const restarts: string[] = [];
    const titles: string[] = [];
    let ttyHandedOver = 0;
    const picks = [...(opts.picks ?? [])];
    const texts = [...(opts.texts ?? [])];
    const deps: DarioCommandDeps = {
        installed: () => opts.installed !== false,
        probe: async () =>
            opts.running === false
                ? { status: "unreachable" }
                : { status: "running", version: opts.version ?? "6.30.5" },
        installedVersion: async () => opts.installedVersion ?? "6.30.5",
        claudeAccounts: async () => (opts.claude === undefined ? [account("work")] : opts.claude),
        chatgptAccounts: async () => (opts.chatgpt === undefined ? [] : opts.chatgpt),
        local: () => ({
            claude: opts.onDisk ?? (opts.claude ?? [account("work")]).map((a) => a.alias),
            chatgpt: [],
        }),
        test: async () => ({ ok: true, ms: 800 }),
        interactive: (args) => {
            interactive.push([...args]);
            return opts.signIn === false ? { ok: false, error: "exited 1" } : { ok: true };
        },
        quiet: (args) => {
            quiet.push([...args]);
            return { ok: true, output: "" };
        },
        restart: async (baseUrl) => {
            restarts.push(baseUrl);
            return { ok: true, note: "dario restarted (`dario proxy`)." };
        },
    };
    const ctx = {
        config: DEFAULT_CONFIG,
        addSystemMessage: (text: string) => messages.push(text),
        pick: async (payload: PickerPayload) => {
            titles.push(payload.title);
            return picks.shift() ?? null;
        },
        askText: async () => texts.shift() ?? null,
        suspendTty: <T>(fn: () => T): T => {
            ttyHandedOver++;
            return fn();
        },
    } as unknown as SlashCommandContext;
    const run = (args: string) => buildDarioCommand(deps).execute(args, ctx);
    return {
        run,
        messages,
        interactive,
        quiet,
        restarts,
        titles,
        tty: () => ttyHandedOver,
    };
};

describe("/dario", () => {
    test("lists both plans' accounts with a test request", async () => {
        const s = setup({
            claude: [account("taa", { limited: 2 }), account("work")],
            chatgpt: [{ alias: "home", models: ["gpt-5.6-sol"] }],
        });
        await s.run("");
        const text = s.messages.at(-1)!;
        expect(text).toContain("dario 6.30.5 is running at http://localhost:3456.");
        expect(text).toContain("Claude accounts · test request answered in 0.8s");
        expect(text).toContain(
            "  taa   taa***@example.com   5h 10% · 7d 50% · 10 requests · 2 rate-limited · sign in again in 25d\n  work  work***@example.com  ",
        );
        expect(text).toContain("ChatGPT accounts\n  home  ok · 1 model\n");
    });

    test("an account that needs signing in again says how", async () => {
        const s = setup({
            claude: [account("old", { daysToSignIn: 2 }), account("dead", { action: "regrant" })],
        });
        await s.run("");
        const text = s.messages.at(-1)!;
        expect(text).toContain("sign-in runs out in 2d · /dario reauth old");
        expect(text).toContain("sign-in failing · /dario reauth dead");
    });

    test("not running lists the accounts on disk", async () => {
        const s = setup({ running: false });
        await s.run("");
        expect(s.messages.at(-1)).toContain(
            "dario is not running at http://localhost:3456. /dario restart starts it.",
        );
        expect(s.messages.at(-1)).toContain("Claude accounts:  work");
    });

    test("not installed says how to set it up", async () => {
        const s = setup({ installed: false });
        await s.run("add claude work");
        expect(s.messages.at(-1)).toContain("/provider dario sets it up");
        expect(s.interactive).toEqual([]);
    });

    test("add claude signs in on the terminal, then restarts dario", async () => {
        const s = setup();
        await s.run("add claude personal");
        expect(s.interactive).toEqual([["accounts", "add", "personal"]]);
        expect(s.tty()).toBe(1);
        expect(s.restarts).toEqual(["http://localhost:3456"]);
        expect(s.messages).toContain('Added Claude account "personal".');
    });

    test("add chatgpt needs no restart", async () => {
        const s = setup();
        await s.run("add chatgpt home");
        expect(s.interactive).toEqual([["codex", "add", "home"]]);
        expect(s.restarts).toEqual([]);
    });

    test("add with nothing asks for the plan and a name, and refuses a taken one", async () => {
        const s = setup({ picks: ["claude"], texts: ["work", "bad name", "personal"] });
        await s.run("add");
        expect(s.titles).toEqual(["Add which kind of account?"]);
        expect(s.messages).toContain('There is already an account named "work". Pick another.');
        expect(s.messages).toContain('"bad name" cannot be a name: use letters, digits, - and _.');
        expect(s.interactive).toEqual([["accounts", "add", "personal"]]);
    });

    test("a sign-in that does not finish changes nothing", async () => {
        const s = setup({ signIn: false });
        const result = await s.run("add claude personal");
        expect(result).toEqual({ kind: "error", message: "Sign-in did not finish: exited 1." });
        expect(s.restarts).toEqual([]);
    });

    test("remove asks first, then removes and restarts", async () => {
        const s = setup({ picks: ["remove"] });
        await s.run("remove work");
        expect(s.titles[0]).toContain('Remove Claude account "work"?');
        expect(s.quiet).toEqual([["accounts", "remove", "work"]]);
        expect(s.restarts).toHaveLength(1);
    });

    test("remove kept is a no-op", async () => {
        const s = setup({ picks: ["cancel"] });
        await s.run("remove work");
        expect(s.quiet).toEqual([]);
    });

    test("remove without a name picks one", async () => {
        const s = setup({
            chatgpt: [{ alias: "home", models: [] }],
            picks: ["chatgpt:home", "remove"],
        });
        await s.run("remove");
        expect(s.titles[0]).toBe("Which account to remove?");
        expect(s.quiet).toEqual([["codex", "remove", "home"]]);
        expect(s.restarts).toEqual([]);
    });

    test("an unknown name lists the real ones", async () => {
        const s = setup();
        const result = await s.run("remove nope");
        expect(result).toEqual({
            kind: "error",
            message: 'No account named "nope". Accounts: work.',
        });
    });

    test("reauth signs the same account in again", async () => {
        const s = setup();
        await s.run("reauth work");
        expect(s.interactive).toEqual([["accounts", "add", "work", "--force-reauth"]]);
        expect(s.restarts).toHaveLength(1);
    });

    test("restart restarts", async () => {
        const s = setup();
        await s.run("restart");
        expect(s.restarts).toEqual(["http://localhost:3456"]);
        expect(s.messages).toEqual(["dario restarted (`dario proxy`)."]);
    });
});

describe("an account removed from disk but still served", () => {
    // lairner: login.json was gone, the proxy started the day before still had it.
    const ghost = () =>
        setup({ claude: [account("ee"), account("login"), account("taa")], onDisk: ["ee", "taa"] });

    test("is shown as removed, with the restart that finishes it", async () => {
        const s = ghost();
        await s.run("");
        expect(s.messages.at(-1)).toContain(
            "removed, still used until dario restarts · /dario restart",
        );
    });

    test("remove skips dario's remove and restarts", async () => {
        const s = ghost();
        const result = await s.run("remove login");
        expect(result).toEqual({ kind: "ok" });
        expect(s.quiet).toEqual([]);
        expect(s.titles).toEqual([]);
        expect(s.restarts).toHaveLength(1);
        expect(s.messages).toContain(
            '"login" is already removed; dario keeps using it until it restarts.',
        );
    });
});

describe("an old dario still running", () => {
    test("penny: 6.12.3 running, 6.32.2 installed", async () => {
        const s = setup({ version: "6.12.3", installedVersion: "6.32.2" });
        await s.run("");
        const text = s.messages.at(-1)!;
        expect(text).toContain(
            "6.32.2 is installed, but the running proxy is still 6.12.3. /dario restart switches to it.",
        );
        expect(text).toContain("Ye needs dario 6.30.5 or newer");
        expect(text).not.toContain("dario upgrade");
    });

    test("old on disk too: says to upgrade", () => {
        expect(versionNotes("6.12.3", "6.12.3")).toEqual([
            "  Ye needs dario 6.30.5 or newer: older ones show no plan usage under the status bar and miss the newest models. Run `dario upgrade`, then /dario restart.",
        ]);
    });

    test("current: nothing to say", () => {
        expect(versionNotes("6.32.2", "6.32.2")).toEqual([]);
    });
});

test("validName", () => {
    expect(validName("work")).toBe(true);
    expect(validName("team_2-b")).toBe(true);
    expect(validName("-flag")).toBe(false);
    expect(validName("has space")).toBe(false);
    expect(validName("")).toBe(false);
});
