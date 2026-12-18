// Speaks sherpa-onnx-microphone-offline's stdin/stderr protocol for tests.
// FAKE_MIC_TEXT is the transcript, followed by the recording's number in this
// process (`text #2`) so a test can tell the process was kept; FAKE_MIC_FAIL
// makes it die before recording.
const log = (text: string): void => {
    process.stderr.write(
        `/build/sherpa-onnx/csrc/sherpa-onnx-microphone-offline.cc:main:1 ${text}\n`,
    );
};

if (process.env.FAKE_MIC_FAIL) {
    process.stderr.write("No default input device found\n");
    process.exit(255);
}

log("Recognizer created!");
log("Press Enter to start");

let recording = false;
let count = 0;
for await (const chunk of Bun.stdin.stream()) {
    for (const byte of chunk) {
        if (byte !== 0x0a) continue;
        if (!recording) {
            recording = true;
            log("Start recording. Press Enter to stop recording");
        } else {
            recording = false;
            count += 1;
            const text = process.env.FAKE_MIC_TEXT;
            log("Stop recording. Decoding ...");
            log("Decoding Done! Result is:");
            log(text ? `${text} #${count}` : "");
            log("Press Enter to start");
        }
    }
}
