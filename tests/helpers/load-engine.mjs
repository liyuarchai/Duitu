import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { TextDecoder, TextEncoder } from 'node:util';

const root = path.resolve(import.meta.dirname, '..', '..');

export function readHtml() {
  return fs.readFileSync(path.join(root, 'design', 'design5', 'index.html'), 'utf8');
}

export function loadEngine() {
  const html = readHtml();
  const match = html.match(/<script>\s*'use strict';([\s\S]*?)<\/script>/);
  if (!match) throw new Error('未找到内嵌应用脚本');
  const source = match[1].replace(/\ninit\(\);\s*$/, '');
  const storage = new Map();
  const context = vm.createContext({
    console,
    crypto: webcrypto,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    Blob,
    DecompressionStream,
    Response,
    URL,
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); }
    },
    window: { innerWidth: 1440 }
  });
  vm.runInContext(source, context, { filename: 'design/design5/index.html' });
  vm.runInContext(fs.readFileSync(path.join(root, 'design', 'design5', 'r3-inspector.js'), 'utf8'), context, { filename: 'design/design5/r3-inspector.js' });
  return {
    html,
    context,
    eval(code) {
      return vm.runInContext(code, context);
    }
  };
}

export function makePdf({ pageTexts, encrypted = false, noText = false }) {
  const pages = pageTexts.map((text, pageIndex) => ({ text, pageIndex }));
  const objects = [];
  const pageIds = pages.map((_, index) => 3 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`;
  for (let index = 0; index < pages.length; index++) {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const content = noText || !pages[index].text
      ? ''
      : `BT /F1 12 Tf 1 0 0 1 100 760 Tm ${pdfString(pages[index].text)} Tj ET`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}\nendstream`;
  }
  let body = '%PDF-1.4\n';
  for (let id = 1; id < objects.length; id++) {
    if (!objects[id]) continue;
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  if (encrypted) body += '5 0 obj\n<< /Filter /Standard >>\nendobj\n';
  return new TextEncoder().encode(body + 'trailer\n<< /Root 1 0 R >>\n%%EOF\n');
}

function pdfString(text) {
  const lines = text.split('\n');
  return lines.map(line => `(${line.replace(/([()\\])/g, '\\$1')}) Tj 0 -20 Td`).join(' ');
}

export function textPdfAsset(text, name = 'drawing.pdf', extra = {}) {
  return {
    name,
    type: 'application/pdf',
    size: 1,
    bytes: makePdf({ pageTexts: [text], ...extra })
  };
}

export function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.bytes || file.data || '');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

export function makeXlsx(rows) {
  const xmlRows = rows.map((row, rowIndex) => {
    const cells = row.map((value, columnIndex) => {
      const ref = `${columnName(columnIndex)}${rowIndex + 1}`;
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  const sheet = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xmlRows}</sheetData></worksheet>`);
  return makeZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types/>' },
    { name: 'xl/worksheets/sheet1.xml', bytes: sheet }
  ]);
}

function columnName(index) {
  let name = '';
  let value = index + 1;
  while (value) {
    const rem = (value - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
