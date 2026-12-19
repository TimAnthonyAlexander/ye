// Every message Ye adds for the model — git status, changed files, background
// results, verify failures, nudges — is built here, on every provider. The tag
// says where it came from and that the user never saw it: these notes travel
// as user messages, and on Anthropic one sent after the user's text arrives
// inside the same message, so the model read it as something the user wrote.
// The leading blank line keeps it from continuing the user's last sentence.
//
// No imports: tools and the pipeline both use it.
export const systemNote = (body: string): string =>
    `\n\n<system-note from="ye" hidden-from-user="true">\n${body.trim()}\n</system-note>`;

// A note in any form Ye has written: this one, the bare <system-note> of older
// sessions, and <system-reminder> before that.
export const NOTE_BLOCK = /<(system-note|system-reminder)\b[^>]*>[\s\S]*?<\/\1>/g;

// What the user actually typed, with every note taken out.
export const stripNotes = (text: string): string => text.replace(NOTE_BLOCK, "").trim();
