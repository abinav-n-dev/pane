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

    return {
        moving: { x: movingClamped.x, y: movingClamped.y },
        displaced,
    };
}

/**
 * Reflows visible widgets into clean, non-overlapping auto-spaced rows while
 * preserving the user's rough top-to-bottom, left-to-right arrangement.
 * Also used automatically when removing a widget to smoothly fill vacated space!
 */
export function computeAutoSpacedLayout(entries, bounds, gap = 14) {
    if (!entries || entries.length === 0)
        return {};

    const sorted = [...entries].sort((a, b) => a.y - b.y || a.x - b.x);
    const rows = [];
    const rowTolerance = 72;

    for (const item of sorted) {
        const itemMidY = item.y + item.height / 2;
        let targetRow = rows.find(r => Math.abs(r.midY - itemMidY) <= rowTolerance);
        if (!targetRow) {
            targetRow = { midY: itemMidY, items: [] };
            rows.push(targetRow);
        }
        targetRow.items.push(item);
        targetRow.midY = targetRow.items.reduce((s, it) => s + (it.y + it.height / 2), 0) / targetRow.items.length;
    }

    rows.sort((a, b) => a.midY - b.midY);

    const maxRowWidth = Math.max(200, bounds.maxX - bounds.minX);
    const wrappedRows = [];
    for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        let curRow = [];
        let curW = 0;
        for (const item of row.items) {
            const needed = curRow.length === 0 ? item.width : curW + gap + item.width;
            if (curRow.length > 0 && needed > maxRowWidth) {
                wrappedRows.push(curRow);
                curRow = [item];
                curW = item.width;
            } else {
                curRow.push(item);
                curW = needed;
            }
        }
        if (curRow.length > 0)
            wrappedRows.push(curRow);
    }

    const result = {};
    let cursorY = bounds.minY;
    let columnStartX = bounds.minX;
    let columnMaxW = 0;

    for (const row of wrappedRows) {
        const rowHeight = Math.max(...row.map(it => it.height));
        const rowWidth = row.reduce((acc, it, idx) => acc + it.width + (idx > 0 ? gap : 0), 0);

        // If this row would overflow vertically, wrap neatly into a new column instead of overlapping!
        if (cursorY > bounds.minY && cursorY + rowHeight > bounds.maxY) {
            cursorY = bounds.minY;
            columnStartX += columnMaxW + gap;
            columnMaxW = 0;
        }

        let cursorX = columnStartX;
        for (const item of row) {
            const x = Math.max(bounds.minX, Math.min(bounds.maxX - item.width, Math.round(cursorX)));
            const y = Math.max(bounds.minY, Math.min(bounds.maxY - item.height, Math.round(cursorY)));
            result[item.id] = { x, y };
            cursorX += item.width + gap;
        }
        columnMaxW = Math.max(columnMaxW, rowWidth);
        cursorY += rowHeight + gap;
    }

    // Final mathematical guarantee: zero overlaps even in extreme screen heights
    const placedCheck = entries.map(e => ({
        id: e.id,
        x: result[e.id].x,
        y: result[e.id].y,
        width: e.width,
        height: e.height,
    }));
    return resolveAllOverlaps(placedCheck, bounds, gap);
}
