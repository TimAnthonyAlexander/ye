interface ParsedArgs {
    readonly positional: readonly string[];
    readonly raw: string;
}

export const parseArgs = (raw: string): ParsedArgs => {
    const out: string[] = [];
    let buf = "";
    let inSingle = false;
    let inDouble = false;
    let escape = false;
    let active = false;

    for (const ch of raw) {
        if (escape) {
            buf += ch;
            active = true;
            escape = false;
            continue;
        }
        if (!inSingle && !inDouble && ch === "\\") {
            escape = true;
            continue;
        }
        if (!inDouble && ch === "'") {
            inSingle = !inSingle;
            active = true;
            continue;
        }
        if (!inSingle && ch === '"') {
            inDouble = !inDouble;
            active = true;
            continue;
        }
        if (!inSingle && !inDouble && /\s/.test(ch)) {
            if (active) {
                out.push(buf);
                buf = "";
                active = false;
            }
            continue;
        }
        buf += ch;
        active = true;
    }
    if (active) out.push(buf);
    return { positional: out, raw };
};

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

// One pass, so text substituted in is never scanned again — the old two-pass
// version rewrote a `$5` inside the user's own arguments. `$N` keeps taking every
// digit, as it always has here: Claude Code narrowed it to one digit so `$20`
// survives as a price, but a Ye command written against `$12` would silently
// lose its argument. `$ARGUMENTS[N]` is Claude Code's spelling for the same
// 0-based positional and works alongside it.
const PLACEHOLDER = /\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS|\$(\d+)/g;

export const substituteArgs = (body: string, raw: string): string => {
    const parsed = parseArgs(raw);
    return body.replace(
        PLACEHOLDER,
        (_match, indexed: string | undefined, digits: string | undefined) => {
            const position = indexed ?? digits;
            if (position === undefined) return parsed.raw;
            const v = parsed.positional[Number.parseInt(position, 10)];
            return v === undefined ? "" : shellQuote(v);
        },
    );
};
