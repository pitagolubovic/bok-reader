export const DEFAULT_PAGE_TURN_ANIMATION = "scroll";

export const PAGE_TURN_ANIMATION_OPTIONS = [
    { label: "Classic bounce", value: "scroll" },
    { label: "Paper fold", value: "paper" },
    { label: "3D cube", value: "three-d" },
    { label: "None", value: "none" }
] as const;

export type PageTurnAnimation = (typeof PAGE_TURN_ANIMATION_OPTIONS)[number]["value"];

export function isPageTurnAnimation(value: unknown): value is PageTurnAnimation {
    return PAGE_TURN_ANIMATION_OPTIONS.some((option) => option.value === value);
}

export const PAPER_FOLD_DURATION_MS = 580;

// Reflect the lifted part of the sheet about x + slope*y = top.
// The crease starts at the bottom corner and straightens as the page settles.
export function paperFold(progress: number, width: number, height: number, forward: boolean) {
    const t = progress * progress * (3 - 2 * progress);
    const lift = Math.sin(Math.PI * t);
    const direction = forward ? 1 : -1;
    const center = width * (forward ? 1 - t : t);
    const tilt = direction * lift * Math.min(width * 0.16, height * 0.12);
    const top = center + tilt;
    const bottom = center - tilt;
    const slope = (top - bottom) / height;
    const k = 2 / (1 + slope * slope);
    const near = forward ? 0 : width;
    const far = width - near;
    const clip = (edge: number) =>
        `polygon(${edge}px 0, ${top}px 0, ${bottom}px 100%, ${edge}px 100%)`;
    return {
        front: clip(near),
        back: clip(far),
        reflection: `matrix(${1-k}, ${-k*slope}, ${-k*slope}, ${k-1}, ${k*top}, ${k*top*slope})`,
        crease: `translateX(${top}px) rotate(${Math.atan(slope)}rad) scaleX(${direction}) translateY(-15%)`,
        lift
    };
}
