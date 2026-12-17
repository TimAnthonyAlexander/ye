// Ink 8 types its streams as plain Node streams; the TTY fields are still there
// at runtime whenever the terminal is one.
export const columnsOf = (stream: NodeJS.WritableStream): number =>
    (stream as Partial<NodeJS.WriteStream>).columns || 80;

export const rowsOf = (stream: NodeJS.WritableStream): number =>
    (stream as Partial<NodeJS.WriteStream>).rows || 24;

export const ttyStdin = (stream: NodeJS.ReadableStream): NodeJS.ReadStream | null => {
    const tty = stream as NodeJS.ReadStream;
    return tty.isTTY === true ? tty : null;
};
