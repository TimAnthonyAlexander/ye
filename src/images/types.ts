export type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

// An image the model is shown. `path` is Ye's own stored copy, content-addressed,
// so it is what a provider reads at request time and it never changes under a
// resumed session: a pasted macOS screenshot lives in a TemporaryItems folder
// that is gone within seconds.
export interface ImageRef {
    readonly path: string;
    readonly mediaType: ImageMediaType;
    readonly width: number;
    readonly height: number;
    readonly originalWidth: number;
    readonly originalHeight: number;
    // The file it came from, when it came from one. Absent for a clipboard image.
    readonly source?: string;
    // N of the `[Image #N]` tag the user's prompt carries.
    readonly tag?: number;
}

// What Read returns for an image file. The text half is what every tool line,
// transcript and non-vision provider works with; the image rides alongside.
export interface ImageToolValue {
    readonly kind: "image";
    readonly text: string;
    readonly image: ImageRef;
}

export const isImageRef = (v: unknown): v is ImageRef => {
    if (typeof v !== "object" || v === null) return false;
    const r = v as Record<string, unknown>;
    return (
        typeof r["path"] === "string" &&
        typeof r["mediaType"] === "string" &&
        typeof r["width"] === "number" &&
        typeof r["height"] === "number"
    );
};

export const isImageToolValue = (v: unknown): v is ImageToolValue => {
    if (typeof v !== "object" || v === null) return false;
    const r = v as Record<string, unknown>;
    return r["kind"] === "image" && typeof r["text"] === "string" && isImageRef(r["image"]);
};
