import { describe, expect, test } from "bun:test";
import { WakeMachine, parsePhrases, wakeSettings, type WakeEvent } from "./wake.ts";

const settings = (voice: Parameters<typeof wakeSettings>[0] = {}) => ({
    ...wakeSettings(voice),
    silenceMs: 3000,
});

// Plays frames the way the streaming program prints them: each phrase grows
// word by word as the one in progress, then closes.
class Speaker {
    readonly events: WakeEvent[] = [];
    private sentences: string[] = [];
    now = 0;

    constructor(readonly machine: WakeMachine) {}

    say(phrase: string): this {
        const words = phrase.split(" ");
        for (let i = 1; i <= words.length; i++) {
            this.now += 270;
            this.push(
                this.machine.frame(
                    { sentences: this.sentences, partial: words.slice(0, i).join(" ") },
                    this.now,
                ),
            );
        }
        this.sentences = [...this.sentences, phrase];
        this.now += 270;
        this.push(this.machine.frame({ sentences: this.sentences, partial: "" }, this.now));
        return this;
    }

    wait(ms: number): this {
        this.now += ms;
        this.push(this.machine.tick(this.now));
        return this;
    }

    kinds(): string[] {
        return this.events.filter((e) => e.kind !== "heard").map((e) => e.kind);
    }

    sent(): string[] {
        return this.events.flatMap((e) => (e.kind === "send" ? [e.text] : []));
    }

    private push(events: readonly WakeEvent[]): void {
        this.events.push(...events);
    }
}

test("unset silence is 2.2 seconds", () => {
    expect(wakeSettings({}).silenceMs).toBe(2200);
});

describe("parsePhrases", () => {
    test("splits on commas and drops punctuation and case", () => {
        expect(parsePhrases("Hey Clanker, hello, ye!")).toEqual([
            ["hey", "clanker"],
            ["hello"],
            ["ye"],
        ]);
        expect(parsePhrases(" , ")).toEqual([]);
        expect(parsePhrases(undefined)).toEqual([]);
    });
});

describe("WakeMachine", () => {
    test("talk without the wake phrase is ignored", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("so I was thinking about lunch").wait(5000);
        expect(s.events).toEqual([]);
    });

    test("what follows the wake phrase is sent after the silence", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("Hey Clanker, run the tests.").wait(1000);
        expect(s.sent()).toEqual([]);
        s.wait(2500);
        expect(s.kinds()).toEqual(["woke", "send"]);
        expect(s.sent()).toEqual(["run the tests."]);
    });

    test("a loosely spelled wake phrase still wakes it", () => {
        for (const heard of ["Hey Clunker run it", "hey klanker run it", "Hay, Clanker run it"]) {
            const s = new Speaker(new WakeMachine(settings()));
            s.say(heard).wait(3500);
            expect(s.sent()).toEqual(["run it"]);
        }
    });

    test("a pause shorter than the silence keeps the message going", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker").wait(1500).say("fix the login bug").wait(1500).say("and add a test");
        expect(s.sent()).toEqual([]);
        s.wait(3000);
        expect(s.sent()).toEqual(["fix the login bug and add a test"]);
    });

    test("a stop phrase sends at once and is left out", () => {
        const s = new Speaker(new WakeMachine(settings({ stopPhrases: "send it, over" })));
        s.say("hey clanker deploy to staging, send it");
        expect(s.sent()).toEqual(["deploy to staging"]);
    });

    test("a stop phrase in the middle of a phrase does not end it", () => {
        const s = new Speaker(new WakeMachine(settings({ stopPhrases: "send it" })));
        s.say("hey clanker send it to the server").wait(3000);
        expect(s.sent()).toEqual(["send it to the server"]);
    });

    test("a cancel phrase on its own cancels and sends nothing", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker stop please").wait(4000);
        expect(s.kinds()).toEqual(["woke", "cancel"]);
    });

    test("a cancel phrase said after a pause still cancels", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker").wait(500).say("stop");
        expect(s.kinds()).toEqual(["woke", "cancel"]);
    });

    test("another laptop's cancel phrase does not cancel this one", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("Hey Claude, stop.").say("Hey Claude, stop please.").wait(3000);
        expect(s.events).toEqual([]);
    });

    test("a joined or split wake phrase still wakes it", () => {
        for (const heard of ["heyclanker run it", "hey clan ker run it"]) {
            const s = new Speaker(new WakeMachine(settings()));
            s.say(heard).wait(3500);
            expect(s.sent()).toEqual(["run it"]);
        }
    });

    test("another wake phrase wakes only on itself, and cancels with it", () => {
        const s = new Speaker(new WakeMachine(settings({ wakePhrases: "hey claude" })));
        s.say("hey clanker run the tests").wait(3000);
        expect(s.events).toEqual([]);
        s.say("hey claude run the tests").wait(3000);
        s.say("hey claude stop");
        expect(s.kinds()).toEqual(["woke", "send", "woke", "cancel"]);
        expect(s.sent()).toEqual(["run the tests"]);
    });

    test("words after a cancel phrase make it a message", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker stop the dev server").wait(3000);
        expect(s.sent()).toEqual(["stop the dev server"]);
    });

    test("the wake phrase alone and then silence sends nothing", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker").wait(3000);
        expect(s.kinds()).toEqual(["woke", "empty"]);
    });

    test("it wakes again for the next message, not on the old one", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker first").wait(3000).say("something else").wait(3000);
        s.say("hey clanker second").wait(3000);
        expect(s.sent()).toEqual(["first", "second"]);
    });

    test("speech while a Space hold had the microphone is skipped", () => {
        const machine = new WakeMachine(settings());
        const s = new Speaker(machine);
        s.say("hey clanker this was dictated");
        machine.interrupted(1);
        s.wait(3000).say("unrelated").wait(3000);
        expect(s.sent()).toEqual([]);
    });

    test("cancelCapture drops the message", () => {
        const machine = new WakeMachine(settings());
        const s = new Speaker(machine);
        s.say("hey clanker never mind");
        machine.cancelCapture();
        s.wait(3000);
        expect(s.sent()).toEqual([]);
    });
});
