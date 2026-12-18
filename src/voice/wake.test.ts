import { describe, expect, test } from "bun:test";
import {
    WakeMachine,
    checkWake,
    parsePhrases,
    wakeSettings,
    withAliases,
    type WakeEvent,
} from "./wake.ts";

const settings = (voice: Parameters<typeof wakeSettings>[0] = {}, speech = false) => ({
    ...wakeSettings(voice, speech),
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

    test("a clear phrase on its own clears and sends nothing", () => {
        for (const heard of [
            "Hey Clanker, clear the chat.",
            "hey clanker clear chat",
            "hey clanka new chat",
        ]) {
            const s = new Speaker(new WakeMachine(settings()));
            s.say(heard).wait(3000);
            expect(s.kinds()).toEqual(["woke", "clear"]);
        }
    });

    test("a clear phrase said after a pause still clears", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker").wait(500).say("clear the chat");
        expect(s.kinds()).toEqual(["woke", "clear"]);
    });

    test("words after a clear phrase make it a message", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker clear the chat history in the database").wait(3000);
        expect(s.sent()).toEqual(["clear the chat history in the database"]);
    });

    test("configured clear phrases replace the defaults", () => {
        const s = new Speaker(
            new WakeMachine(settings({ clearPhrases: "hey clanker fresh start" })),
        );
        s.say("hey clanker clear the chat").wait(3000);
        s.say("hey clanker fresh start").wait(3000);
        expect(s.kinds()).toEqual(["woke", "send", "woke", "clear"]);
    });

    test("a talk phrase asks for a spoken reply and is left out of the message", () => {
        const s = new Speaker(new WakeMachine(settings({}, true)));
        s.say("Hey Clanker, talk to me, what broke the build?").wait(3500);
        expect(s.events.filter((e) => e.kind === "send")).toEqual([
            { kind: "send", text: "what broke the build?", talk: true },
        ]);
    });

    test("a talk phrase split by a pause after the wake phrase still counts", () => {
        const s = new Speaker(new WakeMachine(settings({}, true)));
        s.say("Hey Clanker.").wait(500).say("Talk to me. How ya doing?").wait(3500);
        expect(s.events.filter((e) => e.kind === "send")).toEqual([
            { kind: "send", text: "How ya doing?", talk: true },
        ]);
    });

    test("a talk phrase stays heard when a later decode spells it differently", () => {
        const machine = new WakeMachine(settings({}, true));
        const events: WakeEvent[] = [];
        const frame = (partial: string, now: number) =>
            events.push(...machine.frame({ sentences: [], partial }, now));
        frame("hey clanker talk to me", 0);
        frame("hey clanker talk tome what broke", 300);
        frame("hey clanker talk to me what broke", 600);
        frame("hey clanker talk tome what broke the build", 900);
        const closed = "hey clanker talk tome what broke the build";
        events.push(...machine.frame({ sentences: [closed], partial: "" }, 1200));
        events.push(...machine.tick(5000));
        expect(events.filter((e) => e.kind === "send")).toEqual([
            { kind: "send", text: "what broke the build", talk: true },
        ]);
        const heard = events.flatMap((e) => (e.kind === "heard" ? [e.text] : []));
        expect(heard.some((t) => t.includes("talk"))).toBe(false);
    });

    test("the end of a talk phrase repeated at the start of the message is dropped", () => {
        const s = new Speaker(new WakeMachine(settings({}, true)));
        s.say("Hey Clanker, talk to me.").say("To me. So I rebuilt it.").wait(3500);
        expect(s.events.filter((e) => e.kind === "send")).toEqual([
            { kind: "send", text: "So I rebuilt it.", talk: true },
        ]);
    });

    test("a message that starts with me keeps it", () => {
        const s = new Speaker(new WakeMachine(settings({}, true)));
        s.say("hey clanker talk to me").say("me and the team broke it").wait(3500);
        expect(s.sent()).toEqual(["me and the team broke it"]);
    });

    test("the plain wake phrase does not ask for a spoken reply", () => {
        const s = new Speaker(new WakeMachine(settings({}, true)));
        s.say("hey clanker run the tests").wait(3500);
        expect(s.events.filter((e) => e.kind === "send")).toEqual([
            { kind: "send", text: "run the tests", talk: false },
        ]);
    });

    test("a talk phrase missing a word is the plain wake phrase", () => {
        const s = new Speaker(new WakeMachine(settings({}, true)));
        s.say("hey clanker talk to the database").wait(3500);
        expect(s.events.filter((e) => e.kind === "send")).toEqual([
            { kind: "send", text: "talk to the database", talk: false },
        ]);
    });

    test("with spoken replies off, the talk phrase is part of the message", () => {
        const s = new Speaker(new WakeMachine(settings()));
        s.say("hey clanker talk to me about it").wait(3500);
        expect(s.sent()).toEqual(["talk to me about it"]);
    });

    test("muted, the reply being read aloud never wakes it", () => {
        const machine = new WakeMachine(settings({}, true));
        const s = new Speaker(machine);
        machine.mute(true);
        s.say("I fixed the parser and all twelve tests pass now").wait(3500);
        machine.mute(false);
        s.wait(3500);
        expect(s.events).toEqual([]);
    });

    test("muted, a cancel phrase is heard inside the speech", () => {
        const machine = new WakeMachine(settings({ cancelPhrases: "shut up" }, true));
        const s = new Speaker(machine);
        machine.mute(true);
        s.say("all twelve tests pass shut up");
        expect(s.kinds()).toEqual(["cancel"]);
    });

    test("muted, hey clanker stop interrupts at the wake phrase and then cancels", () => {
        const machine = new WakeMachine(settings({}, true));
        const s = new Speaker(machine);
        machine.mute(true);
        s.say("all twelve tests pass hey clanker stop");
        expect(s.kinds()).toEqual(["interrupt", "woke", "cancel"]);
    });

    test("muted, the wake phrase interrupts and starts a message", () => {
        const machine = new WakeMachine(settings({}, true));
        const s = new Speaker(machine);
        machine.mute(true);
        s.say("all twelve tests hey clanker now deploy it");
        machine.mute(false);
        s.wait(3500);
        expect(s.kinds()).toEqual(["interrupt", "woke", "send"]);
        expect(s.sent()).toEqual(["now deploy it"]);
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

    test("a wake phrase in a phrase still open from the reply read aloud wakes it", () => {
        const machine = new WakeMachine(settings({}, true));
        const events: WakeEvent[] = [];
        machine.mute(true);
        events.push(...machine.frame({ sentences: [], partial: "and all tests pass" }, 0));
        machine.mute(false);
        events.push(
            ...machine.frame({ sentences: [], partial: "and all tests pass hey clanker" }, 500),
            ...machine.frame(
                { sentences: ["and all tests pass hey clanker deploy it"], partial: "" },
                1000,
            ),
            ...machine.tick(4000),
        );
        expect(events.flatMap((e) => (e.kind === "send" ? [e.text] : []))).toEqual(["deploy it"]);
    });

    test("words heard before a reset are not read again when the phrase grows", () => {
        const machine = new WakeMachine(settings());
        const events: WakeEvent[] = [];
        events.push(...machine.frame({ sentences: [], partial: "hey clanker never mind" }, 0));
        machine.cancelCapture();
        events.push(
            ...machine.frame({ sentences: [], partial: "hey clanker never mind then" }, 500),
            ...machine.frame({ sentences: ["hey clanker never mind then"], partial: "" }, 1000),
            ...machine.tick(4000),
        );
        expect(events.map((e) => e.kind)).toEqual(["woke", "heard"]);
    });
});

describe("wake aliases", () => {
    const voice = { wakeAliases: "Hey Kleinker, Ek linker, Headlinker" };

    test("an alias wakes it, spelled loosely too", () => {
        const s = new Speaker(new WakeMachine(settings(voice)));
        s.say("Hey Kleinker deploy it").wait(3500);
        s.say("Ek lijker run the tests").wait(3500);
        s.say("Headlinker ship").wait(3500);
        expect(s.sent()).toEqual(["deploy it", "run the tests", "ship"]);
    });

    test("an alias followed by stop cancels, and followed by clear the chat clears", () => {
        const s = new Speaker(new WakeMachine(settings(voice)));
        s.say("Hey Kleinker stop");
        s.say("Ek linker clear the chat");
        expect(s.kinds()).toEqual(["woke", "cancel", "woke", "clear"]);
    });

    test("an alias followed by talk to me asks for a spoken reply", () => {
        const s = new Speaker(new WakeMachine(settings(voice, true)));
        s.say("Hey Kleinker talk to me what changed").wait(3500);
        const send = s.events.find((e) => e.kind === "send");
        expect(send).toEqual({ kind: "send", text: "what changed", talk: true });
    });

    test("everyday speech does not wake it", () => {
        const s = new Speaker(new WakeMachine(settings(voice)));
        s.say("the linker failed again").wait(3500);
        s.say("hey can you check the blinker").wait(3500);
        s.say("okay that headline is fine").wait(3500);
        expect(s.events).toEqual([]);
    });
});

// From a real /voice-always test in a room with echo: 14 of 33 tries missed.
describe("aliases trained on a real voice", () => {
    const trained = settings({
        wakeAliases:
            "Okay Clanker, Hey Kleinker, Hi Clanker, Ek lijker, Hey Klenger, Ek linker, Headlinker, Hey K lijker, Hi Kleinker",
    });
    const misses = [
        "Okay, Clanker.",
        "Hey Kleinker.",
        "Hi Clanker.",
        "Ek lijker.",
        "Hey Klenger.",
        "Ek linker.",
        "Headlinker.",
        "Hey, K lijker.",
        "Hi Kleinker.",
        "Hey Kleinkar.",
    ];

    test("every kept miss now wakes it", () => {
        expect(misses.filter((text) => checkWake(text, trained).hits === 0)).toEqual([]);
    });

    test("ordinary sentences still do not", () => {
        const everyday = [
            "okay clean up the branch",
            "hi there",
            "I like the linker flags",
            "the headline is wrong",
            "check the blinker",
            "hey can you look at this",
            "ok let's link her account",
        ];
        expect(everyday.filter((text) => checkWake(text, trained).hits > 0)).toEqual([]);
    });
});

describe("withAliases", () => {
    test("a phrase opening with a wake phrase gets a copy per alias", () => {
        const wake = parsePhrases("hey clanker");
        const aliases = parsePhrases("hey kleinker, ek linker");
        expect(withAliases(parsePhrases("hey clanker shut up, enough"), wake, aliases)).toEqual([
            ["hey", "clanker", "shut", "up"],
            ["hey", "kleinker", "shut", "up"],
            ["ek", "linker", "shut", "up"],
            ["enough"],
        ]);
    });
});
