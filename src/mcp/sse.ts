export interface SseEvent {
    readonly event: string;
    readonly data: string;
}

// Server-sent events from a fetch body. Used by both HTTP transports: a
// Streamable HTTP POST may answer with a stream, and the legacy SSE transport
// is one long stream.
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
    const decoder = new TextDecoder();
    let buffer = "";
    let event = "";
    let data: string[] = [];
    const reader = body.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let nl: number;
            while ((nl = buffer.indexOf("\n")) !== -1) {
                const raw = buffer.slice(0, nl);
                buffer = buffer.slice(nl + 1);
                const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
                if (line === "") {
                    if (data.length > 0) yield { event: event || "message", data: data.join("\n") };
                    event = "";
                    data = [];
                    continue;
                }
                if (line.startsWith(":")) continue;
                const colon = line.indexOf(":");
                const field = colon === -1 ? line : line.slice(0, colon);
                let value = colon === -1 ? "" : line.slice(colon + 1);
                if (value.startsWith(" ")) value = value.slice(1);
                if (field === "event") event = value;
                else if (field === "data") data.push(value);
            }
        }
        if (data.length > 0) yield { event: event || "message", data: data.join("\n") };
    } finally {
        reader.releaseLock();
    }
}
