import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getProjectDir } from "../storage/paths.ts";
import { bunImage, type BunImage } from "./bunImage.ts";
import type { ImageMediaType, ImageRef } from "./types.ts";

// The API rejects an image whose base64 is over 5 MB, so the raw bytes may be
// three quarters of that. The edge cap is Claude Code's: the API downscales past
// 1568px itself, and 2000 keeps a little headroom for its own resampling.
export const MAX_IMAGE_BYTES = (5 * 1024 * 1024 * 3) / 4;
export const MAX_IMAGE_EDGE = 2000;

const SENDABLE: Readonly<Record<string, ImageMediaType>> = {
    png: "image/png",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
};

const EXTENSION: Readonly<Record<ImageMediaType, string>> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
};

export const imageDir = (projectId: string, sessionId: string): string =>
    join(getProjectDir(projectId), "images", sessionId);

export type Prepared =
    | { readonly ok: true; readonly ref: ImageRef }
    | { readonly ok: false; readonly error: string };

export interface PrepareOptions {
    readonly dir: string;
    readonly source?: string;
    readonly tag?: number;
}

interface Encoded {
    readonly bytes: Uint8Array;
    readonly mediaType: ImageMediaType;
    readonly width: number;
    readonly height: number;
    readonly originalWidth: number;
    readonly originalHeight: number;
}

const scaled = (w: number, h: number, edge: number): { w: number; h: number } => {
    const s = Math.min(1, edge / Math.max(w, h));
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
};

const encode = async (img: BunImage, jpeg: boolean): Promise<Uint8Array> =>
    jpeg ? img.jpeg({ quality: 80 }).bytes() : img.png().bytes();

// Untouched bytes when the image is already a format the API takes and within
// both limits. Otherwise it is scaled to the edge cap (and a format the API does
// not take — BMP, TIFF, HEIC, AVIF — becomes PNG); one still too large for the
// byte cap goes to JPEG and shrinks until it fits.
const fit = async (bytes: Uint8Array): Promise<Encoded | string> => {
    const Image = bunImage();
    if (!Image) return "this build of Ye has no image support (needs Bun 1.4+)";
    let meta;
    try {
        meta = await new Image(bytes).metadata();
    } catch {
        return "not an image Ye can read (PNG, JPEG, GIF, WebP, BMP, TIFF, HEIC or AVIF)";
    }
    const original = { originalWidth: meta.width, originalHeight: meta.height };
    const native = SENDABLE[meta.format];
    const tooBig = Math.max(meta.width, meta.height) > MAX_IMAGE_EDGE;
    if (native && !tooBig && bytes.length <= MAX_IMAGE_BYTES) {
        return { bytes, mediaType: native, width: meta.width, height: meta.height, ...original };
    }
    let edge = MAX_IMAGE_EDGE;
    let jpeg = native === "image/jpeg";
    for (let attempt = 0; attempt < 6; attempt += 1) {
        const { w, h } = scaled(meta.width, meta.height, edge);
        const out = await encode(new Image(bytes).resize(w, h), jpeg);
        if (out.length <= MAX_IMAGE_BYTES) {
            const mediaType = jpeg ? "image/jpeg" : "image/png";
            return { bytes: out, mediaType, width: w, height: h, ...original };
        }
        if (jpeg) edge = Math.round(edge * 0.75);
        jpeg = true;
    }
    return "image is too large to send even after shrinking it";
};

export const prepareImage = async (bytes: Uint8Array, opts: PrepareOptions): Promise<Prepared> => {
    if (bytes.length === 0) return { ok: false, error: "image file is empty" };
    const fitted = await fit(bytes);
    if (typeof fitted === "string") return { ok: false, error: fitted };
    const hash = new Bun.CryptoHasher("sha256").update(fitted.bytes).digest("hex").slice(0, 20);
    const path = join(opts.dir, `${hash}.${EXTENSION[fitted.mediaType]}`);
    await mkdir(opts.dir, { recursive: true });
    await writeFile(path, fitted.bytes);
    return {
        ok: true,
        ref: {
            path,
            mediaType: fitted.mediaType,
            width: fitted.width,
            height: fitted.height,
            originalWidth: fitted.originalWidth,
            originalHeight: fitted.originalHeight,
            ...(opts.source !== undefined ? { source: opts.source } : {}),
            ...(opts.tag !== undefined ? { tag: opts.tag } : {}),
        },
    };
};

export const prepareImageFile = async (path: string, opts: PrepareOptions): Promise<Prepared> => {
    let bytes: Uint8Array;
    try {
        bytes = await Bun.file(path).bytes();
    } catch {
        return { ok: false, error: `cannot read ${path}` };
    }
    return prepareImage(bytes, { ...opts, source: opts.source ?? path });
};

// The clipboard holds image data only after a screenshot to the clipboard; a
// copied file is a path the terminal pastes, handled by the paste parser.
export const prepareClipboardImage = async (opts: PrepareOptions): Promise<Prepared> => {
    const Image = bunImage();
    if (!Image)
        return { ok: false, error: "this build of Ye has no image support (needs Bun 1.4+)" };
    const img = Image.fromClipboard();
    if (!img) return { ok: false, error: "no image on the clipboard" };
    return prepareImage(await img.png().bytes(), opts);
};
