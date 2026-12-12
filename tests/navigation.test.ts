import { expect, test } from "bun:test";
import { resolvePage, spreadForProgress } from "../src/components/BokReader/navigation";
import { calculatePageOfElement } from "../src/helpful_functions/calculatePageOfElement";
import { paperFold } from "../src/components/BokReader/pageTurnAnimations";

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

test("the fold mirrors both directions and leaves the crease fixed", () => {
    for (const forward of [true, false]) {
        const frame = paperFold(0.5, 400, 800, forward);
        const [a,b,c,d,e,f] = frame.reflection.slice(7,-1).split(",").map(Number);
        expect(a*d-b*c).toBeCloseTo(-1);
        expect(a*200+c*400+e).toBeCloseTo(200);
        expect(b*200+d*400+f).toBeCloseTo(400);
        expect(paperFold(0, 400, 800, forward).lift).toBe(0);
        expect(paperFold(1, 400, 800, forward).lift).toBeCloseTo(0);
    }
});
