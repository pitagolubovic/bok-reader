export function calculatePageOfElement(element: HTMLElement) {
    const book = document.getElementById("bok-main-element");
    if (!book?.contains(element)) throw new Error("Target outside the book");
    const viewport = book.getBoundingClientRect();
    // offsetLeft can be relative to a positioned chapter. Use the first
    // fragment in book coordinates, including any scroll already in progress.
    const first = element.getClientRects()[0];
    if (!first || viewport.width <= 0) throw new Error("Book target has no layout");
    return Math.floor((first.left - viewport.left + book.scrollLeft + 0.5) / viewport.width);
}
