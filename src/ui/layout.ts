import type { DOMElement } from "ink";

export interface Cell {
    readonly x: number;
    readonly y: number;
}

// Where an element sits in Ink's output, from the layout of the last frame:
// Yoga gives each node its offset within its parent, so the sum up to the root
// is the element's column and row. Null before the element was laid out.
export const screenPosition = (element: DOMElement | null): Cell | null => {
    if (element?.yogaNode === undefined) return null;
    let x = 0;
    let y = 0;
    for (let node: DOMElement | undefined = element; node !== undefined; node = node.parentNode) {
        if (node.yogaNode === undefined) return null;
        x += node.yogaNode.getComputedLeft();
        y += node.yogaNode.getComputedTop();
    }
    return { x: Math.round(x), y: Math.round(y) };
};

export const sameCell = (a: Cell | null, b: Cell | null): boolean =>
    a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y);
