/**
 * Pure 2D free-grid layout engine for Pane desktop widgets.
 * Every widget occupies exact (col, row, colSpan, rowSpan) grid cells:
 *   - Move Up / Down / Left / Right into ANY empty cell (corner triangle, L-shape,
 *     right edge, bottom edge — anywhere on the screen!).
 *   - Collisions cleanly swap or push neighbors to the nearest free cell.
 *   - Zero overlaps, 100% deterministic, 1-click idempotent Tidy Up.
 */

export const DEFAULT_WIDGET_ORDER = ['calendar', 'worldClock', 'weather', 'vitals', 'media', 'notes', 'spotlight'];

export const WIDGET_SPANS = {
    calendar: { colSpan: 1, rowSpan: 1 },
    worldClock: { colSpan: 2, rowSpan: 1 },
    weather: { colSpan: 2, rowSpan: 1 },
    vitals: { colSpan: 1, rowSpan: 1 },
    media: { colSpan: 1, rowSpan: 1 },
    notes: { colSpan: 1, rowSpan: 1 },
    spotlight: { colSpan: 2, rowSpan: 1 },
};

export function cellsOverlap(a, b) {
    return (
        a.col < b.col + b.colSpan &&
        a.col + a.colSpan > b.col &&
        a.row < b.row + b.rowSpan &&
        a.row + a.rowSpan > b.row
    );
}

export function computeGridMetrics(bounds, unit, gap) {
    const step = Math.max(40, unit + gap);
    const cols = Math.max(2, Math.floor((bounds.width + gap) / step));
    const rows = Math.max(2, Math.floor((bounds.height + gap) / step));
    return { cols, rows, unit, gap, step, originX: bounds.minX, originY: bounds.minY };
}

export function cellToPixel(cell, metrics, widgetHeight = null) {
    const w = cell.colSpan * metrics.unit + (cell.colSpan - 1) * metrics.gap;
    const hFull = cell.rowSpan * metrics.unit + (cell.rowSpan - 1) * metrics.gap;
    const x = Math.round(metrics.originX + cell.col * metrics.step);
    let y = Math.round(metrics.originY + cell.row * metrics.step);
    let h = hFull;
    if (widgetHeight !== null && widgetHeight < hFull) {
        h = Math.round(widgetHeight);
        y += Math.round((hFull - h) / 2);
    }
    return { x, y, width: Math.round(w), height: Math.round(h) };
}

export function pixelToNearestCell(x, y, span, metrics) {
    const rawCol = Math.round((x - metrics.originX) / metrics.step);
    const rawRow = Math.round((y - metrics.originY) / metrics.step);
    return {
        col: Math.max(0, Math.min(metrics.cols - span.colSpan, rawCol)),
        row: Math.max(0, Math.min(metrics.rows - span.rowSpan, rawRow)),
        colSpan: span.colSpan,
        rowSpan: span.rowSpan,
    };
}

function isCellFree(col, row, colSpan, rowSpan, placed, cols, rows) {
    if (col < 0 || row < 0 || col + colSpan > cols || row + rowSpan > rows)
        return false;
    const cand = { col, row, colSpan, rowSpan };
    for (const p of placed) {
        if (cellsOverlap(cand, p))
            return false;
    }
    return true;
}

export function findNearestFreeCell(span, targetCol, targetRow, placed, cols, rows) {
    const clampedC = Math.max(0, Math.min(cols - span.colSpan, targetCol));
    const clampedR = Math.max(0, Math.min(rows - span.rowSpan, targetRow));
    if (isCellFree(clampedC, clampedR, span.colSpan, span.rowSpan, placed, cols, rows))
        return { col: clampedC, row: clampedR };

    let best = null;
    let bestScore = Infinity;
    for (let r = 0; r + span.rowSpan <= rows; r++) {
        for (let c = 0; c + span.colSpan <= cols; c++) {
            if (!isCellFree(c, r, span.colSpan, span.rowSpan, placed, cols, rows))
                continue;
            const score = Math.abs(c - clampedC) + Math.abs(r - clampedR) + r * 0.01 + c * 0.001;
            if (score < bestScore) {
                bestScore = score;
                best = { col: c, row: r };
            }
        }
    }
    return best ?? { col: clampedC, row: clampedR };
}

/**
 * Clean, deterministic 1-click bento grid layout (3 columns wide = 556px cluster).
 * Always 100% idempotent!
 */
export function packGridBento(visibleIds, cols, rows, orderOverride = null) {
    const allowed = new Set(visibleIds);
    const ordered = [];
    if (Array.isArray(orderOverride)) {
        for (const id of orderOverride) {
            if (allowed.has(id) && !ordered.includes(id))
                ordered.push(id);
        }
    }
    for (const id of DEFAULT_WIDGET_ORDER) {
        if (allowed.has(id) && !ordered.includes(id))
            ordered.push(id);
    }
    for (const id of visibleIds) {
        if (!ordered.includes(id))
            ordered.push(id);
    }

    const clusterCols = Math.min(cols, 3);
    const placed = [];
    const result = {};

    for (const id of ordered) {
        const span = WIDGET_SPANS[id] ?? { colSpan: 1, rowSpan: 1 };
        const effSpan = {
            colSpan: Math.min(span.colSpan, cols),
            rowSpan: Math.min(span.rowSpan, rows),
        };

        // Scan top-to-bottom, left-to-right inside the neat 3-column bento cluster first
        let found = null;
        for (let r = 0; r + effSpan.rowSpan <= rows && !found; r++) {
            for (let c = 0; c + effSpan.colSpan <= Math.min(cols, clusterCols); c++) {
                if (isCellFree(c, r, effSpan.colSpan, effSpan.rowSpan, placed, cols, rows)) {
                    found = { col: c, row: r };
                    break;
                }
            }
        }
        // If cluster is full (e.g., short laptop screen), expand into next columns
        if (!found) {
            for (let c = 0; c + effSpan.colSpan <= cols && !found; c++) {
                for (let r = 0; r + effSpan.rowSpan <= rows; r++) {
                    if (isCellFree(c, r, effSpan.colSpan, effSpan.rowSpan, placed, cols, rows)) {
                        found = { col: c, row: r };
                        break;
                    }
                }
            }
        }
        if (!found)
            found = { col: 0, row: 0 };

        const cell = { id, col: found.col, row: found.row, colSpan: effSpan.colSpan, rowSpan: effSpan.rowSpan };
        placed.push(cell);
        result[id] = { col: cell.col, row: cell.row, colSpan: cell.colSpan, rowSpan: cell.rowSpan };
    }

    return result;
}

/**
 * Ensures every visible widget sits in a valid, non-overlapping grid cell.
 */
export function resolveGridCells(desiredCells, visibleIds, cols, rows) {
    const placed = [];
    const result = {};

    for (const id of visibleIds) {
        const span = WIDGET_SPANS[id] ?? { colSpan: 1, rowSpan: 1 };
        const effSpan = {
            colSpan: Math.min(span.colSpan, cols),
            rowSpan: Math.min(span.rowSpan, rows),
        };
        const d = desiredCells?.[id];
        if (d && Number.isInteger(d.col) && Number.isInteger(d.row) &&
            isCellFree(d.col, d.row, effSpan.colSpan, effSpan.rowSpan, placed, cols, rows)) {
            const cell = { id, col: d.col, row: d.row, ...effSpan };
            placed.push(cell);
            result[id] = { col: cell.col, row: cell.row, ...effSpan };
        } else {
            const targetC = Number.isInteger(d?.col) ? d.col : 0;
            const targetR = Number.isInteger(d?.row) ? d.row : 0;
            const slot = findNearestFreeCell(effSpan, targetC, targetR, placed, cols, rows);
            const cell = { id, col: slot.col, row: slot.row, ...effSpan };
            placed.push(cell);
            result[id] = { col: cell.col, row: cell.row, ...effSpan };
        }
    }

    // Final safety check: if anything still overlaps on a tiny screen, repack cleanly
    for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
            if (cellsOverlap(placed[i], placed[j]))
                return packGridBento(visibleIds, cols, rows);
        }
    }

    return result;
}

/**
 * Moves a widget 1 exact grid cell in any direction ('up' | 'down' | 'left' | 'right'),
 * including freely into EMPTY space so you can form corner triangles, L-shapes,
 * bottom-right clusters, etc.
 * If the destination cell is occupied, smoothly swaps/nudges neighbors with zero overlaps!
 */
export function moveGridWidget(cells, widgetId, direction, cols, rows) {
    const me = cells[widgetId];
    if (!me)
        return { cells, moved: false };

    const deltas = {
        up: [0, -1],
        down: [0, 1],
        left: [-1, 0],
        right: [1, 0],
    };
    const d = deltas[direction];
    if (!d)
        return { cells, moved: false };

    const [dc, dr] = d;
    const targetCol = Math.max(0, Math.min(cols - me.colSpan, me.col + dc));
    const targetRow = Math.max(0, Math.min(rows - me.rowSpan, me.row + dr));
    if (targetCol === me.col && targetRow === me.row)
        return { cells, moved: false };

    const movedMe = { id: widgetId, col: targetCol, row: targetRow, colSpan: me.colSpan, rowSpan: me.rowSpan };
    const placed = [movedMe];
    const nextCells = { [widgetId]: { col: targetCol, row: targetRow, colSpan: me.colSpan, rowSpan: me.rowSpan } };

    const others = Object.entries(cells)
        .filter(([id]) => id !== widgetId)
        .map(([id, c]) => ({ id, ...c }));

    // Put non-overlapping neighbors in place first so they stay completely still!
    const colliding = [];
    for (const o of others) {
        if (!cellsOverlap(movedMe, o)) {
            placed.push(o);
            nextCells[o.id] = { col: o.col, row: o.row, colSpan: o.colSpan, rowSpan: o.rowSpan };
        } else {
            colliding.push(o);
        }
    }

    // Try nudging each colliding neighbor OPPOSITE the move direction (natural swap!)
    // then fall back to nearest free cell on the grid.
    for (const o of colliding) {
        const swapCol = o.col - dc * me.colSpan;
        const swapRow = o.row - dr * me.rowSpan;
        let slot = null;
        if (isCellFree(swapCol, swapRow, o.colSpan, o.rowSpan, placed, cols, rows)) {
            slot = { col: swapCol, row: swapRow };
        } else if (isCellFree(o.col + dc, o.row + dr, o.colSpan, o.rowSpan, placed, cols, rows)) {
            slot = { col: o.col + dc, row: o.row + dr };
        } else {
            slot = findNearestFreeCell(o, o.col, o.row, placed, cols, rows);
        }
        const placedO = { id: o.id, col: slot.col, row: slot.row, colSpan: o.colSpan, rowSpan: o.rowSpan };
        placed.push(placedO);
        nextCells[o.id] = { col: placedO.col, row: placedO.row, colSpan: placedO.colSpan, rowSpan: placedO.rowSpan };
    }

    // Final guarantee: zero overlaps
    for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
            if (cellsOverlap(placed[i], placed[j])) {
                return {
                    cells: packGridBento(Object.keys(cells), cols, rows),
                    moved: true,
                };
            }
        }
    }

    return { cells: nextCells, moved: true };
}

/**
 * Arrow availability reflects actual SCREEN edges so you can freely move widgets
 * down, right, left, or up into ANY empty grid cell on your desktop!
 */
export function getAvailableGridDirections(cell, cols, rows) {
    if (!cell)
        return { up: false, down: false, left: false, right: false };
    return {
        left: cell.col > 0,
        right: cell.col + cell.colSpan < cols,
        up: cell.row > 0,
        down: cell.row + cell.rowSpan < rows,
    };
}
