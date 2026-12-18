// sherpa-onnx-vad-microphone-simulated-streaming-asr redraws a whole screen
// each time it decodes, about every 0.2s while someone speaks:
//
//   === Speech Recognition with Next-gen Kaldi ===
//   ------------------------------
//   [2026-12-18 14:52:15] 1. Ask not what your country can do for you.
//   ------------------------------
//   Recognizing: Alles hat ein Ende
//
// Numbered lines are finished phrases (cut at a pause), the last line is the
// phrase still being spoken. A frame with no `Recognizing:` line closes the
// phrase in progress.
const HEADER = "=== Speech Recognition with Next-gen Kaldi ===";
const SENTENCE = /^\[[^\]]*\] (\d+)\. ?(.*)$/;
const PARTIAL = "Recognizing:";
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export interface Frame {
    readonly sentences: readonly string[];
    // The phrase still being spoken; "" when none is.
    readonly partial: string;
}

export class FrameParser {
    private open = false;
    private sentences: string[] = [];

    // A frame when this line completes one. A frame without a phrase in
    // progress has no last line, so `flush` closes it once the lines stop.
    line(raw: string): Frame | null {
        const line = raw.replace(ANSI, "").replace(/\r$/, "");
        if (line.endsWith(HEADER)) {
            this.open = true;
            this.sentences = [];
            return null;
        }
        if (!this.open) return null;
        if (line.startsWith(PARTIAL)) {
            return this.close(line.slice(PARTIAL.length).trim());
        }
        const sentence = SENTENCE.exec(line);
        if (sentence !== null) this.sentences[Number(sentence[1]) - 1] = sentence[2]!.trim();
        return null;
    }

    flush(): Frame | null {
        return this.open ? this.close("") : null;
    }

    private close(partial: string): Frame {
        this.open = false;
        return { sentences: Array.from(this.sentences, (s) => s ?? ""), partial };
    }
}
