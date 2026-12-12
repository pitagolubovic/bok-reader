import { expect, test } from "bun:test";
import { resolvePage, spreadForProgress } from "../src/components/BokReader/navigation";
import { calculatePageOfElement } from "../src/helpful_functions/calculatePageOfElement";
import { paperFold } from "../src/components/BokReader/paperTurn";

test("a reflow after a chapter jump restores the last requested spread", () => {
    let position = resolvePage(93, 100)!;
    position = resolvePage(3, 100)!;
    for (let i = 0; i < 4; i++) position = resolvePage(position.index + 1, 100)!;
    expect(spreadForProgress(position.progress, 100)).toBe(7);
    expect(spreadForProgress(position.progress, 200)).toBe(14);
    expect(resolvePage(-1, 100)?.index).toBe(0);
    expect(resolvePage(100, 100)?.index).toBe(99);
    expect(resolvePage(1, 0)).toBeNull();
});

test("chapter inside a positioned wrapper uses its first book fragment", () => {
    const book = {
        contains: () => true,
        scrollLeft: 4000,
        getBoundingClientRect: () => ({ left: 20, width: 400 })
    };
    const target = { offsetLeft: 0, getClientRects: () => [{ left: -2760 }] };
    const original = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => book } });
    try {
        expect(calculatePageOfElement(target as unknown as HTMLElement)).toBe(3);
    } finally {
        if (original) Object.defineProperty(globalThis, "document", original);
        else Reflect.deleteProperty(globalThis, "document");
    }
});

test("the lower corner lifts first and the fold clears the page in either direction", () => {
    for (const [width, height] of [[390, 740], [900, 500]]) {
        const edges = (t: number, forward: boolean) => {
            const { front } = paperFold(t, width, height, forward);
            const [, top, bottom] = front.slice(8).split(",").map(value => parseFloat(value));
            return { top, bottom };
        };
        expect(edges(0, true)).toEqual({ top: width, bottom: width });
        expect(edges(1, true)).toEqual({ top: 0, bottom: 0 });
        let lastBottom = width;
        for (let i = 1; i <= 24; i++) {
            const { top, bottom } = edges(i / 24, true);
            const reverse = edges(i / 24, false);
            expect(reverse.top + top).toBeCloseTo(width);
            expect(reverse.bottom + bottom).toBeCloseTo(width);
            expect(bottom).toBeLessThan(lastBottom);
            if (i < 24) expect(bottom).toBeLessThan(top);
            lastBottom = bottom;
        }
    }
});

test("the crease lighting fades away at both ends of the turn", () => {
    for (const t of [0, 0.5, 1]) {
        const frame = paperFold(t, 390, 740, true);
        expect(frame.light.opacity).toBeCloseTo(t === 0.5 ? 1 : 0);
        expect(frame.shadow.opacity).toBe(frame.light.opacity);
    }
});
