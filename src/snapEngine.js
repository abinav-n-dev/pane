/**
 * Pure geometry, smart placement, overlap resolution, gap compaction, and
 * hysteresis magnetic-snap engine for Pane desktop widgets.
 * Zero GNOME dependencies so it can be exhaustively tested under Node ESM.
 */

export function rectsOverlap(a, b, minGap = 0) {
    const g = Math.max(0, minGap);
    return (
        a.x < b.x + b.width + g - 0.5 &&
        a.x + a.width + g - 0.5 > b.x &&
        a.y < b.y + b.height + g - 0.5 &&
        a.y + a.height + g - 0.5 > b.y
    );
}

export function clampRectToBounds(rect, bounds) {
    const maxX = Math.max(bounds.minX, bounds.maxX - rect.width);
    const maxY = Math.max(bounds.minY, bounds.maxY - rect.height);
    return {
        x: Math.round(Math.max(bounds.minX, Math.min(maxX, rect.x))),
        y: Math.round(Math.max(bounds.minY, Math.min(maxY, rect.y))),
        width: rect.width,
        height: rect.height,
    };
}

function isFreeAt(x, y, width, height, placed, bounds, minGap) {
    const cand = { x, y, width, height };
    if (x < bounds.minX - 0.5 || y < bounds.minY - 0.5)
        return false;
    if (x + width > bounds.maxX + 0.5 || y + height > bounds.maxY + 0.5)
        return false;
    for (const o of placed) {
        if (rectsOverlap(cand, o, minGap))
            return false;
    }
    return true;
}

/**
 * Finds the cleanest non-overlapping slot for a newly added or displaced widget.
 * Keeps widgets neatly aligned to existing edges & uniform gap — like macOS.
 */
export function findBestSlot(size, placed, bounds, gap = 14, preferred = null) {
    const w = size.width;
    const h = size.height;

    if (preferred) {
        const p = clampRectToBounds({ x: preferred.x, y: preferred.y, width: w, height: h }, bounds);
        if (isFreeAt(p.x, p.y, w, h, placed, bounds, gap))
            return { x: p.x, y: p.y };
    }

    const candidates = [];
    const seen = new Set();
    const pushCand = (x, y) => {
        const rx = Math.round(x);
        const ry = Math.round(y);
        const key = `${rx},${ry}`;
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push({ x: rx, y: ry });
    };

    // Origin anchor
    pushCand(bounds.minX, bounds.minY);

    // Adjacent edge anchors around every already-placed widget
    for (const o of placed) {
        pushCand(o.x + o.width + gap, o.y);
        pushCand(o.x, o.y + o.height + gap);
        pushCand(o.x - gap - w, o.y);
        pushCand(o.x, o.y - gap - h);
        pushCand(o.x + o.width - w, o.y + o.height + gap);
        pushCand(o.x + o.width + gap, o.y + o.height - h);
        pushCand(o.x, bounds.minY);
        pushCand(bounds.minX, o.y);
    }

    // Coarse fallback grid across the workarea (ensures a slot is always found)
    const stepX = Math.max(24, Math.min(w, 88));
    const stepY = Math.max(24, Math.min(h, 88));
    for (let y = bounds.minY; y + h <= bounds.maxY; y += stepY) {
        for (let x = bounds.minX; x + w <= bounds.maxX; x += stepX) {
            pushCand(x, y);
        }
    }

    const scoreCandidate = (cx, cy) => {
        // If we have a preferred target (e.g. displacing a colliding neighbor),
        // heavily prefer staying close to where the widget originally was.
        if (preferred) {
            const dist = Math.hypot(cx - preferred.x, cy - preferred.y);
            let alignBonus = 0;
            for (const o of placed) {
                if (Math.abs(cx - o.x) <= 2 || Math.abs(cx - (o.x + o.width + gap)) <= 2)
                    alignBonus -= 12;
                if (Math.abs(cy - o.y) <= 2 || Math.abs(cy - (o.y + o.height + gap)) <= 2)
                    alignBonus -= 12;
            }
            return dist + alignBonus;
        }

        // For newly added widgets: prefer top-left tight packing aligned with neighbors
        const clusterRight = placed.length > 0 ? Math.max(...placed.map(o => o.x + o.width)) : bounds.minX;
        const clusterBottom = placed.length > 0 ? Math.max(...placed.map(o => o.y + o.height)) : bounds.minY;
        const newRight = Math.max(clusterRight, cx + w);
        const newBottom = Math.max(clusterBottom, cy + h);
        const growPenalty = (newRight - clusterRight) * 1.4 + (newBottom - clusterBottom) * 1.1;

        let alignBonus = 0;
        for (const o of placed) {
            if (Math.abs(cx - o.x) <= 2 || Math.abs((cx + w) - (o.x + o.width)) <= 2)
                alignBonus -= 35;
            if (Math.abs(cy - o.y) <= 2 || Math.abs((cy + h) - (o.y + o.height)) <= 2)
                alignBonus -= 35;
            if (Math.abs(cx - (o.x + o.width + gap)) <= 2 || Math.abs((cx + w + gap) - o.x) <= 2)
                alignBonus -= 45;
            if (Math.abs(cy - (o.y + o.height + gap)) <= 2 || Math.abs((cy + h + gap) - o.y) <= 2)
                alignBonus -= 45;
        }

        return (cy - bounds.minY) * 1.2 + (cx - bounds.minX) * 0.9 + growPenalty + alignBonus;
    };

    for (const tryGap of [gap, Math.max(4, Math.floor(gap / 2)), 0]) {
        const valid = candidates.filter(c => isFreeAt(c.x, c.y, w, h, placed, bounds, tryGap));
        if (valid.length > 0) {
            valid.sort((a, b) => scoreCandidate(a.x, a.y) - scoreCandidate(b.x, b.y));
            return { x: valid[0].x, y: valid[0].y };
        }
    }

    // Absolute fallback inside bounds
    const fb = clampRectToBounds({ x: preferred?.x ?? bounds.minX, y: preferred?.y ?? bounds.minY, width: w, height: h }, bounds);
    return { x: fb.x, y: fb.y };
}

/**
 * Guarantees zero overlaps across a set of widgets while keeping already-clean
 * saved positions untouched.
 */
export function resolveAllOverlaps(entries, bounds, gap = 14) {
    const placed = [];
    const result = {};

    for (const entry of entries) {
        const clamped = clampRectToBounds(entry, bounds);
        if (isFreeAt(clamped.x, clamped.y, entry.width, entry.height, placed, bounds, gap)) {
            placed.push({ id: entry.id, ...clamped });
            result[entry.id] = { x: clamped.x, y: clamped.y };
        } else {
            const slot = findBestSlot(
                { width: entry.width, height: entry.height },
                placed,
                bounds,
                gap,
                { x: clamped.x, y: clamped.y }
            );
            placed.push({ id: entry.id, x: slot.x, y: slot.y, width: entry.width, height: entry.height });
            result[entry.id] = { x: slot.x, y: slot.y };
        }
    }

    return result;
}

/**
 * Smart magnetic snap with hysteresis so dragging never feels sticky or jittery.
 * Returns exact target coordinates, alignment guides, and landing slot rect.
 */
export function computeSmartSnap(moving, others, bounds, gap = 14, threshold = 18, prevSnap = null) {
    const enterT = Math.max(6, threshold);
    const exitT = enterT + 10; // Hysteresis prevents fighting the user's hand

    const candidatesX = [];
    const candidatesY = [];

    const addX = (targetX, guideX, spanStart, spanEnd, label = null, key = '') => {
        const dist = Math.abs(moving.x - targetX);
        const limit = (prevSnap?.keyX === key) ? exitT : enterT;
        if (dist <= limit) {
            candidatesX.push({
                dist,
                key,
                value: targetX,
                guide: { orientation: 'v', pos: guideX, start: spanStart, end: spanEnd, label },
            });
        }
    };

    const addY = (targetY, guideY, spanStart, spanEnd, label = null, key = '') => {
        const dist = Math.abs(moving.y - targetY);
        const limit = (prevSnap?.keyY === key) ? exitT : enterT;
        if (dist <= limit) {
            candidatesY.push({
                dist,
                key,
                value: targetY,
                guide: { orientation: 'h', pos: guideY, start: spanStart, end: spanEnd, label },
            });
        }
    };

    const workCenterX = bounds.minX + bounds.width / 2;
    const workCenterY = bounds.minY + bounds.height / 2;

    // Workarea margins & centers
    addX(bounds.minX, bounds.minX, bounds.minY, bounds.maxY, null, 'margin-l');
    addX(bounds.maxX - moving.width, bounds.maxX, bounds.minY, bounds.maxY, null, 'margin-r');
    addX(Math.round(workCenterX - moving.width / 2), Math.round(workCenterX), bounds.minY, bounds.maxY, null, 'center-x');

    addY(bounds.minY, bounds.minY, bounds.minX, bounds.maxX, null, 'margin-t');
    addY(bounds.maxY - moving.height, bounds.maxY, bounds.minX, bounds.maxX, null, 'margin-b');
    addY(Math.round(workCenterY - moving.height / 2), Math.round(workCenterY), bounds.minX, bounds.maxX, null, 'center-y');

    // Neighbor edges, centers, and exact equal-gap spacing
    for (let i = 0; i < others.length; i++) {
        const o = others[i];
        const vSpanStart = Math.min(moving.y, o.y) - 10;
        const vSpanEnd = Math.max(moving.y + moving.height, o.y + o.height) + 10;
        const hSpanStart = Math.min(moving.x, o.x) - 10;
        const hSpanEnd = Math.max(moving.x + moving.width, o.x + o.width) + 10;
        const idTag = o.id ?? i;

        addX(o.x, o.x, vSpanStart, vSpanEnd, null, `l-${idTag}`);
        addX(o.x + o.width - moving.width, o.x + o.width, vSpanStart, vSpanEnd, null, `r-${idTag}`);
        addX(Math.round(o.x + o.width / 2 - moving.width / 2), Math.round(o.x + o.width / 2), vSpanStart, vSpanEnd, null, `cx-${idTag}`);

        const overlapYStart = Math.max(moving.y, o.y);
        const overlapYEnd = Math.min(moving.y + moving.height, o.y + o.height);
        const showVGap = overlapYEnd - overlapYStart >= 16;

        addX(
            o.x + o.width + gap,
            o.x + o.width + gap / 2,
            showVGap ? overlapYStart : vSpanStart,
            showVGap ? overlapYEnd : vSpanEnd,
            showVGap ? `${gap}px` : null,
            `gap-r-${idTag}`
        );
        addX(
            o.x - gap - moving.width,
            o.x - gap / 2,
            showVGap ? overlapYStart : vSpanStart,
            showVGap ? overlapYEnd : vSpanEnd,
            showVGap ? `${gap}px` : null,
            `gap-l-${idTag}`
        );

        addY(o.y, o.y, hSpanStart, hSpanEnd, null, `t-${idTag}`);
        addY(o.y + o.height - moving.height, o.y + o.height, hSpanStart, hSpanEnd, null, `b-${idTag}`);
        addY(Math.round(o.y + o.height / 2 - moving.height / 2), Math.round(o.y + o.height / 2), hSpanStart, hSpanEnd, null, `cy-${idTag}`);

        const overlapXStart = Math.max(moving.x, o.x);
        const overlapXEnd = Math.min(moving.x + moving.width, o.x + o.width);
        const showHGap = overlapXEnd - overlapXStart >= 16;

        addY(
            o.y + o.height + gap,
            o.y + o.height + gap / 2,
            showHGap ? overlapXStart : hSpanStart,
            showHGap ? overlapXEnd : hSpanEnd,
            showHGap ? `${gap}px` : null,
            `gap-b-${idTag}`
        );
        addY(
            o.y - gap - moving.height,
            o.y - gap / 2,
            showHGap ? overlapXStart : hSpanStart,
            showHGap ? overlapXEnd : hSpanEnd,
            showHGap ? `${gap}px` : null,
            `gap-t-${idTag}`
        );
    }

    let snappedX = moving.x;
    let snappedY = moving.y;
    let keyX = null;
    let keyY = null;
    const guides = [];

    if (candidatesX.length > 0) {
        candidatesX.sort((a, b) => a.dist - b.dist);
        snappedX = Math.round(candidatesX[0].value);
        keyX = candidatesX[0].key;
        guides.push(candidatesX[0].guide);
    }

    if (candidatesY.length > 0) {
        candidatesY.sort((a, b) => a.dist - b.dist);
        snappedY = Math.round(candidatesY[0].value);
        keyY = candidatesY[0].key;
        guides.push(candidatesY[0].guide);
    }

    const clamped = clampRectToBounds({ x: snappedX, y: snappedY, width: moving.width, height: moving.height }, bounds);
    return {
        x: clamped.x,
        y: clamped.y,
        didSnap: Boolean(keyX || keyY),
        keyX,
        keyY,
        guides,
        targetRect: { x: clamped.x, y: clamped.y, width: moving.width, height: moving.height },
    };
}

/**
 * Given a dropped card at `dropRect`, gently pushes any overlapping neighbor
 * widgets into their nearest clean non-overlapping slot so cards NEVER stack.
 */
export function computeDropLayout(movingId, dropRect, others, bounds, gap = 14) {
    const movingClamped = clampRectToBounds(dropRect, bounds);
    const placed = [{ id: movingId, ...movingClamped }];
    const displaced = {};

    // Sort neighbors by closeness to drop so the nearest one shifts cleanly first
    const sorted = [...others].sort((a, b) => {
        const da = Math.hypot((a.x + a.width / 2) - (movingClamped.x + movingClamped.width / 2), (a.y + a.height / 2) - (movingClamped.y + movingClamped.height / 2));
        const db = Math.hypot((b.x + b.width / 2) - (movingClamped.x + movingClamped.width / 2), (b.y + b.height / 2) - (movingClamped.y + movingClamped.height / 2));
        return da - db;
    });

    for (const o of sorted) {
        const oc = clampRectToBounds(o, bounds);
        if (isFreeAt(oc.x, oc.y, o.width, o.height, placed, bounds, Math.max(0, Math.min(gap, 8)))) {
            placed.push({ id: o.id, ...oc });
        } else {
            const slot = findBestSlot(
                { width: o.width, height: o.height },
                placed,
                bounds,
                gap,
                { x: oc.x, y: oc.y }
            );
            placed.push({ id: o.id, x: slot.x, y: slot.y, width: o.width, height: o.height });
            if (slot.x !== Math.round(o.x) || slot.y !== Math.round(o.y)) {
                displaced[o.id] = { x: slot.x, y: slot.y };
            }
        }
    }

    // Extreme-tight-screen safety net (e.g. 1024x600 with wide cards): if a drop
    // left any overlap after pushing, pack cleanly into the bento grid!
    let hasOverlap = false;
    for (let i = 0; i < placed.length && !hasOverlap; i++) {
        for (let j = i + 1; j < placed.length; j++) {
            if (rectsOverlap(placed[i], placed[j], 0)) {
                hasOverlap = true;
                break;
            }
        }
    }
    if (hasOverlap) {
        const packed = computeAutoSpacedLayout(placed, bounds, gap, placed.map(p => p.id));
        const nextDisplaced = {};
        for (const o of others) {
            const p = packed[o.id];
            if (p && (p.x !== Math.round(o.x) || p.y !== Math.round(o.y)))
                nextDisplaced[o.id] = p;
        }
        return { moving: packed[movingId], displaced: nextDisplaced };
    }

    return {
        moving: { x: movingClamped.x, y: movingClamped.y },
        displaced,
    };
}

export const DEFAULT_WIDGET_ORDER = ['calendar', 'worldClock', 'weather', 'vitals', 'media', 'notes', 'spotlight'];

/**
 * Normalizes a saved order array so every visible id appears exactly once.
 */
export function normalizeWidgetOrder(order, visibleIds) {
    const allowed = new Set(visibleIds);
    const out = [];
    if (Array.isArray(order)) {
        for (const id of order) {
            if (allowed.has(id) && !out.includes(id))
                out.push(id);
        }
    }
    for (const id of DEFAULT_WIDGET_ORDER) {
        if (allowed.has(id) && !out.includes(id))
            out.push(id);
    }
    for (const id of visibleIds) {
        if (!out.includes(id))
            out.push(id);
    }
    return out;
}

/**
 * One-click, 100% idempotent macOS bento-style packer!
 * Packs all visible widgets into clean, balanced, gap-aligned rows (556px cluster
 * width = 176 + 14 + 366). Respects custom `orderOverride` so mobile-style arrow
 * moves automatically persist and reflow everything cleanly.
 */
export function computeAutoSpacedLayout(entries, bounds, gap = 14, orderOverride = null) {
    if (!entries || entries.length === 0)
        return {};

    const visibleIds = entries.map(e => e.id);
    const effectiveOrder = normalizeWidgetOrder(orderOverride, visibleIds);
    const rank = id => effectiveOrder.indexOf(id);
    const sorted = [...entries].sort((a, b) => rank(a.id) - rank(b.id));

    const availW = Math.max(200, bounds.maxX - bounds.minX);
    const widestItem = Math.max(...sorted.map(e => e.width));
    const shelfWidth = Math.min(availW, Math.max(widestItem, 556 + Math.max(0, gap - 14)));

    const result = {};
    const placed = [];
    let colStartX = bounds.minX;
    let cursorX = colStartX;
    let cursorY = bounds.minY;
    let rowHeight = 0;
    let colMaxW = 0;

    for (const item of sorted) {
        const neededW = (cursorX - colStartX) + item.width;
        if (cursorX > colStartX && neededW > shelfWidth) {
            colMaxW = Math.max(colMaxW, cursorX - colStartX - gap);
            cursorX = colStartX;
            cursorY += rowHeight + gap;
            rowHeight = 0;
        }

        if (cursorY > bounds.minY && cursorY + item.height > bounds.maxY) {
            colStartX += Math.max(colMaxW, shelfWidth) + gap;
            cursorX = colStartX;
            cursorY = bounds.minY;
            rowHeight = 0;
            colMaxW = 0;
        }

        const x = Math.round(Math.max(bounds.minX, Math.min(bounds.maxX - item.width, cursorX)));
        const y = Math.round(Math.max(bounds.minY, Math.min(bounds.maxY - item.height, cursorY)));
        const rect = { id: item.id, x, y, width: item.width, height: item.height };

        if (placed.some(p => rectsOverlap(rect, p, 0))) {
            const slot = findBestSlot({ width: item.width, height: item.height }, placed, bounds, gap, { x, y });
            rect.x = slot.x;
            rect.y = slot.y;
        }

        placed.push(rect);
        result[item.id] = { x: rect.x, y: rect.y };
        cursorX = rect.x + item.width + gap;
        rowHeight = Math.max(rowHeight, item.height);
    }

    return result;
}

/**
 * Computes mobile-style directional moves ('left' | 'right' | 'up' | 'down')
 * using the actual rendered bento layout so up/down jump cleanly between rows
 * and left/right step cleanly along the grid.
 * Returns { order, positions, moved }.
 */
export function moveWidgetByDirection(entries, order, widgetId, direction, bounds, gap = 14) {
    const visibleIds = entries.map(e => e.id);
    const curOrder = normalizeWidgetOrder(order, visibleIds);
    const curIdx = curOrder.indexOf(widgetId);
    if (curIdx < 0 || curOrder.length <= 1) {
        return {
            order: curOrder,
            positions: computeAutoSpacedLayout(entries, bounds, gap, curOrder),
            moved: false,
        };
    }

    const curLayout = computeAutoSpacedLayout(entries, bounds, gap, curOrder);
    const byId = new Map(entries.map(e => [e.id, e]));
    const me = byId.get(widgetId);
    const mePos = curLayout[widgetId];
    const meCx = mePos.x + me.width / 2;
    const meCy = mePos.y + me.height / 2;

    let targetIdx = curIdx;

    if (direction === 'left') {
        targetIdx = Math.max(0, curIdx - 1);
    } else if (direction === 'right') {
        targetIdx = Math.min(curOrder.length - 1, curIdx + 1);
    } else if (direction === 'up' || direction === 'down') {
        // Find the closest widget strictly in the row above/below
        let bestId = null;
        let bestScore = Infinity;
        for (const otherId of curOrder) {
            if (otherId === widgetId) continue;
            const o = byId.get(otherId);
            const oPos = curLayout[otherId];
            const oCx = oPos.x + o.width / 2;
            const oCy = oPos.y + o.height / 2;
            const dy = direction === 'up' ? (meCy - oCy) : (oCy - meCy);
            if (dy <= 40) continue; // Same row or opposite direction
            const score = dy * 1.4 + Math.abs(meCx - oCx);
            if (score < bestScore) {
                bestScore = score;
                bestId = otherId;
            }
        }
        if (bestId !== null)
            targetIdx = curOrder.indexOf(bestId);
    }

    if (targetIdx === curIdx) {
        return { order: curOrder, positions: curLayout, moved: false };
    }

    const nextOrder = [...curOrder];
    const [removed] = nextOrder.splice(curIdx, 1);
    nextOrder.splice(targetIdx, 0, removed);

    return {
        order: nextOrder,
        positions: computeAutoSpacedLayout(entries, bounds, gap, nextOrder),
        moved: true,
    };
}

export function getAvailableDirections(entries, order, widgetId, bounds, gap = 14) {
    const dirs = { up: false, down: false, left: false, right: false };
    for (const d of ['up', 'down', 'left', 'right']) {
        dirs[d] = moveWidgetByDirection(entries, order, widgetId, d, bounds, gap).moved;
    }
    return dirs;
}
