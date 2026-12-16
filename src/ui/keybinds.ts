import type { PermissionMode } from "../config/index.ts";
import { theme } from "./theme.ts";

export const MODE_CYCLE: readonly PermissionMode[] = ["NORMAL", "AUTO", "PLAN"];

export const cycleMode = (current: PermissionMode): PermissionMode => {
    const i = MODE_CYCLE.indexOf(current);
    const next = MODE_CYCLE[(i + 1) % MODE_CYCLE.length];
    return next ?? "NORMAL";
};

export const modeColor = (mode: PermissionMode): string | undefined => {
    switch (mode) {
        case "AUTO":
            return theme.modeAuto;
        case "PLAN":
            return theme.modePlan;
        case "NORMAL":
            return theme.modeNormal;
    }
};
