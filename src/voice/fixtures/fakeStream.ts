// Prints what sherpa-onnx-vad-microphone-simulated-streaming-asr prints, for
// tests: a full screen per decode, FAKE_STREAM_WORDS spoken word by word as a
// phrase, FAKE_STREAM_REPEAT times, with a pause between. FAKE_STREAM_FAIL
// makes it die before it starts.
const words = (process.env.FAKE_STREAM_WORDS ?? "").split(" ").filter((w) => w.length > 0);
const repeat = Number(process.env.FAKE_STREAM_REPEAT ?? "1");
const START_MS = 80;
const WORD_MS = 40;
const PAUSE_MS = 300;

if (process.env.FAKE_STREAM_FAIL) {
    console.log("No default input device found");
    process.exit(1);
}

console.log("Recognizer created!");
console.log("Started");
console.log("Started. Please speak");

const phrases: string[] = [];
const screen = (partial: string): void => {
    const lines = [
        "sh: clear: command not found",
        "\x1b[H\x1b[2J=== Speech Recognition with Next-gen Kaldi ===",
        "------------------------------",
    ];
    if (phrases.length > 0) {
        phrases.forEach((p, i) => lines.push(`[2026-12-18 14:52:15] ${i + 1}. ${p}`));
        lines.push("------------------------------");
    }
    if (partial.length > 0) lines.push(`Recognizing: ${partial}`);
    process.stdout.write(`${lines.join("\n")}\n`);
};

await Bun.sleep(START_MS);
for (let n = 0; n < repeat; n++) {
    for (let i = 1; i <= words.length; i++) {
        screen(words.slice(0, i).join(" "));
        await Bun.sleep(WORD_MS);
    }
    phrases.push(words.join(" "));
    screen("");
    await Bun.sleep(PAUSE_MS);
}
await Bun.sleep(60_000);
