// The downloadable receipt, drawn at 2× with the canvas API (spec 9.2). System monospace only.
import {
  BARCODE_WIDTH,
  barcodeBars,
  MARKS,
  type ReceiptView,
  usesMark,
  type ViewItem,
} from '../lib/receipt-view';

const SCALE = 2;
const WIDTH = 480;
const PAD = 32;
const LINE = 24;
const PAPER = '#faf7f0';
const INK = '#111111';
const MUTED = '#55514a';
const KEPT = '#0f7b3e';
const VOID = '#c62828';
const MONO = 'ui-monospace, "Cascadia Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const RIGHT = WIDTH - PAD;
const MARK_WIDTH = 56;
const USES_WIDTH = 72;

function fit(context: CanvasRenderingContext2D, text: string, width: number): string {
  if (context.measureText(text).width <= width) return text;
  const letters = Array.from(text);
  while (letters.length > 0 && context.measureText(`${letters.join('')}…`).width > width) letters.pop();
  return `${letters.join('')}…`;
}

export function receiptImage(
  view: ReceiptView,
  hash: Uint8Array,
  nameOf: (item: ViewItem) => string,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const height = 300 + view.items.length * LINE + (view.more > 0 ? LINE : 0) + view.totals.length * LINE;
  canvas.width = WIDTH * SCALE;
  canvas.height = height * SCALE;
  const context = canvas.getContext('2d');
  if (!context) return canvas;
  context.scale(SCALE, SCALE);
  context.fillStyle = PAPER;
  context.fillRect(0, 0, WIDTH, height);
  context.textBaseline = 'middle';

  let y = PAD;
  const font = (size: number, bold = false) => {
    context.font = `${bold ? '700 ' : ''}${size}px ${MONO}`;
  };
  const write = (text: string, x: number, align: CanvasTextAlign, color = INK) => {
    context.fillStyle = color;
    context.textAlign = align;
    context.fillText(text, x, y);
  };
  const centre = (text: string, color = INK) =>
    write(fit(context, text, WIDTH - 2 * PAD), WIDTH / 2, 'center', color);
  const rule = () => {
    y += 8;
    context.strokeStyle = MUTED;
    context.lineWidth = 2;
    context.setLineDash([6, 4]);
    context.beginPath();
    context.moveTo(PAD, y);
    context.lineTo(RIGHT, y);
    context.stroke();
    context.setLineDash([]);
    y += 24;
  };

  font(18, true);
  centre('KEEPRATE · SKILL RECEIPT');
  y += LINE;
  font(14);
  centre(`~/.claude · last ${view.window} days`, MUTED);
  y += 12;
  rule();

  for (const item of view.items) {
    font(14);
    write(fit(context, nameOf(item), RIGHT - PAD - MARK_WIDTH - USES_WIDTH), PAD, 'left');
    write(usesMark(item), RIGHT - MARK_WIDTH, 'right');
    font(14, true);
    if (item.state === 'void') {
      context.save();
      context.translate(RIGHT - 24, y);
      context.rotate((-7 * Math.PI) / 180);
      context.strokeStyle = VOID;
      context.lineWidth = 2;
      context.strokeRect(-23, -10, 46, 20);
      context.fillStyle = VOID;
      context.textAlign = 'center';
      context.fillText(MARKS.void, 0, 1);
      context.restore();
    } else {
      write(MARKS[item.state], RIGHT, 'right', item.state === 'kept' ? KEPT : MUTED);
    }
    y += LINE;
  }
  if (view.more > 0) {
    font(14);
    centre(`+ ${view.more} more skills`, MUTED);
    y += LINE;
  }
  rule();

  for (const [label, value] of view.totals) {
    font(14);
    write(label, PAD, 'left');
    font(14, true);
    write(value, RIGHT, 'right');
    y += LINE;
  }
  rule();

  font(14, true);
  centre(view.footerLine);
  y += 20;
  context.fillStyle = INK;
  const offset = (WIDTH - BARCODE_WIDTH) / 2;
  for (const bar of barcodeBars(hash)) context.fillRect(offset + bar.x, y, bar.w, 40);
  y += 64;
  font(13);
  centre(`${view.host} · npx keeprate-cli`, MUTED);
  return canvas;
}
