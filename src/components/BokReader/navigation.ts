// Progress describes the requested spread, even while its animation is in flight.
export function spreadForProgress(progress: number, count: number) {
    return Math.max(0, Math.min(count - 1, Math.round(progress * count)));
}

export function resolvePage(page: number, count: number) {
    if (count <= 0 || !Number.isFinite(page)) return null;
    const index = Math.max(0, Math.min(count - 1, Math.round(page)));
    return { index, progress: index / count };
}
