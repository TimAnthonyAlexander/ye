import { createHash } from "node:crypto";

// The format the stream parser stamps on the thinking it keeps for replay.
export const ANTHROPIC_REASONING_FORMAT = "anthropic-claude-v1";

// Claude 5.x thinking blocks are bound to their prefix: `system`, `tools` and
// every earlier message as they were when the block was produced. Sent back
// after any of those changed, a block is dropped, read as stale, or answered
// with a 400, depending on the model. Ye does change them: shapers rewrite old
// messages, the system prompt carries the date and the mode, a skill narrows
// the tool pool. So every block remembers the hash of the request it followed,
// and is sent back only while the request still opens with that prefix.
//
// The input is what the adapter builds before it adds thinking blocks and
// cache breakpoints, the two things the API leaves out of the comparison.
// `hashes[i]` covers system, tools and messages[0..i-1]; the last entry
// covers the whole request and is what a reply to it is stamped with.
export const prefixHashes = (
    system: readonly string[],
    tools: readonly unknown[],
    messages: readonly unknown[],
): readonly string[] => {
    let h = createHash("sha256").update(JSON.stringify({ system, tools })).digest("hex");
    const out = [h];
    for (const m of messages) {
        h = createHash("sha256").update(h).update(JSON.stringify(m)).digest("hex");
        out.push(h);
    }
    return out;
};
