// Bun.Image (Bun 1.4) is not in the bun-types this repo pins, so the slice of
// it Ye uses is typed here. Measured against Bun 1.4.2: the constructor takes
// a path or bytes and decodes lazily, `metadata()` rejects on anything that is
// not an image, `bytes()` re-encodes even an untouched image, and both
// clipboard calls are synchronous.

export interface BunImageMeta {
    readonly width: number;
    readonly height: number;
    readonly format: string;
}

export interface BunImage {
    metadata(): Promise<BunImageMeta>;
    resize(width: number, height: number): BunImage;
    png(): BunImage;
    jpeg(options?: { readonly quality?: number }): BunImage;
    bytes(): Promise<Uint8Array>;
}

interface BunImageClass {
    new (source: string | Uint8Array): BunImage;
    fromClipboard(): BunImage | null;
    hasClipboardImage(): boolean;
}

export const bunImage = (): BunImageClass | null => {
    const ctor = (Bun as unknown as { Image?: unknown }).Image;
    return typeof ctor === "function" ? (ctor as BunImageClass) : null;
};
