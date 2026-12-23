import type { SvgCanvasDocument, SvgElementNode } from './types';

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Generates an SVG star polygon in a 0..100 local coordinate box.
 */
export function createStarPoints(spikes = 5, outerRadius = 48, innerRadius = 21): string {
  const cx = 50;
  const cy = 50;
  const pts: string[] = [];
  const step = Math.PI / spikes;
  let rot = -Math.PI / 2;

  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerRadius : innerRadius;
    const px = cx + Math.cos(rot) * r;
    const py = cy + Math.sin(rot) * r;
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
    rot += step;
  }

  return pts.join(' ');
}

/**
 * Generates a regular polygon (e.g. triangle, hexagon) in a 0..100 local box.
 */
export function createPolygonPoints(sides = 6, radius = 46, rotationDeg = -90): string {
  const cx = 50;
  const cy = 50;
  const pts: string[] = [];
  const rotRad = (rotationDeg * Math.PI) / 180;
  for (let i = 0; i < sides; i++) {
    const angle = rotRad + (i * 2 * Math.PI) / sides;
    const px = cx + Math.cos(angle) * radius;
    const py = cy + Math.sin(angle) * radius;
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
  }
  return pts.join(' ');
}

/**
 * Simplifies raw pointer points by minimum distance and converts them
 * into a smooth quadratic-Bezier SVG path normalized to a 0..100 localBox,
 * returning the bounding box + normalized path string.
 */
export function buildFreehandPathNode(
  rawPoints: Point2D[],
): { x: number; y: number; width: number; height: number; d: string; localBox: { width: number; height: number } } | null {
  if (rawPoints.length < 2) return null;

  // Subsample points with minimum 4px distance
  const filtered: Point2D[] = [rawPoints[0]];
  for (let i = 1; i < rawPoints.length; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = rawPoints[i];
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (dist >= 4 || i === rawPoints.length - 1) {
      filtered.push(curr);
    }
  }

  if (filtered.length < 2) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of filtered) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const width = Math.max(24, maxX - minX);
  const height = Math.max(24, maxY - minY);

  const norm = (p: Point2D): Point2D => ({
    x: ((p.x - minX) / width) * 100,
    y: ((p.y - minY) / height) * 100,
  });

  const pts = filtered.map(norm);
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;

  if (pts.length === 2) {
    d += ` L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) / 2;
      const midY = (pts[i].y + pts[i + 1].y) / 2;
      d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
    }
    const last = pts[pts.length - 1];
    d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  }

  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.round(width),
    height: Math.round(height),
    d,
    localBox: { width: 100, height: 100 },
  };
}

/**
 * Parses an external SVG string into SvgElementNode[] placed nicely on the 1000x620 canvas.
 */
export function importSvgString(svgText: string, startIdCounter = 1): SvgElementNode[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const svgEl = doc.querySelector('svg');
  if (!svgEl) return [];

  const vbAttr = svgEl.getAttribute('viewBox');
  let vbX = 0;
  let vbY = 0;
  let vbW = Number(svgEl.getAttribute('width')) || 400;
  let vbH = Number(svgEl.getAttribute('height')) || 400;

  if (vbAttr) {
    const parts = vbAttr
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts.every((n) => !Number.isNaN(n))) {
      [vbX, vbY, vbW, vbH] = parts;
    }
  }

  const targetSize = 260;
  const scale = targetSize / Math.max(vbW || 100, vbH || 100);
  const offsetX = 500 - (vbW * scale) / 2;
  const offsetY = 310 - (vbH * scale) / 2;

  const nodes: SvgElementNode[] = [];
  let idx = startIdCounter;

  const shapes = svgEl.querySelectorAll('path, rect, circle, ellipse, polygon');
  shapes.forEach((el) => {
    const tag = el.tagName.toLowerCase();
    const fill = el.getAttribute('fill') || '#7c5cff';
    const stroke = el.getAttribute('stroke') || '#ffffff';
    const strokeWidth = Number(el.getAttribute('stroke-width')) || 2;
    const opacity = Number(el.getAttribute('opacity') ?? '1');
    const actionAttr = (el.getAttribute('data-action') as SvgElementNode['action']) || 'none';

    if (tag === 'path') {
      const d = el.getAttribute('d');
      if (!d) return;
      nodes.push({
        id: `imp-${Date.now()}-${idx++}`,
        name: el.getAttribute('id') || `Path Importado ${idx}`,
        kind: 'path',
        x: Math.round(offsetX),
        y: Math.round(offsetY),
        width: Math.round(vbW * scale),
        height: Math.round(vbH * scale),
        d,
        localBox: { width: vbW || 100, height: vbH || 100 },
        fill: fill === 'none' ? 'transparent' : fill,
        stroke: stroke === 'none' ? 'transparent' : stroke,
        strokeWidth,
        opacity: Number.isNaN(opacity) ? 1 : opacity,
        fillBinding: 'custom',
        action: actionAttr,
        audioBinding: 'none',
      });
    } else if (tag === 'rect') {
      const x = (Number(el.getAttribute('x')) || 0) - vbX;
      const y = (Number(el.getAttribute('y')) || 0) - vbY;
      const w = Number(el.getAttribute('width')) || 80;
      const h = Number(el.getAttribute('height')) || 80;
      nodes.push({
        id: `imp-${Date.now()}-${idx++}`,
        name: el.getAttribute('id') || `Retângulo ${idx}`,
        kind: 'rect',
        x: Math.round(offsetX + x * scale),
        y: Math.round(offsetY + y * scale),
        width: Math.max(16, Math.round(w * scale)),
        height: Math.max(16, Math.round(h * scale)),
        rx: Number(el.getAttribute('rx')) || 8,
        fill: fill === 'none' ? 'transparent' : fill,
        stroke: stroke === 'none' ? 'transparent' : stroke,
        strokeWidth,
        opacity: Number.isNaN(opacity) ? 1 : opacity,
        fillBinding: 'custom',
        action: actionAttr,
        audioBinding: 'none',
      });
    } else if (tag === 'circle') {
      const cx = (Number(el.getAttribute('cx')) || 50) - vbX;
      const cy = (Number(el.getAttribute('cy')) || 50) - vbY;
      const r = Number(el.getAttribute('r')) || 40;
      nodes.push({
        id: `imp-${Date.now()}-${idx++}`,
        name: el.getAttribute('id') || `Círculo ${idx}`,
        kind: 'circle',
        x: Math.round(offsetX + (cx - r) * scale),
        y: Math.round(offsetY + (cy - r) * scale),
        width: Math.max(16, Math.round(r * 2 * scale)),
        height: Math.max(16, Math.round(r * 2 * scale)),
        fill: fill === 'none' ? 'transparent' : fill,
        stroke: stroke === 'none' ? 'transparent' : stroke,
        strokeWidth,
        opacity: Number.isNaN(opacity) ? 1 : opacity,
        fillBinding: 'custom',
        action: actionAttr,
        audioBinding: 'none',
      });
    } else if (tag === 'ellipse') {
      const cx = (Number(el.getAttribute('cx')) || 50) - vbX;
      const cy = (Number(el.getAttribute('cy')) || 50) - vbY;
      const rx = Number(el.getAttribute('rx')) || 40;
      const ry = Number(el.getAttribute('ry')) || 30;
      nodes.push({
        id: `imp-${Date.now()}-${idx++}`,
        name: el.getAttribute('id') || `Elipse ${idx}`,
        kind: 'ellipse',
        x: Math.round(offsetX + (cx - rx) * scale),
        y: Math.round(offsetY + (cy - ry) * scale),
        width: Math.max(16, Math.round(rx * 2 * scale)),
        height: Math.max(16, Math.round(ry * 2 * scale)),
        fill: fill === 'none' ? 'transparent' : fill,
        stroke: stroke === 'none' ? 'transparent' : stroke,
        strokeWidth,
        opacity: Number.isNaN(opacity) ? 1 : opacity,
        fillBinding: 'custom',
        action: actionAttr,
        audioBinding: 'none',
      });
    } else if (tag === 'polygon') {
      const points = el.getAttribute('points');
      if (!points) return;
      nodes.push({
        id: `imp-${Date.now()}-${idx++}`,
        name: el.getAttribute('id') || `Polígono ${idx}`,
        kind: 'polygon',
        x: Math.round(offsetX),
        y: Math.round(offsetY),
        width: Math.round(vbW * scale),
        height: Math.round(vbH * scale),
        points,
        localBox: { width: vbW || 100, height: vbH || 100 },
        fill: fill === 'none' ? 'transparent' : fill,
        stroke: stroke === 'none' ? 'transparent' : stroke,
        strokeWidth,
        opacity: Number.isNaN(opacity) ? 1 : opacity,
        fillBinding: 'custom',
        action: actionAttr,
        audioBinding: 'none',
      });
    }
  });

  return nodes;
}

/**
 * Serializes a SvgCanvasDocument into a standalone SVG string with data-action attributes.
 */
export function exportDocumentToSvg(doc: SvgCanvasDocument): string {
  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${doc.width} ${doc.height}" width="${doc.width}" height="${doc.height}">`,
    `  <rect width="${doc.width}" height="${doc.height}" fill="${doc.background}" />`,
  ];

  for (const el of doc.elements) {
    const attrs = `id="${el.id}" data-name="${el.name}" data-action="${el.action}" data-audio="${el.audioBinding}" opacity="${el.opacity}"`;
    if (el.kind === 'rect' || el.kind === 'cover') {
      lines.push(
        `  <rect ${attrs} x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="${el.rx ?? 12}" fill="${el.fill}" stroke="${el.stroke}" stroke-width="${el.strokeWidth}" />`,
      );
    } else if (el.kind === 'circle') {
      const r = Math.min(el.width, el.height) / 2;
      lines.push(
        `  <circle ${attrs} cx="${el.x + el.width / 2}" cy="${el.y + el.height / 2}" r="${r}" fill="${el.fill}" stroke="${el.stroke}" stroke-width="${el.strokeWidth}" />`,
      );
    } else if (el.kind === 'ellipse') {
      lines.push(
        `  <ellipse ${attrs} cx="${el.x + el.width / 2}" cy="${el.y + el.height / 2}" rx="${el.width / 2}" ry="${el.height / 2}" fill="${el.fill}" stroke="${el.stroke}" stroke-width="${el.strokeWidth}" />`,
      );
    } else if (el.kind === 'polygon' && el.points) {
      const lb = el.localBox ?? { width: 100, height: 100 };
      const sx = el.width / lb.width;
      const sy = el.height / lb.height;
      lines.push(
        `  <g ${attrs} transform="translate(${el.x}, ${el.y}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})"><polygon points="${el.points}" fill="${el.fill}" stroke="${el.stroke}" stroke-width="${el.strokeWidth}" vector-effect="non-scaling-stroke" /></g>`,
      );
    } else if (el.kind === 'path' && el.d) {
      const lb = el.localBox ?? { width: 100, height: 100 };
      const sx = el.width / lb.width;
      const sy = el.height / lb.height;
      lines.push(
        `  <g ${attrs} transform="translate(${el.x}, ${el.y}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})"><path d="${el.d}" fill="${el.fill}" stroke="${el.stroke}" stroke-width="${el.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" /></g>`,
      );
    } else if (el.kind === 'text') {
      lines.push(
        `  <text ${attrs} x="${el.x + el.width / 2}" y="${el.y + el.height / 2}" text-anchor="middle" dominant-baseline="central" font-size="${el.fontSize ?? 24}" fill="${el.fill}">${el.textContent ?? ''}</text>`,
      );
    }
  }

  lines.push('</svg>');
  return lines.join('\n');
}
