// The bend travels in from the lower corner. Only the back of the
// sheet rotates. The front stays pixel-aligned throughout the turn.
export function paperFold(t: number, width: number, height: number, forward: boolean) {
    const direction = forward ? 1 : -1;
    const half = height / 2;
    // Pick up the lower corner first, then let the top edge catch up.
    const distance = width * (1 - t) ** 2 * (1 + 1.35 * t);
    const lift = Math.sin(Math.PI * t);
    const tilt = Math.sin(Math.PI * Math.pow(t, 0.78)) * (1 - t) * Math.min(0.58 * width, 0.42 * height);
    const angle = Math.atan(tilt / half);
    const x = forward ? distance : width - distance;
    const edge = forward ? 0 : width;
    // Foreshorten the lifted part and broaden the highlight as it rises.
    const spread = 0.25 + 0.75 * lift;
    const opacity = Math.min(1, 5 * lift);
    const projection = 1 - 0.32 * lift;
    return {
        pivot: `translate(${x}px, ${half}px) scaleX(${direction}) rotate(${angle}rad)`,
        front: `polygon(${edge}px 0, ${x + direction * tilt}px 0, ${x - direction * tilt}px 100%, ${edge}px 100%)`,
        back: `scaleX(${-projection}) rotate(${-angle}rad) translate(${-distance}px, ${-half}px)`,
        // Undo the back transform inside the sheet so the highlight stays
        // parallel to the crease and is clipped at the free corner.
        light: {
            transform: `translate(${distance}px, ${half}px) rotate(${angle}rad) scaleX(${spread / projection})`,
            opacity
        },
        shadow: { transform: `scaleX(${spread})`, opacity }
    };
}

function layer(className: string) {
    const element = document.createElement("div");
    element.className = className;
    return element;
}

export function buildPaperSheet(clone: HTMLDivElement, width: number, height: number) {
    const root = layer("paper-sheet");
    const pivot = layer("paper-pivot");
    const clip = layer("paper-clip");
    const front = layer("paper-front");
    const back = layer("paper-back");
    const light = layer("paper-light");
    const shadow = layer("paper-shadow");
    // Clip the reverse side at the bend, in its own coordinate system.
    const reach = Math.ceil(Math.hypot(width, height / 2)) + 1;
    clip.style.cssText = `width:${reach}px;height:${2 * reach}px;top:${-reach}px`;
    front.style.width = back.style.width = `${width}px`;
    front.style.height = back.style.height = `${height}px`;
    const radius = Math.min(width * 0.17, 110);
    light.style.cssText = shadow.style.cssText = `width:${radius}px;top:${-reach}px;height:${2 * reach}px`;
    front.append(clone);
    back.append(light);
    clip.append(back);
    pivot.append(clip, shadow);
    root.append(front, pivot);

    // Interpolate matching transform lists on the compositor. Sample the
    // path once per layout, including both directions for rapid reversals.
    function path(forward: boolean) {
        const frames = Array.from({ length: 25 }, (_, i) => paperFold(i / 24, width, height, forward));
        return [
            [pivot, frames.map(f => ({ transform: f.pivot }))],
            [front, frames.map(f => ({ clipPath: f.front }))],
            [back, frames.map(f => ({ transform: f.back }))],
            [light, frames.map(f => f.light)],
            [shadow, frames.map(f => f.shadow)]
        ] as const;
    }
    const next = path(true);
    const previous = path(false);
    return {
        root,
        prime: (position: number) => { clone.scrollLeft = position; },
        play(from: number, to: number) {
            clone.scrollLeft = from;
            return (to > from ? next : previous).map(([element, frames]) =>
                element.animate(frames, { duration: 410, fill: "both" })
            );
        }
    };
}
