/**
 * SVG-заглушки для демо-объявлений: силуэт автомобиля по типу кузова и цвету.
 * Никаких внешних ресурсов — изображение генерируется на лету.
 */

interface Shape {
  body: string;
  glass: string;
  wheelX: [number, number];
  wheelY: number;
  wheelR: number;
}

const SHAPES: Record<string, Shape> = {
  седан: {
    body: 'M100 420 L112 362 Q128 330 210 318 L292 306 L360 238 Q430 214 510 240 L596 304 Q676 316 704 358 L716 420 L716 448 L100 448 Z',
    glass: 'M326 304 L376 254 Q432 236 496 256 L560 304 Z',
    wheelX: [228, 612],
    wheelY: 448,
    wheelR: 44,
  },
  лифтбек: {
    body: 'M100 420 L112 362 Q128 330 210 318 L292 306 L360 238 Q440 216 540 236 L628 300 Q690 316 708 360 L716 420 L716 448 L100 448 Z',
    glass: 'M326 304 L376 254 Q446 238 528 254 L596 304 Z',
    wheelX: [228, 612],
    wheelY: 448,
    wheelR: 44,
  },
  хэтчбек: {
    body: 'M110 420 L122 360 Q140 326 220 314 L300 302 L366 232 Q440 210 540 232 L640 300 Q690 320 700 364 L708 420 L708 448 L110 448 Z',
    glass: 'M330 300 L380 248 Q446 230 528 248 L606 300 Z',
    wheelX: [232, 608],
    wheelY: 448,
    wheelR: 44,
  },
  универсал: {
    body: 'M100 420 L112 362 Q128 330 210 318 L292 306 L360 240 Q440 220 600 236 L668 300 Q700 320 708 362 L714 420 L714 448 L100 448 Z',
    glass: 'M326 304 L376 256 Q446 240 588 254 L640 304 Z',
    wheelX: [228, 612],
    wheelY: 448,
    wheelR: 44,
  },
  купе: {
    body: 'M96 424 L110 372 Q130 338 220 326 L310 314 L390 262 Q460 246 540 272 L640 322 Q694 334 712 372 L720 424 L720 448 L96 448 Z',
    glass: 'M344 312 L400 276 Q458 262 526 284 L596 318 Z',
    wheelX: [226, 610],
    wheelY: 448,
    wheelR: 46,
  },
  внедорожник: {
    body: 'M96 410 L108 330 Q124 300 210 292 L286 286 L348 206 Q430 184 540 204 L628 280 Q700 292 716 334 L722 410 L722 456 L96 456 Z',
    glass: 'M316 284 L364 222 Q432 204 524 220 L592 284 Z',
    wheelX: [220, 620],
    wheelY: 458,
    wheelR: 52,
  },
  минивэн: {
    body: 'M92 412 L104 330 Q120 300 200 290 L270 282 L330 196 Q440 176 600 196 L690 262 Q716 300 722 340 L726 412 L726 456 L92 456 Z',
    glass: 'M306 280 L350 214 Q446 198 588 214 L654 280 Z',
    wheelX: [216, 624],
    wheelY: 458,
    wheelR: 48,
  },
  пикап: {
    body: 'M92 412 L104 352 Q120 326 200 320 L300 314 L356 232 Q430 212 520 236 L560 300 L720 304 L726 412 L726 456 L92 456 Z',
    glass: 'M334 312 L378 250 Q432 234 504 252 L540 312 Z',
    wheelX: [220, 620],
    wheelY: 458,
    wheelR: 52,
  },
  фургон: {
    body: 'M90 412 L100 300 Q110 220 200 200 L620 196 Q700 210 716 290 L724 412 L724 456 L90 456 Z',
    glass: 'M130 300 Q150 240 220 228 L330 226 L330 300 Z',
    wheelX: [216, 624],
    wheelY: 458,
    wheelR: 48,
  },
};

const BACKGROUNDS: [string, string][] = [
  ['#e0e7ff', '#f8fafc'],
  ['#dcfce7', '#f8fafc'],
  ['#fef3c7', '#f8fafc'],
];

const VIEW_LABELS: Record<string, string> = {
  '1': 'вид сбоку',
  '2': 'общий вид',
  '3': 'детали',
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function first(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

export function demoPhotoSvg(_file: string, query: Record<string, unknown>): string {
  const rawColor = first(query.color);
  const color = /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : '#64748b';
  const shape = SHAPES[first(query.body)] ?? SHAPES['седан'];
  const label = escapeXml(first(query.label).slice(0, 48) || 'Демо-автомобиль');
  const view = first(query.view) || '1';
  const [bgFrom, bgTo] = BACKGROUNDS[(Number(view) - 1 + 300) % BACKGROUNDS.length] ?? BACKGROUNDS[0];
  const viewLabel = escapeXml(VIEW_LABELS[view] ?? 'вид');

  const wheel = (cx: number) =>
    `<circle cx="${cx}" cy="${shape.wheelY}" r="${shape.wheelR}" fill="#111827"/>` +
    `<circle cx="${cx}" cy="${shape.wheelY}" r="${Math.round(shape.wheelR * 0.45)}" fill="#9ca3af"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600" role="img" aria-label="${label}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${bgFrom}"/>
      <stop offset="1" stop-color="${bgTo}"/>
    </linearGradient>
  </defs>
  <rect width="800" height="600" fill="url(#bg)"/>
  <ellipse cx="410" cy="${shape.wheelY + shape.wheelR - 6}" rx="330" ry="22" fill="#0f172a" fill-opacity="0.14"/>
  <g transform="translate(0 -10)">
    <path d="${shape.body}" fill="${color}" stroke="#0f172a" stroke-opacity="0.3" stroke-width="3" stroke-linejoin="round"/>
    <path d="${shape.glass}" fill="#e0f2fe" fill-opacity="0.9" stroke="#0f172a" stroke-opacity="0.2" stroke-width="2"/>
    ${wheel(shape.wheelX[0])}
    ${wheel(shape.wheelX[1])}
  </g>
  <text x="40" y="72" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="38" font-weight="700" fill="#0f172a">${label}</text>
  <text x="40" y="566" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="20" fill="#475569">Демо-изображение · ${viewLabel}</text>
</svg>`;
}
