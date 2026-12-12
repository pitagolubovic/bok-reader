import React, {
    useState,
    useRef,
    useEffect,
    useLayoutEffect,
    Dispatch,
    SetStateAction,
    useCallback,
    useImperativeHandle,
    forwardRef,
    memo
} from "react";
import usePage from "../hooks/usePage";
import { resolvePage, spreadForProgress } from "./BokReader/navigation";
import useNavigation from "../hooks/useNavigation";
import PageNumber from "./PageNumber/PageNumber";
import { calculatePageOfElement } from "../helpful_functions/calculatePageOfElement";
import Toast from "./Toast/Toast";
import { paperFold, PAPER_FOLD_DURATION_MS, type PageTurnAnimation } from "./BokReader/pageTurnAnimations";

export interface BookHandle {
    goToPage: (page: number) => void;
    findAndJumpToHref: (href: string) => void;
    setProgress: (progress: number) => void;
    getProgress: () => number;
}

export type HighlightColor = "yellow" | "red" | "blue" | "purple";

export type Highlight = {
    id: string;
    chapterId: string;
    start: number;
    end: number;
    color: HighlightColor;
    text?: string;
    note?: string;
};

type VerticalPlacement = "above" | "below";

type HighlightMenuPosition = {
    left: number;
    anchorLeft: number;
    top: number;
    anchorTop: number;
    anchorBottom: number;
    placement: VerticalPlacement;
};

type HighlightActionMenuPosition = HighlightMenuPosition & {
    id: string;
};

const MENU_VERTICAL_GAP = 12;
const MENU_HORIZONTAL_GAP = 12;
const SELECTION_MENU_ESTIMATED_HEIGHT = 44;
const ACTION_MENU_ESTIMATED_HEIGHT = 94;
const SELECTION_MENU_ESTIMATED_WIDTH = 135;
const ACTION_MENU_ESTIMATED_WIDTH = 240;
const PAGE_TURN_ANIMATION_DURATION_MS = 340;
// easeInOutCubic, as a CSS timing function so the browser can run the cube
// turn on the compositor instead of the main thread.
const CUBE_TURN_EASING = "cubic-bezier(0.65, 0, 0.35, 1)";
// A tap during a turn speeds that turn up and then chains the next one,
// which also runs faster, so rapid taps keep up without snapping.
const CUBE_TURN_RUSH_RATE = 2.5;
const CUBE_TURN_CHAINED_RATE = 1.6;

const getMenuTopPosition = ({
    anchorTop,
    anchorBottom,
    containerHeight,
    menuHeight
}: {
    anchorTop: number;
    anchorBottom: number;
    containerHeight: number;
    menuHeight: number;
}): { top: number; placement: VerticalPlacement } => {
    if (anchorTop - MENU_VERTICAL_GAP >= menuHeight) {
        return {
            top: Math.max(MENU_VERTICAL_GAP, anchorTop - menuHeight - MENU_VERTICAL_GAP),
            placement: "above"
        };
    }

    const maxTop = Math.max(MENU_VERTICAL_GAP, containerHeight - menuHeight - MENU_VERTICAL_GAP);
    return {
        top: Math.min(maxTop, anchorBottom + MENU_VERTICAL_GAP),
        placement: "below"
    };
};

const getMenuLeftPosition = ({
    anchorLeft,
    containerWidth,
    menuWidth
}: {
    anchorLeft: number;
    containerWidth: number;
    menuWidth: number;
}): number => {
    const minLeft = menuWidth / 2 + MENU_HORIZONTAL_GAP;
    const maxLeft = Math.max(minLeft, containerWidth - menuWidth / 2 - MENU_HORIZONTAL_GAP);
    return Math.max(minLeft, Math.min(maxLeft, anchorLeft));
};

type BookLayoutStyle = Record<`--${string}`, string> & { maxHeight: string };

// Only the values that differ are written: an unchanged write can still make
// the browser lay out the whole book again.
const applyBookLayoutStyle = (element: HTMLElement, layoutStyle: BookLayoutStyle) => {
    for (const [name, value] of Object.entries(layoutStyle)) {
        if (name === "maxHeight") {
            if (element.style.maxHeight !== value) element.style.maxHeight = value;
        } else if (element.style.getPropertyValue(name) !== value) {
            element.style.setProperty(name, value);
        }
    }
};

const BOOK_FONT_LOAD_TIMEOUT_MS = 3000;

// Loads the faces the book's text will be set in. Laying the book out before
// they arrive means laying it out again, for every element, once they do.
const loadBookFonts = (bookElement: HTMLElement): Promise<void> => {
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (!fonts?.load) return Promise.resolve();
    // The resolved stack, with the reader's fallbacks after the chosen font
    const family = getComputedStyle(bookElement).fontFamily;
    if (!family) return Promise.resolve();
    const faces = ["", "italic ", "bold ", "italic bold "].map((variant) => (
        fonts.load(`${variant}16px ${family}`).catch(() => [])
    ));
    return Promise.race([
        Promise.all(faces).then(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, BOOK_FONT_LOAD_TIMEOUT_MS))
    ]);
};

const BookContent = memo(
    ({
        content,
        contentLanguage,
        layoutStyle,
        bookRef
    }: {
        content: string;
        contentLanguage: string;
        // Applied with the content, so the book's first layout already uses
        // the reader's settings. Later changes are applied by Book itself.
        layoutStyle: BookLayoutStyle;
        bookRef: React.RefObject<HTMLDivElement>;
    }) => (
        <div
            ref={bookRef}
            dangerouslySetInnerHTML={{ __html: content }}
            className="book-page"
            id="bok-main-element"
            lang={contentLanguage || undefined}
            style={layoutStyle as React.CSSProperties}
        ></div>
    ),
    (prev, next) => prev.content === next.content && prev.contentLanguage === next.contentLanguage,
);

interface PageProps {
    content: string;
    contentLanguage: string;
    title: string;
    bookId: string;
    setIsLoading: Dispatch<SetStateAction<boolean>>;
    fontSize: number;
    lineHeight: number;
    topPadding: number;
    fontFamily: string;
    pageTurnAnimation: PageTurnAnimation;
    sidePadding: number;
    showTutorial: boolean;
    isOptionMenuVisible: boolean;
    containerElementRef: React.RefObject<HTMLDivElement | null>;
    onPageChange?: (page: number) => void;
    onPageCountChange?: (count: number) => void;
    onProgressChange?: (progress: number) => void;
    highlights: Highlight[];
    onAddHighlight: (highlight: Highlight) => void;
    onRemoveHighlight: (id: string) => void;
    onUpdateHighlightColor: (id: string, color: HighlightColor) => void;
    onRequestHighlightNote: (id: string) => void;
    isHighlightNoteModalVisible: boolean;
}

const easeOutBack = (x: number): number => {
    const c1 = 0.7;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};

const prefersReducedMotion = (): boolean => {
    return typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
};

const getScrollSnapScale = (): number => {
    if (typeof window === "undefined") return 1;
    const devicePixelRatio = window.devicePixelRatio || 1;
    return Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
};

const snapScrollPosition = (value: number, snapScale: number): number => {
    return Math.round(value * snapScale) / snapScale;
};

const resetPageTurnEffect = (scrollContainer: HTMLElement) => {
    scrollContainer.style.removeProperty("will-change");
};

const clearPageTurnOverlay = (overlayElement: HTMLElement | null) => {
    if (!overlayElement) return;
    overlayElement.classList.remove("page-turn-overlay--active");
    overlayElement.classList.remove("page-turn-overlay--primed");
    overlayElement.classList.remove("page-turn-overlay--paper");
    overlayElement.replaceChildren();
};

const requestIdleTask = (callback: () => void): number => {
    if (typeof window === "undefined") return 0;
    const idleWindow = window as Window & {
        requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
    };
    if (typeof idleWindow.requestIdleCallback === "function") {
        return idleWindow.requestIdleCallback(callback, { timeout: 1500 });
    }
    return window.setTimeout(callback, 120);
};

const cancelIdleTask = (handle: number) => {
    if (typeof window === "undefined") return;
    const idleWindow = window as Window & {
        cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof idleWindow.cancelIdleCallback === "function") {
        idleWindow.cancelIdleCallback(handle);
        return;
    }
    window.clearTimeout(handle);
};

const removeDuplicateIds = (element: HTMLElement) => {
    element.removeAttribute("id");
};

const createPageTurnFace = (source: HTMLDivElement): { face: HTMLDivElement; clone: HTMLDivElement } => {
    const face = document.createElement("div");
    face.className = "page-turn-face";

    const clone = source.cloneNode(true) as HTMLDivElement;
    removeDuplicateIds(clone);
    clone.classList.add("book-page--page-turn-clone");
    clone.style.position = "absolute";
    clone.style.inset = "0";
    clone.style.width = "100%";
    clone.style.height = "100%";
    clone.style.maxHeight = `${source.clientHeight}px`;
    clone.style.pointerEvents = "none";
    clone.style.userSelect = "none";
    clone.style.webkitUserSelect = "none";
    clone.setAttribute("aria-hidden", "true");

    face.appendChild(clone);
    return { face, clone };
};

type PageTurnFaces = {
    cube: HTMLDivElement;
    outgoingFace: HTMLDivElement;
    incomingFace: HTMLDivElement;
    outgoingClone: HTMLDivElement;
    incomingClone: HTMLDivElement;
    depth: number;
    height: number;
};

const buildPageTurnFaces = (source: HTMLDivElement, depth: number): PageTurnFaces => {
    const cube = document.createElement("div");
    cube.className = "page-turn-cube";

    const { face: outgoingFace, clone: outgoingClone } = createPageTurnFace(source);
    const { face: incomingFace, clone: incomingClone } = createPageTurnFace(source);

    outgoingFace.style.transform = `rotateY(0deg) translateZ(${depth}px)`;
    cube.style.transform = `translateZ(${-depth}px) rotateY(0deg)`;
    cube.append(outgoingFace, incomingFace);

    return {
        cube,
        outgoingFace,
        incomingFace,
        outgoingClone,
        incomingClone,
        depth,
        height: source.clientHeight
    };
};

// After a turn the incoming face already shows the current page, so it
// becomes the outgoing face of the next turn and doesn't need repainting.
const swapPageTurnFaceRoles = (faces: PageTurnFaces) => {
    [faces.outgoingFace, faces.incomingFace] = [faces.incomingFace, faces.outgoingFace];
    [faces.outgoingClone, faces.incomingClone] = [faces.incomingClone, faces.outgoingClone];
};

type CubeTurn = {
    animation: Animation;
    target: number;
};

// 3. Use forwardRef
const Book = forwardRef<BookHandle, PageProps>(({
    content,
    contentLanguage,
    title,
    bookId,
    setIsLoading,
    fontSize,
    lineHeight,
    topPadding,
    sidePadding,
    fontFamily,
    pageTurnAnimation,
    isOptionMenuVisible,
    containerElementRef,
    showTutorial,
    onPageChange,
    onPageCountChange,
    onProgressChange,
    highlights,
    onAddHighlight,
    onRemoveHighlight,
    onUpdateHighlightColor,
    onRequestHighlightNote,
    isHighlightNoteModalVisible
}, ref) => {
    const bookRef = useRef<HTMLDivElement>(null);
    const pageTurnOverlayRef = useRef<HTMLDivElement>(null);
    const initialLoadDoneRef = useRef(false);
    const selectionRangeRef = useRef<Range | null>(null);
    const selectionMenuTimestampRef = useRef<number>(0);
    const suppressSelectionClearUntilRef = useRef(0);
    const ignoreDocumentClickUntilRef = useRef(0);
    const selectionMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const highlightMenuRef = useRef<HTMLDivElement>(null);
    const highlightActionMenuRef = useRef<HTMLDivElement>(null);
    const [highlightMenuPosition, setHighlightMenuPosition] = useState<HighlightMenuPosition | null>(null);
    const [highlightActionMenu, setHighlightActionMenu] = useState<HighlightActionMenuPosition | null>(null);
    const [isCopyToastVisible, setIsCopyToastVisible] = useState(false);
    const copyToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [pageWidth, pageHeight, noOfPages] = usePage(containerElementRef);
    // The book's HTML goes in only once the page size is known. Measuring the
    // container with the book already inside would lay the whole book out,
    // and then again once the settings below are applied.
    const hasPageSize = pageWidth > 0 && pageHeight > 0;
    const [bookFontsLoaded, setBookFontsLoaded] = useState(false);
    const renderedContent = hasPageSize && bookFontsLoaded ? content : "";
    const layoutStyle: BookLayoutStyle = {
        "--side-padding": `${sidePadding}px`,
        "--top-padding": `${topPadding}px`,
        "--font-size": `${fontSize}em`,
        "--line-height": String(lineHeight),
        "--font-family": fontFamily,
        "--computed-width": `${pageWidth}px`,
        maxHeight: `${pageHeight}px`
    };

    useLayoutEffect(() => {
        const bookElement = bookRef.current;
        if (bookFontsLoaded || !hasPageSize || !bookElement) return;
        let cancelled = false;
        void loadBookFonts(bookElement).then(() => {
            if (!cancelled) setBookFontsLoaded(true);
        });
        return () => {
            cancelled = true;
        };
    }, [bookFontsLoaded, hasPageSize]);
    const [percentRead, setPercentRead] = useState(0);
    const [currentPage, setCurrentPage] = useState(1);
    // Mirrors currentPage so rapid page turns don't read a stale value
    // between renders.
    const currentPageRef = useRef(1);
    const [pageCount, setPageCount] = useState(0);
    const skipProgressPersistRef = useRef(false);
    const progressStorageKey = bookId ? `bok_progress_${bookId}` : "";
    const legacyProgressStorageKey = title && title !== "Loading..."
        ? `bok_progress_${title}`
        : "";

    const percentReadRef = useRef(percentRead);
    const animationRef = useRef<number | null>(null);
    const cubeTurnRef = useRef<CubeTurn | null>(null);
    const queuedCubeTurnTargetRef = useRef<number | null>(null);
    const primedFacesRef = useRef<PageTurnFaces | null>(null);
    const primeIdleHandleRef = useRef<number | null>(null);
    const primeQueuedRef = useRef(false);
    const layoutReadyRef = useRef(false);

    const updateCurrentPage = useCallback((page: number) => {
        currentPageRef.current = page;
        setCurrentPage(page);
    }, []);

    const clearPrimedPageTurnFaces = useCallback(() => {
        primedFacesRef.current = null;
        clearPageTurnOverlay(pageTurnOverlayRef.current);
    }, []);

    // Stops an in-flight cube turn. The real page is already at the turn's
    // target, so hiding the overlay leaves the reader in its final state.
    const cancelCubeTurn = useCallback(() => {
        queuedCubeTurnTargetRef.current = null;
        const turn = cubeTurnRef.current;
        if (!turn) return;
        cubeTurnRef.current = null;
        turn.animation.onfinish = null;
        turn.animation.cancel();

        const overlayElement = pageTurnOverlayRef.current;
        if (!overlayElement) return;
        overlayElement.classList.remove("page-turn-overlay--active");
        if (primedFacesRef.current) {
            overlayElement.classList.add("page-turn-overlay--primed");
        }
    }, []);

    // Deep-cloning the whole book and laying out two full copies of it is the
    // expensive part of the cube turn, and it scales with book length. Do it
    // once while idle and reuse the faces for every page turn, so a turn only
    // has to set scrollLeft on already-rendered clones and animate a
    // composited transform.
    const primePageTurnFaces = useCallback(() => {
        primeIdleHandleRef.current = null;

        if ((pageTurnAnimation !== "three-d" && pageTurnAnimation !== "paper") || prefersReducedMotion()) return;
        if (!layoutReadyRef.current || pageWidth <= 0) return;

        if (animationRef.current || cubeTurnRef.current) {
            // Never clobber an in-flight page turn; rebuild once it finishes.
            primeQueuedRef.current = true;
            return;
        }
        primeQueuedRef.current = false;

        const scrollContainer = bookRef.current;
        const overlayElement = pageTurnOverlayRef.current;
        const containerRect = containerElementRef.current?.getBoundingClientRect()
            ?? scrollContainer?.getBoundingClientRect();
        if (!scrollContainer || !overlayElement || !containerRect) return;
        if (containerRect.width <= 0 || containerRect.height <= 0) return;

        const faces = buildPageTurnFaces(scrollContainer, containerRect.width / 2);

        // Pre-scroll the faces to the most likely next turn so the first
        // animated frame usually has nothing new to paint.
        const spreadWidth = pageWidth * noOfPages;
        faces.outgoingClone.scrollLeft = scrollContainer.scrollLeft;
        faces.incomingClone.scrollLeft = spreadWidth > 0
            ? scrollContainer.scrollLeft + spreadWidth
            : scrollContainer.scrollLeft;

        overlayElement.replaceChildren(faces.cube);
        overlayElement.classList.add("page-turn-overlay--primed");

        // Force the clones' layout to happen now, while idle, instead of on
        // the critical path of the next page turn.
        void faces.outgoingClone.scrollWidth;
        void faces.incomingClone.scrollWidth;

        primedFacesRef.current = faces;
    }, [containerElementRef, noOfPages, pageTurnAnimation, pageWidth]);

    const schedulePageTurnPrime = useCallback(() => {
        if (primeIdleHandleRef.current !== null) {
            cancelIdleTask(primeIdleHandleRef.current);
            primeIdleHandleRef.current = null;
        }
        if ((pageTurnAnimation !== "three-d" && pageTurnAnimation !== "paper")) return;
        primeIdleHandleRef.current = requestIdleTask(primePageTurnFaces);
    }, [pageTurnAnimation, primePageTurnFaces]);

    useEffect(() => {
        const scrollContainer = bookRef.current;
        if (animationRef.current) {
            cancelAnimationFrame(animationRef.current);
            animationRef.current = null;
        }
        cancelCubeTurn();
        if (scrollContainer) {
            resetPageTurnEffect(scrollContainer);
        }
        clearPrimedPageTurnFaces();
        schedulePageTurnPrime();
    }, [pageTurnAnimation, cancelCubeTurn, clearPrimedPageTurnFaces, schedulePageTurnPrime]);

    useEffect(() => {
        // The copies of the book in the overlay stay rendered between turns;
        // inert keeps them out of find-in-page and focus.
        if (pageTurnOverlayRef.current) pageTurnOverlayRef.current.inert = true;
    }, []);

    useEffect(() => {
        if (onPageCountChange) onPageCountChange(pageCount);
    }, [pageCount, onPageCountChange]);

    useEffect(() => {
        if (onPageChange) onPageChange(currentPage);
    }, [currentPage, onPageChange]);


    useEffect(() => {
        if (!progressStorageKey) return;
        let restoredProgress = 0;

        try {
            const stored = localStorage.getItem(progressStorageKey);
            if (stored !== null) {
                const parsed = JSON.parse(stored);
                if (typeof parsed === "number" && Number.isFinite(parsed)) {
                    restoredProgress = Math.max(0, Math.min(1, parsed));
                }
            } else if (legacyProgressStorageKey) {
                const legacyStored = localStorage.getItem(legacyProgressStorageKey);
                if (legacyStored !== null) {
                    const parsedLegacy = JSON.parse(legacyStored);
                    if (typeof parsedLegacy === "number" && Number.isFinite(parsedLegacy)) {
                        restoredProgress = Math.max(0, Math.min(1, parsedLegacy));
                        localStorage.setItem(progressStorageKey, JSON.stringify(restoredProgress));
                    }
                }
            }
        } catch (error) {
            console.warn(`Error restoring progress for "${progressStorageKey}":`, error);
        }

        skipProgressPersistRef.current = true;
        percentReadRef.current = restoredProgress;
        setPercentRead(restoredProgress);
        const clearSkipTimer = setTimeout(() => {
            skipProgressPersistRef.current = false;
        }, 0);

        return () => clearTimeout(clearSkipTimer);
    }, [legacyProgressStorageKey, progressStorageKey, setPercentRead]);

    useEffect(() => {
        if (!progressStorageKey) return;
        if (skipProgressPersistRef.current) return;

        try {
            localStorage.setItem(progressStorageKey, JSON.stringify(percentRead));
        } catch (error) {
            console.warn(`Error saving progress for "${progressStorageKey}":`, error);
        }
    }, [percentRead, progressStorageKey]);

    useEffect(() => {
        if (onProgressChange) {
            onProgressChange(percentRead);
        }
    }, [onProgressChange, percentRead]);


    // --- ANIMATION & NAVIGATION LOGIC ---

    // Turns the cube from the page at `start` to the page at `target`.
    // Returns false when the turn can't be animated, so the caller can jump.
    const runPaperTurn = useCallback((source: HTMLDivElement, from: number, to: number) => {
        const overlay = pageTurnOverlayRef.current;
        const width = source.clientWidth;
        const height = source.clientHeight;
        if (!overlay || !width || !height) {
            source.scrollLeft = to;
            return;
        }
        let faces = primedFacesRef.current;
        if (!faces || faces.depth !== width / 2 || faces.height !== height) {
            faces = buildPageTurnFaces(source, width / 2);
            primedFacesRef.current = faces;
            overlay.replaceChildren(faces.cube);
        }
        const { cube, outgoingFace, incomingFace, outgoingClone, incomingClone } = faces;
        cube.classList.add("paper-sheet");
        cube.style.transform = outgoingFace.style.transform = "none";
        const crease = cube.querySelector<HTMLElement>(".paper-crease") ?? document.createElement("div");
        crease.className = "paper-crease";
        if (!crease.parentNode) cube.append(crease);
        overlay.classList.add("page-turn-overlay--active", "page-turn-overlay--paper");
        outgoingClone.scrollLeft = incomingClone.scrollLeft = from;
        source.scrollLeft = to;

        const start = performance.now();
        const draw = (now: number) => {
            const progress = Math.max(0, (now - start) / PAPER_FOLD_DURATION_MS);
            if (progress >= 1) {
                animationRef.current = null;
                overlay.classList.remove("page-turn-overlay--active");
                overlay.classList.add("page-turn-overlay--primed");
                if (primeQueuedRef.current) schedulePageTurnPrime();
                return;
            }
            const fold = paperFold(progress, width, height, to > from);
            outgoingFace.style.clipPath = fold.front;
            incomingFace.style.clipPath = fold.back;
            incomingFace.style.transform = fold.reflection;
            crease.style.transform = fold.crease;
            crease.style.opacity = String(Math.min(1, fold.lift * 4));
            animationRef.current = requestAnimationFrame(draw);
        };
        draw(start);
    }, [schedulePageTurnPrime]);

    const runCubeTurn = useCallback((start: number, target: number): boolean => {
        const scrollContainer = bookRef.current;
        const overlayElement = pageTurnOverlayRef.current;
        if (!scrollContainer || !overlayElement) return false;

        const containerRect = containerElementRef.current?.getBoundingClientRect() ?? scrollContainer.getBoundingClientRect();
        if (containerRect.width <= 0 || containerRect.height <= 0) return false;
        const depth = containerRect.width / 2;

        // Reuse the faces primed while idle; fall back to a synchronous
        // build (e.g. the first turn right after load) when unavailable
        // or stale after a resize.
        let faces = primedFacesRef.current;
        if (
            !faces ||
            Math.abs(faces.depth - depth) > 0.5 ||
            Math.abs(faces.height - scrollContainer.clientHeight) > 0.5
        ) {
            faces = buildPageTurnFaces(scrollContainer, depth);
            overlayElement.replaceChildren(faces.cube);
            primedFacesRef.current = faces;
        }
        if (typeof faces.cube.animate !== "function") return false;

        const turnFaces = faces;
        const { cube } = turnFaces;

        const turn = (from: number, to: number, playbackRate: number) => {
            const direction = to >= from ? 1 : -1;
            const { outgoingFace, incomingFace, outgoingClone, incomingClone } = turnFaces;

            outgoingFace.style.transform = `rotateY(0deg) translateZ(${depth}px)`;
            incomingFace.style.transform = `rotateY(${direction * 90}deg) translateZ(${depth}px)`;
            cube.style.transform = `translateZ(${-depth}px) rotateY(0deg)`;

            // The overlay must be laid out before the clones can scroll.
            overlayElement.classList.remove("page-turn-overlay--primed");
            overlayElement.classList.add("page-turn-overlay--active");
            outgoingClone.scrollLeft = from;
            incomingClone.scrollLeft = to;

            // The opaque overlay hides the real page, so move it to the
            // target now. Ending the turn is then just hiding the overlay.
            scrollContainer.scrollLeft = to;

            const animation = cube.animate(
                [
                    { transform: `translateZ(${-depth}px) rotateY(0deg)` },
                    { transform: `translateZ(${-depth}px) rotateY(${-direction * 90}deg)` }
                ],
                {
                    duration: PAGE_TURN_ANIMATION_DURATION_MS,
                    easing: CUBE_TURN_EASING,
                    // Hold the last frame until the overlay is swapped out.
                    fill: "forwards"
                }
            );
            animation.playbackRate = playbackRate;

            const cubeTurn: CubeTurn = { animation, target: to };
            cubeTurnRef.current = cubeTurn;

            animation.onfinish = () => {
                if (cubeTurnRef.current !== cubeTurn) return;
                cubeTurnRef.current = null;
                swapPageTurnFaceRoles(turnFaces);

                const queuedTarget = queuedCubeTurnTargetRef.current;
                queuedCubeTurnTargetRef.current = null;
                if (queuedTarget !== null && Math.abs(queuedTarget - to) >= 1) {
                    // The finished frame and the next turn's first frame look
                    // the same, so chain straight into it with the overlay up.
                    turn(to, queuedTarget, CUBE_TURN_CHAINED_RATE);
                    animation.cancel();
                    return;
                }

                // Keep the faces for the next turn instead of deep-cloning
                // the whole book again on every page change.
                overlayElement.classList.remove("page-turn-overlay--active");
                overlayElement.classList.add("page-turn-overlay--primed");
                animation.cancel();

                if (primeQueuedRef.current) {
                    schedulePageTurnPrime();
                }
            };
        };

        turn(start, target, 1);
        return true;
    }, [containerElementRef, schedulePageTurnPrime]);

    const performScrollAnimation = useCallback((targetPage: number) => {
        const scrollContainer = bookRef.current;
        if (!scrollContainer) return;

        const target = targetPage * pageWidth * noOfPages;
        const useCubeTurn = pageTurnAnimation === "three-d" && !prefersReducedMotion();

        const cubeTurn = cubeTurnRef.current;
        if (cubeTurn) {
            if (useCubeTurn) {
                // Let the current turn finish quickly, then chain into the
                // latest requested page instead of snapping back mid-turn.
                if (Math.abs(target - cubeTurn.target) < 1) {
                    queuedCubeTurnTargetRef.current = null;
                    return;
                }
                queuedCubeTurnTargetRef.current = target;
                const { animation } = cubeTurn;
                if (animation.playbackRate < CUBE_TURN_RUSH_RATE) {
                    if (typeof animation.updatePlaybackRate === "function") {
                        animation.updatePlaybackRate(CUBE_TURN_RUSH_RATE);
                    } else {
                        animation.playbackRate = CUBE_TURN_RUSH_RATE;
                    }
                }
                return;
            }
            cancelCubeTurn();
        }

        if (animationRef.current) {
            cancelAnimationFrame(animationRef.current);
            animationRef.current = null;
        }
        resetPageTurnEffect(scrollContainer);

        if (pageTurnAnimation === "paper") {
            pageTurnOverlayRef.current?.classList.remove("page-turn-overlay--active");
        }
        const start = scrollContainer.scrollLeft;
        const distance = target - start;

        if (
            pageTurnAnimation === "none" ||
            (pageTurnAnimation === "scroll" && Math.abs(distance) > pageWidth * noOfPages + 1) ||
            prefersReducedMotion() ||
            Math.abs(distance) < 1
        ) {
            scrollContainer.scrollLeft = target;
            return;
        }

        if (pageTurnAnimation === "paper") {
            runPaperTurn(scrollContainer, start, target);
            return;
        }
        if (useCubeTurn) {
            if (!runCubeTurn(start, target)) {
                scrollContainer.scrollLeft = target;
            }
            return;
        }

        const snapScale = getScrollSnapScale();
        let lastAnimatedScrollLeft = Number.NaN;
        const writeAnimatedScrollLeft = (value: number) => {
            const snappedValue = snapScrollPosition(value, snapScale);
            if (snappedValue === lastAnimatedScrollLeft) return;
            scrollContainer.scrollLeft = snappedValue;
            lastAnimatedScrollLeft = snappedValue;
        };

        scrollContainer.style.willChange = "scroll-position";

        const duration = PAGE_TURN_ANIMATION_DURATION_MS;
        const startTime = performance.now();

        const animateScroll = (currentTime: number) => {
            const elapsed = currentTime - startTime;
            if (elapsed < duration) {
                const ease = easeOutBack(elapsed / duration);
                writeAnimatedScrollLeft(start + distance * ease);
                animationRef.current = requestAnimationFrame(animateScroll);
            } else {
                scrollContainer.scrollLeft = target;
                resetPageTurnEffect(scrollContainer);
                animationRef.current = null;
            }
        };
        animationRef.current = requestAnimationFrame(animateScroll);
    }, [cancelCubeTurn, pageTurnAnimation, pageWidth, noOfPages, runCubeTurn, runPaperTurn]);

    const goToPage = useCallback((targetPage: number) => {
        const destination = resolvePage(targetPage, pageCount);
        if (!destination) return;
        percentReadRef.current = destination.progress;
        setPercentRead(destination.progress);
        updateCurrentPage(destination.index);
        performScrollAnimation(destination.index);
    }, [pageCount, performScrollAnimation, updateCurrentPage]);

    const setProgress = useCallback((progress: number) => {
        const clampedProgress = Math.max(0, Math.min(1, progress));
        percentReadRef.current = clampedProgress;
        setPercentRead(clampedProgress);
        if (pageCount <= 0) return;
        const page = spreadForProgress(clampedProgress, pageCount);
        updateCurrentPage(page);
        performScrollAnimation(page);
    }, [pageCount, performScrollAnimation, updateCurrentPage]);

    const changePage = useCallback((amount: number) => {
        goToPage(currentPageRef.current + amount);
    }, [goToPage]);

    // 4. Expose methods via ref
    useImperativeHandle(ref, () => ({
        goToPage,
        setProgress,
        getProgress: () => percentReadRef.current,
        findAndJumpToHref: (href: string) => {
            const elementId = href.startsWith("#") ? href.substring(1) : href;
            const targetElement = document.getElementById(elementId);
            if (targetElement) {
                try {
                    const targetPage = calculatePageOfElement(targetElement);
                    goToPage(targetPage);
                } catch (err) {
                    console.warn("Could not calculate page for link", err);
                }
            }
        }
    }), [goToPage, setProgress]);

    const isInteractionMenuVisible = Boolean(
        isOptionMenuVisible || highlightMenuPosition || highlightActionMenu || isHighlightNoteModalVisible
    );

    useNavigation(
        changePage,
        isInteractionMenuVisible,
        containerElementRef,
        showTutorial,
    );

    const escapeId = useCallback((value: string) => {
        if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
        return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
    }, []);

    const getChapterElement = useCallback((node: Node | null): HTMLElement | null => {
        if (!node) return null;
        if (node.nodeType === Node.ELEMENT_NODE) {
            return (node as Element).closest(".bok-chapter") as HTMLElement | null;
        }
        return node.parentElement?.closest(".bok-chapter") as HTMLElement | null;
    }, []);

    const createTextNodeWalker = useCallback((chapter: Element) => {
        return document.createTreeWalker(
            chapter,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode: (node) => {
                    if (!node.nodeValue || node.nodeValue.length === 0) return NodeFilter.FILTER_REJECT;
                    const parent = (node as Text).parentElement;
                    if (!parent) return NodeFilter.FILTER_REJECT;
                    const tag = parent.tagName.toLowerCase();
                    if (tag === "script" || tag === "style") return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                }
            }
        );
    }, []);

    const getTextNodes = useCallback((chapter: Element) => {
        const walker = createTextNodeWalker(chapter);
        const nodes: Text[] = [];
        let currentNode = walker.nextNode();
        while (currentNode) {
            nodes.push(currentNode as Text);
            currentNode = walker.nextNode();
        }
        return nodes;
    }, [createTextNodeWalker]);

    const positionHighlightNoteMarkers = useCallback(() => {
        const container = bookRef.current;
        if (!container) return;

        const allHighlightSpans = Array.from(
            container.querySelectorAll<HTMLElement>("span[data-highlight-id]")
        );
        const spansById = new Map<string, HTMLElement[]>();

        allHighlightSpans.forEach((span) => {
            const highlightId = span.getAttribute("data-highlight-id");
            if (!highlightId) return;
            const group = spansById.get(highlightId);
            if (group) {
                group.push(span);
                return;
            }
            spansById.set(highlightId, [span]);
        });

        spansById.forEach((spans) => {
            const markerSpan = spans.find((span) => span.getAttribute("data-highlight-note") === "true");
            if (!markerSpan) return;

            const rects: DOMRect[] = [];
            spans.forEach((span) => {
                const clientRects = span.getClientRects();
                for (let index = 0; index < clientRects.length; index += 1) {
                    const rect = clientRects.item(index);
                    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
                    rects.push(rect);
                }
            });

            if (rects.length === 0) {
                markerSpan.style.removeProperty("--note-marker-left");
                markerSpan.style.removeProperty("--note-marker-top");
                return;
            }

            const markerClientRects: DOMRect[] = [];
            const markerClientRectList = markerSpan.getClientRects();
            for (let index = 0; index < markerClientRectList.length; index += 1) {
                const rect = markerClientRectList.item(index);
                if (!rect || rect.width <= 0 || rect.height <= 0) continue;
                markerClientRects.push(rect);
            }

            const markerAnchorRect = markerSpan.getBoundingClientRect();
            const markerStartRect = markerClientRects[0] ?? markerAnchorRect;
            const containerRect = containerElementRef.current?.getBoundingClientRect() ?? null;
            const getPageBand = (rect: DOMRect) => {
                if (!containerRect || pageWidth <= 0) return null;
                const rectCenter = rect.left + rect.width / 2;
                return Math.floor((rectCenter - containerRect.left) / pageWidth);
            };

            const markerBand = getPageBand(markerStartRect);
            const samePageRects = markerBand === null
                ? []
                : rects.filter((rect) => getPageBand(rect) === markerBand);
            const anchorRects = samePageRects.length > 0 ? samePageRects : rects;

            let minLeft = anchorRects[0].left;
            let minTop = anchorRects[0].top;
            let maxBottom = anchorRects[0].bottom;
            anchorRects.forEach((rect) => {
                minLeft = Math.min(minLeft, rect.left);
                minTop = Math.min(minTop, rect.top);
                maxBottom = Math.max(maxBottom, rect.bottom);
            });

            markerSpan.style.setProperty("--note-marker-left", `${minLeft - markerStartRect.left}px`);
            markerSpan.style.setProperty(
                "--note-marker-top",
                `${((minTop + maxBottom) / 2) - markerStartRect.top}px`
            );
        });
    }, [containerElementRef, pageWidth]);

    const getOffsetWithinChapter = useCallback((
        chapter: Element,
        container: Node,
        offset: number
    ) => {
        const range = document.createRange();
        range.selectNodeContents(chapter);
        try {
            range.setEnd(container, offset);
        } catch {
            return 0;
        }

        let total = 0;
        const walker = createTextNodeWalker(chapter);
        let currentNode = walker.nextNode();

        while (currentNode) {
            const textNode = currentNode as Text;
            const startCmp = range.comparePoint(textNode, 0);
            if (startCmp === 1) break;
            const endCmp = range.comparePoint(textNode, textNode.length);
            if (endCmp === 0) {
                total += textNode.length;
            } else if (endCmp === 1) {
                try {
                    const partialRange = document.createRange();
                    partialRange.setStart(textNode, 0);
                    partialRange.setEnd(range.endContainer, range.endOffset);
                    const partialLength = partialRange.toString().length;
                    total += Math.max(0, Math.min(partialLength, textNode.length));
                } catch {
                    total += 0;
                }
                break;
            }
            currentNode = walker.nextNode();
        }

        return total;
    }, [createTextNodeWalker]);

    const wrapTextRange = useCallback((
        textNode: Text,
        start: number,
        end: number,
        highlight: Highlight,
        withNoteMarker: boolean
    ) => {
        if (start >= end) return false;
        let targetNode = textNode;
        if (start > 0) {
            targetNode = textNode.splitText(start);
        }
        // After splitText(start), offsets are relative to targetNode,
        // so the tail split must be guarded by (end - start), not end.
        const relativeEnd = end - start;
        if (relativeEnd < targetNode.length) {
            targetNode.splitText(relativeEnd);
        }

        const span = document.createElement("span");
        span.setAttribute("data-highlight-id", highlight.id);
        span.setAttribute("data-highlight-color", highlight.color);
        span.className = `bok-highlight bok-highlight--${highlight.color}`;
        if (withNoteMarker) {
            span.classList.add("bok-highlight--with-note");
            span.setAttribute("data-highlight-note", "true");
        }

        const parent = targetNode.parentNode;
        if (!parent) return false;
        parent.insertBefore(span, targetNode);
        span.appendChild(targetNode);
        return true;
    }, []);

    const applyHighlightToChapter = useCallback((chapter: Element, highlight: Highlight) => {
        if (highlight.end <= highlight.start) return;

        const nodes = getTextNodes(chapter);
        let total = 0;
        const hasNote = Boolean(highlight.note?.trim());
        let hasRenderedNoteMarker = false;

        for (const textNode of nodes) {
            const nodeLength = textNode.length;
            const nodeStart = total;
            const nodeEnd = total + nodeLength;

            if (nodeEnd <= highlight.start) {
                total += nodeLength;
                continue;
            }

            if (nodeStart >= highlight.end) break;

            const start = Math.max(highlight.start, nodeStart) - nodeStart;
            const end = Math.min(highlight.end, nodeEnd) - nodeStart;
            const didWrap = wrapTextRange(
                textNode,
                start,
                end,
                highlight,
                hasNote && !hasRenderedNoteMarker
            );
            if (didWrap && hasNote && !hasRenderedNoteMarker) {
                hasRenderedNoteMarker = true;
            }

            total += nodeLength;
        }
    }, [getTextNodes, wrapTextRange]);

    const renderHighlights = useCallback(() => {
        const container = bookRef.current;
        if (!container) return;

        const existingHighlights = container.querySelectorAll("span[data-highlight-id]");
        // Only where a highlight was unwrapped are there split text nodes to
        // merge back; normalizing every chapter walks the whole book.
        const unwrappedParents = new Set<Node>();
        existingHighlights.forEach((span) => {
            const parent = span.parentNode;
            if (!parent) return;
            while (span.firstChild) {
                parent.insertBefore(span.firstChild, span);
            }
            parent.removeChild(span);
            unwrappedParents.add(parent);
        });
        unwrappedParents.forEach((parent) => parent.normalize());

        if (!highlights || highlights.length === 0) return;

        for (const highlight of highlights) {
            if (!highlight.chapterId) continue;
            const chapter = container.querySelector(`#${escapeId(highlight.chapterId)}`);
            if (!chapter) continue;
            applyHighlightToChapter(chapter, highlight);
        }
        positionHighlightNoteMarkers();
    }, [applyHighlightToChapter, escapeId, highlights, positionHighlightNoteMarkers]);


    const showHighlightMenu = useCallback(() => {
        if (isOptionMenuVisible || showTutorial || isHighlightNoteModalVisible) return;
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            return;
        }

        const range = selection.getRangeAt(0);
        const container = bookRef.current;
        if (!container || !container.contains(range.commonAncestorContainer)) {
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            return;
        }

        setHighlightActionMenu(null);

        const startChapter = getChapterElement(range.startContainer);
        const endChapter = getChapterElement(range.endContainer);
        if (!startChapter || !endChapter || startChapter !== endChapter) {
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            return;
        }

        const containerRect = containerElementRef.current?.getBoundingClientRect();
        let rangeRect = range.getBoundingClientRect();
        if (rangeRect.width === 0 && rangeRect.height === 0) {
            const rects = Array.from(range.getClientRects());
            if (rects.length > 0) {
                rangeRect = rects[0];
            }
        }
        if (!containerRect || (rangeRect.width === 0 && rangeRect.height === 0)) return;

        const anchorLeft = rangeRect.left + rangeRect.width / 2 - containerRect.left;
        const left = getMenuLeftPosition({
            anchorLeft,
            containerWidth: containerRect.width,
            menuWidth: SELECTION_MENU_ESTIMATED_WIDTH
        });
        const anchorTop = rangeRect.top - containerRect.top;
        const anchorBottom = rangeRect.bottom - containerRect.top;
        const { top, placement } = getMenuTopPosition({
            anchorTop,
            anchorBottom,
            containerHeight: containerRect.height,
            menuHeight: SELECTION_MENU_ESTIMATED_HEIGHT
        });

        selectionRangeRef.current = range.cloneRange();
        selectionMenuTimestampRef.current = Date.now();
        setHighlightMenuPosition({ left, anchorLeft, top, anchorTop, anchorBottom, placement });

    }, [containerElementRef, getChapterElement, isHighlightNoteModalVisible, isOptionMenuVisible, showTutorial]);

    const handleHighlightColor = useCallback((color: HighlightColor) => {
        const range = selectionRangeRef.current;
        if (!range) return;

        const startChapter = getChapterElement(range.startContainer);
        const endChapter = getChapterElement(range.endContainer);
        if (!startChapter || !endChapter || startChapter !== endChapter) {
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            return;
        }

        const chapterId = startChapter.id;
        if (!chapterId) {
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            return;
        }

        const start = getOffsetWithinChapter(startChapter, range.startContainer, range.startOffset);
        const end = getOffsetWithinChapter(startChapter, range.endContainer, range.endOffset);
        if (end <= start) {
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            return;
        }

        const highlightText = range.toString().trim();
        const highlight: Highlight = {
            id: (typeof crypto !== "undefined" && "randomUUID" in crypto)
                ? crypto.randomUUID()
                : `h_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            chapterId,
            start,
            end,
            color,
            text: highlightText || undefined
        };

        onAddHighlight(highlight);
        setHighlightMenuPosition(null);
        selectionRangeRef.current = null;
        window.getSelection()?.removeAllRanges();
    }, [getChapterElement, getOffsetWithinChapter, onAddHighlight]);

    const getHighlightText = useCallback((highlight: Highlight) => {
        if (highlight.text) return highlight.text;
        const container = bookRef.current;
        if (!container) return "";
        const chapter = container.querySelector(`#${escapeId(highlight.chapterId)}`);
        if (!chapter) return "";
        if (highlight.end <= highlight.start) return "";

        const nodes = getTextNodes(chapter);
        let total = 0;
        let result = "";

        for (const textNode of nodes) {
            const nodeLength = textNode.length;
            const nodeStart = total;
            const nodeEnd = total + nodeLength;

            if (nodeEnd <= highlight.start) {
                total += nodeLength;
                continue;
            }

            if (nodeStart >= highlight.end) break;

            const start = Math.max(highlight.start, nodeStart) - nodeStart;
            const end = Math.min(highlight.end, nodeEnd) - nodeStart;
            result += textNode.data.slice(start, end);

            total += nodeLength;
        }

        return result;
    }, [escapeId, getTextNodes]);

    const copyTextToClipboard = useCallback(async (text: string) => {
        if (!text) return;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                return;
            }
        } catch {
            // fallback below
        }

        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        try {
            document.execCommand("copy");
        } catch (err) {
            console.warn("Copy failed:", err);
        } finally {
            document.body.removeChild(textarea);
        }
    }, []);

    useEffect(() => {
        renderHighlights();
        schedulePageTurnPrime();
    }, [renderHighlights, renderedContent, schedulePageTurnPrime]);

    useEffect(() => {
        const container = bookRef.current;
        if (!container) return;

        const handleMouseUp = () => {
            showHighlightMenu();
        };
        const handleTouchEnd = () => {
            const isCoarsePointer = typeof window !== "undefined" && (
                window.matchMedia?.("(pointer: coarse)")?.matches ||
                navigator.maxTouchPoints > 0
            );
            if (isCoarsePointer) return;
            setTimeout(showHighlightMenu, 0);
        };

        container.addEventListener("mouseup", handleMouseUp);
        container.addEventListener("touchend", handleTouchEnd);

        return () => {
            container.removeEventListener("mouseup", handleMouseUp);
            container.removeEventListener("touchend", handleTouchEnd);
        };
    }, [showHighlightMenu]);

    useEffect(() => {
        const container = bookRef.current;
        if (!container) return;
        const handleContextMenu = (event: MouseEvent) => {
            event.preventDefault();
        };
        container.addEventListener("contextmenu", handleContextMenu);
        return () => container.removeEventListener("contextmenu", handleContextMenu);
    }, []);

    useEffect(() => {
        const handleSelectionChange = () => {
            if (Date.now() < suppressSelectionClearUntilRef.current) {
                return;
            }
            const selection = window.getSelection();
            if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
                const isCoarsePointer = typeof window !== "undefined" && (
                    window.matchMedia?.("(pointer: coarse)")?.matches ||
                    navigator.maxTouchPoints > 0
                );
                if (isCoarsePointer) {
                    if (selectionMenuTimerRef.current) {
                        clearTimeout(selectionMenuTimerRef.current);
                    }
                    selectionMenuTimerRef.current = setTimeout(() => {
                        selectionMenuTimerRef.current = null;
                        showHighlightMenu();
                    }, 250);
                    return;
                }
            }

            if (!selection || selection.isCollapsed) {
                if (selectionMenuTimerRef.current) {
                    clearTimeout(selectionMenuTimerRef.current);
                    selectionMenuTimerRef.current = null;
                }
                setHighlightMenuPosition(null);
                selectionRangeRef.current = null;
            }
        };
        document.addEventListener("selectionchange", handleSelectionChange);
        return () => document.removeEventListener("selectionchange", handleSelectionChange);
    }, [showHighlightMenu]);

    useEffect(() => {
        return () => {
            if (copyToastTimerRef.current) {
                clearTimeout(copyToastTimerRef.current);
            }
            if (selectionMenuTimerRef.current) {
                clearTimeout(selectionMenuTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        if (isOptionMenuVisible || showTutorial || isHighlightNoteModalVisible) {
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            setHighlightActionMenu(null);
        }
    }, [isHighlightNoteModalVisible, isOptionMenuVisible, showTutorial]);

    useLayoutEffect(() => {
        if (!highlightMenuPosition) return;
        const containerRect = containerElementRef.current?.getBoundingClientRect();
        if (!containerRect) return;
        const menuHeight = highlightMenuRef.current?.offsetHeight ?? SELECTION_MENU_ESTIMATED_HEIGHT;
        const menuWidth = highlightMenuRef.current?.offsetWidth ?? SELECTION_MENU_ESTIMATED_WIDTH;
        const { top, placement } = getMenuTopPosition({
            anchorTop: highlightMenuPosition.anchorTop,
            anchorBottom: highlightMenuPosition.anchorBottom,
            containerHeight: containerRect.height,
            menuHeight
        });
        const left = getMenuLeftPosition({
            anchorLeft: highlightMenuPosition.anchorLeft,
            containerWidth: containerRect.width,
            menuWidth
        });
        if (
            Math.abs(left - highlightMenuPosition.left) > 0.5 ||
            Math.abs(top - highlightMenuPosition.top) > 0.5 ||
            placement !== highlightMenuPosition.placement
        ) {
            setHighlightMenuPosition((previous) => (
                previous
                    ? { ...previous, left, top, placement }
                    : previous
            ));
        }
    }, [containerElementRef, highlightMenuPosition]);

    useEffect(() => {
        const container = bookRef.current;
        if (!container) return;
        const handleHighlightClick = (event: MouseEvent) => {
            const target = event.target as HTMLElement;
            const highlight = target.closest("span[data-highlight-id]") as HTMLElement | null;
            if (!highlight) return;
            event.preventDefault();
            event.stopPropagation();
            setHighlightMenuPosition(null);
            selectionRangeRef.current = null;
            const id = highlight.getAttribute("data-highlight-id");
            if (!id) return;
            const containerRect = containerElementRef.current?.getBoundingClientRect();
            const highlightRect = highlight.getBoundingClientRect();
            if (!containerRect) return;
            const anchorLeft = highlightRect.left + highlightRect.width / 2 - containerRect.left;
            const left = getMenuLeftPosition({
                anchorLeft,
                containerWidth: containerRect.width,
                menuWidth: ACTION_MENU_ESTIMATED_WIDTH
            });
            const anchorTop = highlightRect.top - containerRect.top;
            const anchorBottom = highlightRect.bottom - containerRect.top;
            const { top, placement } = getMenuTopPosition({
                anchorTop,
                anchorBottom,
                containerHeight: containerRect.height,
                menuHeight: ACTION_MENU_ESTIMATED_HEIGHT
            });
            setHighlightActionMenu({ id, left, anchorLeft, top, anchorTop, anchorBottom, placement });
            window.getSelection()?.removeAllRanges();
        };
        container.addEventListener("click", handleHighlightClick);
        return () => container.removeEventListener("click", handleHighlightClick);
    }, [containerElementRef]);

    useLayoutEffect(() => {
        if (!highlightActionMenu) return;
        const containerRect = containerElementRef.current?.getBoundingClientRect();
        if (!containerRect) return;
        const menuHeight = highlightActionMenuRef.current?.offsetHeight ?? ACTION_MENU_ESTIMATED_HEIGHT;
        const menuWidth = highlightActionMenuRef.current?.offsetWidth ?? ACTION_MENU_ESTIMATED_WIDTH;
        const { top, placement } = getMenuTopPosition({
            anchorTop: highlightActionMenu.anchorTop,
            anchorBottom: highlightActionMenu.anchorBottom,
            containerHeight: containerRect.height,
            menuHeight
        });
        const left = getMenuLeftPosition({
            anchorLeft: highlightActionMenu.anchorLeft,
            containerWidth: containerRect.width,
            menuWidth
        });
        if (
            Math.abs(left - highlightActionMenu.left) > 0.5 ||
            Math.abs(top - highlightActionMenu.top) > 0.5 ||
            placement !== highlightActionMenu.placement
        ) {
            setHighlightActionMenu((previous) => (
                previous
                    ? { ...previous, left, top, placement }
                    : previous
            ));
        }
    }, [containerElementRef, highlightActionMenu]);

    useEffect(() => {
        const container = bookRef.current;
        if (!container) return;

        const highlightSpans = container.querySelectorAll("span[data-highlight-id]");
        highlightSpans.forEach((span) => span.classList.remove("bok-highlight--focused"));

        if (!highlightActionMenu) return;

        highlightSpans.forEach((span) => {
            if (span.getAttribute("data-highlight-id") === highlightActionMenu.id) {
                span.classList.add("bok-highlight--focused");
            }
        });
    }, [highlightActionMenu, highlights]);

    useEffect(() => {
        const handleDocumentClick = (event: MouseEvent) => {
            if (Date.now() < ignoreDocumentClickUntilRef.current) return;
            const target = event.target as HTMLElement;
            if (target.closest(".highlight-menu") || target.closest(".highlight-action-menu")) return;
            if (target.closest("span[data-highlight-id]")) return;
            const selection = window.getSelection();
            if (selection && !selection.isCollapsed && highlightMenuPosition) return;
            if (Date.now() - selectionMenuTimestampRef.current < 200) return;
            setHighlightMenuPosition(null);
            setHighlightActionMenu(null);
        };
        document.addEventListener("click", handleDocumentClick);
        return () => document.removeEventListener("click", handleDocumentClick);
    }, [highlightMenuPosition]);

    // --- LINK INTERCEPTION ---
    useEffect(() => {
        const container = bookRef.current;
        if (!container) return;
        const handleLinkClick = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            const anchor = target.closest("a");
            if (anchor && anchor.getAttribute("href")?.startsWith("#")) {
                e.preventDefault();
                const rawHref = anchor.getAttribute("href")!;
                const elementId = decodeURIComponent(rawHref.substring(1));
                const targetElement = document.getElementById(elementId);
                if (targetElement) {
                    try {
                        const targetPage = calculatePageOfElement(targetElement);
                        goToPage(targetPage);
                    } catch (err) {
                        console.warn("Could not calculate page for link", err);
                    }
                }
            }
        };
        container.addEventListener("click", handleLinkClick);
        return () => container.removeEventListener("click", handleLinkClick);
    }, [goToPage]);

    // --- LAYOUT & RESIZE ---
    useEffect(() => {
        const currentBookRef = bookRef.current;
        if (!currentBookRef || !renderedContent || pageWidth <= 0 || pageHeight <= 0) return;
        setIsLoading(true);
        let cancelled = false;
        let measureFrame = 0;
        // The first layout happens behind the loading screen, so it can start
        // right away. Later ones (settings changes, resizes) wait for the
        // loading screen to fade in over the text before it reflows.
        const layoutDelay = initialLoadDoneRef.current ? 400 : 0;
        const timer = setTimeout(() => {
            applyBookLayoutStyle(currentBookRef, {
                "--side-padding": `${sidePadding}px`,
                "--top-padding": `${topPadding}px`,
                "--font-size": `${fontSize}em`,
                "--line-height": String(lineHeight),
                "--font-family": fontFamily,
                "--computed-width": `${pageWidth}px`,
                maxHeight: `${pageHeight}px`
            });
            // A new font is loaded before the reflow, so the book is laid out
            // once in it rather than first in a fallback. fonts.ready then
            // covers faces only the layout itself asks for (e.g. headings).
            void loadBookFonts(currentBookRef).then(() => {
                if (cancelled) return;
                void currentBookRef.offsetHeight; // Force reflow
                return document.fonts?.ready.catch(() => undefined);
            }).then(() => {
                if (cancelled) return;
                measureFrame = requestAnimationFrame(() => {
                    if (cancelled) return;
                    const totalWidth = currentBookRef.scrollWidth;
                    const newPageCount = pageWidth > 0 && totalWidth > 0
                        ? Math.round(totalWidth / pageWidth)
                        : 0;
                    const noOfWholePages = noOfPages === 1 ? newPageCount : Math.round(newPageCount / 2);
                    setPageCount(noOfWholePages);
                    if (noOfWholePages > 0 && currentBookRef.clientWidth > 0) {
                        const currentPercent = percentReadRef.current;
                        const targetPage = spreadForProgress(currentPercent, noOfWholePages);
                        updateCurrentPage(targetPage);
                        currentBookRef.scrollLeft = targetPage * pageWidth * noOfPages;
                    } else {
                        updateCurrentPage(1);
                    }
                    positionHighlightNoteMarkers();
                    setIsLoading(false);
                    if (!initialLoadDoneRef.current) {
                        initialLoadDoneRef.current = true;
                        document.getElementById("root")?.dispatchEvent(new CustomEvent("react-ready"));
                    }
                    // The book is fully laid out now; warm the cube faces while
                    // idle so the next page turn doesn't clone/lay out the whole
                    // book on the critical path.
                    layoutReadyRef.current = true;
                    schedulePageTurnPrime();
                });
            });
        }, layoutDelay);
        return () => {
            cancelled = true;
            clearTimeout(timer);
            cancelAnimationFrame(measureFrame);
            layoutReadyRef.current = false;
            if (animationRef.current) {
                cancelAnimationFrame(animationRef.current);
                animationRef.current = null;
            }
            cancelCubeTurn();
            resetPageTurnEffect(currentBookRef);
            if (primeIdleHandleRef.current !== null) {
                cancelIdleTask(primeIdleHandleRef.current);
                primeIdleHandleRef.current = null;
            }
            clearPrimedPageTurnFaces();
        };
    }, [pageWidth, pageHeight, sidePadding, topPadding, fontSize, lineHeight, fontFamily, noOfPages, renderedContent, title, setIsLoading, positionHighlightNoteMarkers, schedulePageTurnPrime, clearPrimedPageTurnFaces, cancelCubeTurn, updateCurrentPage]);


    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "ArrowLeft") {
                event.preventDefault();
                changePage(-1);
            } else if (event.key === "ArrowRight") {
                event.preventDefault();
                changePage(1);
            }
        };
        document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [changePage]);

    const activeHighlight = highlightActionMenu
        ? highlights.find((item) => item.id === highlightActionMenu.id)
        : null;

    const triggerCopyToast = useCallback(() => {
        setIsCopyToastVisible(false);
        requestAnimationFrame(() => setIsCopyToastVisible(true));

        if (copyToastTimerRef.current) {
            clearTimeout(copyToastTimerRef.current);
        }
        copyToastTimerRef.current = setTimeout(() => {
            setIsCopyToastVisible(false);
        }, 1600);
    }, []);

    return (
        <>
            <BookContent
                content={renderedContent}
                contentLanguage={contentLanguage}
                layoutStyle={layoutStyle}
                bookRef={bookRef}
            />
            <div
                ref={pageTurnOverlayRef}
                className="page-turn-overlay"
                aria-hidden="true"
            />
            {highlightMenuPosition && !isOptionMenuVisible && !showTutorial && !isHighlightNoteModalVisible && (
                <div
                    ref={highlightMenuRef}
                    className="highlight-menu"
                    data-placement={highlightMenuPosition.placement}
                    style={{
                        left: `${highlightMenuPosition.left}px`,
                        top: `${highlightMenuPosition.top}px`
                    }}
                    role="menu"
                    aria-label="Highlight colors"
                >
                    <button
                        type="button"
                        className="highlight-swatch highlight-swatch--yellow"
                        onClick={() => handleHighlightColor("yellow")}
                        aria-label="Highlight yellow"
                    />
                    <button
                        type="button"
                        className="highlight-swatch highlight-swatch--red"
                        onClick={() => handleHighlightColor("red")}
                        aria-label="Highlight red"
                    />
                    <button
                        type="button"
                        className="highlight-swatch highlight-swatch--blue"
                        onClick={() => handleHighlightColor("blue")}
                        aria-label="Highlight blue"
                    />
                    <button
                        type="button"
                        className="highlight-swatch highlight-swatch--purple"
                        onClick={() => handleHighlightColor("purple")}
                        aria-label="Highlight purple"
                    />
                </div>
            )}
            {highlightActionMenu && activeHighlight && !isOptionMenuVisible && !showTutorial && !isHighlightNoteModalVisible && (
                <div
                    ref={highlightActionMenuRef}
                    className="highlight-action-menu"
                    data-placement={highlightActionMenu.placement}
                    style={{
                        left: `${highlightActionMenu.left}px`,
                        top: `${highlightActionMenu.top}px`
                    }}
                    role="menu"
                    aria-label="Highlight actions"
                >
                    <div className="highlight-swatch-row">
                        {activeHighlight && (
                            <>
                                <button
                                    type="button"
                                    className={`highlight-swatch highlight-swatch--yellow${activeHighlight.color === "yellow" ? " highlight-swatch--active" : ""}`}
                                    onClick={() => {
                                        onUpdateHighlightColor(activeHighlight.id, "yellow");
                                        setHighlightActionMenu(null);
                                    }}
                                    aria-label="Change highlight to yellow"
                                />
                                <button
                                    type="button"
                                    className={`highlight-swatch highlight-swatch--red${activeHighlight.color === "red" ? " highlight-swatch--active" : ""}`}
                                    onClick={() => {
                                        onUpdateHighlightColor(activeHighlight.id, "red");
                                        setHighlightActionMenu(null);
                                    }}
                                    aria-label="Change highlight to red"
                                />
                                <button
                                    type="button"
                                    className={`highlight-swatch highlight-swatch--blue${activeHighlight.color === "blue" ? " highlight-swatch--active" : ""}`}
                                    onClick={() => {
                                        onUpdateHighlightColor(activeHighlight.id, "blue");
                                        setHighlightActionMenu(null);
                                    }}
                                    aria-label="Change highlight to blue"
                                />
                                <button
                                    type="button"
                                    className={`highlight-swatch highlight-swatch--purple${activeHighlight.color === "purple" ? " highlight-swatch--active" : ""}`}
                                    onClick={() => {
                                        onUpdateHighlightColor(activeHighlight.id, "purple");
                                        setHighlightActionMenu(null);
                                    }}
                                    aria-label="Change highlight to purple"
                                />
                            </>
                        )}
                    </div>
                    <div className="highlight-action-row">
                        <button
                            type="button"
                            className="highlight-action-button"
                            onClick={async () => {
                                if (activeHighlight) {
                                    const text = getHighlightText(activeHighlight);
                                    await copyTextToClipboard(text);
                                    triggerCopyToast();
                                }
                                setHighlightActionMenu(null);
                            }}
                        >
                            Copy
                        </button>
                        <button
                            type="button"
                            className={`highlight-action-button highlight-action-button--note${activeHighlight.note?.trim() ? " highlight-action-button--note-active" : ""}`}
                            onClick={() => {
                                onRequestHighlightNote(activeHighlight.id);
                                setHighlightActionMenu(null);
                            }}
                            aria-label={activeHighlight.note?.trim() ? "Edit note" : "Add note"}
                        >
                            Note
                        </button>
                        <button
                            type="button"
                            className="highlight-action-button highlight-action-button--danger"
                            onClick={() => {
                                onRemoveHighlight(activeHighlight.id);
                                setHighlightActionMenu(null);
                            }}
                        >
                            Remove
                        </button>
                    </div>
                </div>
            )}
            <Toast message="Copied to clipboard" visible={isCopyToastVisible} />
            <PageNumber pages={pageCount} currentPage={currentPage} />
        </>
    );
});

export default Book;
