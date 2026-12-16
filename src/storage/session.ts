import { appendFile, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PermissionRule } from "../config/index.ts";
import { SESSION_RULE_EVENT } from "../permissions/persist.ts";
import { getProjectSessionsDir, getSidechainSessionsDir } from "./paths.ts";

export interface SessionEvent {
    readonly type: string;
    readonly [key: string]: unknown;
}

export interface SessionHandle {
    readonly sessionId: string;
    readonly path: string;
    appendEvent(event: SessionEvent): Promise<void>;
    close(): Promise<void>;
}

const handleAt = (sessionId: string, path: string): SessionHandle => {
    let closed = false;

    return {
        sessionId,
        path,
        async appendEvent(event: SessionEvent): Promise<void> {
            if (closed) throw new Error("session closed");
            const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`;
            await appendFile(path, line);
        },
        async close(): Promise<void> {
            closed = true;
        },
    };
};

const openSessionInDir = async (dir: string): Promise<SessionHandle> => {
    const sessionId = crypto.randomUUID();
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${sessionId}.jsonl`);
    // Touch the file so consumers can stat it before any event is appended.
    await appendFile(path, "");
    return handleAt(sessionId, path);
};

// Append to a transcript that already exists, by path. A resumed subagent keeps
// writing to its own sidechain, so a second resume replays both runs.
export const reopenSessionFile = (path: string): SessionHandle =>
    handleAt(basename(path, ".jsonl"), path);

export const recordSessionRule = (session: SessionHandle, rule: PermissionRule): Promise<void> =>
    session.appendEvent({
        type: SESSION_RULE_EVENT,
        effect: rule.effect,
        tool: rule.tool,
        ...(rule.pattern !== undefined ? { pattern: rule.pattern } : {}),
    });

export const openSession = (projectId: string): Promise<SessionHandle> =>
    openSessionInDir(getProjectSessionsDir(projectId));

export const openSidechainSession = (
    projectId: string,
    parentSessionId: string,
): Promise<SessionHandle> => openSessionInDir(getSidechainSessionsDir(projectId, parentSessionId));

// Re-open an existing session JSONL in append mode. Used by --resume / /resume
// so the resumed conversation continues writing to the same transcript.
export const openExistingSession = async (
    projectId: string,
    sessionId: string,
): Promise<SessionHandle> => {
    const dir = getProjectSessionsDir(projectId);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${sessionId}.jsonl`);
    let closed = false;
    return {
        sessionId,
        path,
        async appendEvent(event: SessionEvent): Promise<void> {
            if (closed) throw new Error("session closed");
            const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`;
            await appendFile(path, line);
        },
        async close(): Promise<void> {
            closed = true;
        },
    };
};
