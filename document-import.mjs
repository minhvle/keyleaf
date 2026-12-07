import { ZipReader } from './zip-reader.mjs';

const maxEntryBytes = 12 * 1024 * 1024;
const maxTextLength = 2_000_000;
const zipOrigin = 'https://epub.invalid';
const skipped = new Set(['script', 'style', 'svg', 'math', 'template', 'noscript',
  'iframe', 'object', 'audio', 'video', 'nav', 'rp', 'rt']);
const blocks = new Set(['address', 'article', 'aside', 'blockquote', 'caption', 'dd', 'div',
  'dl', 'dt', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);

export class ImportError extends Error {}

function textCollector() {
  const chunks = [];
  let length = 0;
  return {
    add(text) {
      if (!text.trim()) return;
      length += text.length + 2;
      if (length > maxTextLength) {
        throw new ImportError('This document contains over 2 million characters. Try importing it in smaller parts.');
      }
      chunks.push(text);
    },
    result() { return chunks.join('\n\n'); }
  };
}

function items(node, name) {
  return node ? [...node.getElementsByTagNameNS('*', name)] : [];
}

function bookPath(reference, relativeTo = '') {
  if (!reference) return null;
  const base = new URL('/' + relativeTo.split('/').map(encodeURIComponent).join('/'), zipOrigin);
  const url = new URL(reference, base);
  return url.origin === zipOrigin ? decodeURIComponent(url.pathname.slice(1)) : null;
}

function decodeDocument(bytes) {
  const first = bytes[0];
  const second = bytes[1];
  let encoding = 'utf-8';
  if ((first === 255 && second === 254) || (first === 60 && second === 0)) encoding = 'utf-16le';
  if ((first === 254 && second === 255) || (first === 0 && second === 60)) encoding = 'utf-16be';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

async function readXml(archive, path) {
  const bytes = path && await archive.read(path, maxEntryBytes);
  if (!bytes) return null;
  const xml = new DOMParser().parseFromString(decodeDocument(bytes), 'application/xml');
  if (items(xml, 'parsererror').length) throw new Error('Invalid EPUB metadata.');
  return xml;
}

function chapterText(source) {
  // Template content stays inert and is never attached to the page.
  const template = document.createElement('template');
  template.innerHTML = source;
  const output = [];
  function visit(node) {
    if (node.nodeType === 3) {
      output.push(node.data.replace(/\s+/g, ' '));
      return;
    }
    const name = node.localName;
    if (node.nodeType === 1 &&
        (skipped.has(name) || node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true')) return;
    if (name === 'br' || name === 'hr') output.push('\n');
    if (blocks.has(name)) output.push('\n\n');
    for (const child of node.childNodes) visit(child);
    if (blocks.has(name)) output.push('\n\n');
  }
  // A template fragment drops the html/head/body wrapper. Remove head-only elements.
  for (const element of template.content.querySelectorAll('title, meta, link, base')) element.remove();
  visit(template.content);
  return output.join('').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function readEpub(buffer) {
  const archive = new ZipReader(buffer);
  const container = await readXml(archive, 'META-INF/container.xml');
  const packagePath = bookPath(items(container, 'rootfile')[0]?.getAttribute('full-path'));
  const packageDoc = await readXml(archive, packagePath);
  const manifest = items(packageDoc, 'manifest')[0];
  const spine = items(packageDoc, 'spine')[0];
  if (!manifest || !spine) throw new ImportError('This EPUB is missing its reading order.');
  const encryption = await readXml(archive, 'META-INF/encryption.xml');
  const encrypted = new Set(items(encryption, 'CipherReference').map(item => bookPath(item.getAttribute('URI'))));
  const manifestById = new Map(items(manifest, 'item').map(item => [item.getAttribute('id'), item]));
  const text = textCollector();
  for (const ref of items(spine, 'itemref')) {
    if (ref.getAttribute('linear') === 'no') continue;
    const item = manifestById.get(ref.getAttribute('idref'));
    if (!item || !['application/xhtml+xml', 'text/html'].includes(item.getAttribute('media-type'))) continue;
    const path = bookPath(item.getAttribute('href'), packagePath);
    if (!path) continue;
    if (encrypted.has(path) || (archive.entries.get(path)?.flags & 1)) {
      throw new ImportError('This EPUB has protected chapters. Choose a DRM-free EPUB.');
    }
    const bytes = await archive.read(path, maxEntryBytes);
    if (!bytes) throw new ImportError('A chapter is missing from this EPUB.');
    text.add(chapterText(decodeDocument(bytes)));
  }
  return text.result();
}

let pdfAssets;
class PdfBinaryDataFactory {
  async fetch({ kind, filename }) {
    const folder = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts' }[kind];
    if (!folder || !/^[\w.-]+$/.test(filename)) throw new Error('Unknown PDF resource.');
    pdfAssets ??= fetch(new URL('./vendor/pdf-assets.zip', import.meta.url))
      .then(response => {
        if (!response.ok) throw new Error('PDF resources unavailable.');
        return response.arrayBuffer();
      })
      .then(buffer => new ZipReader(buffer))
      .catch(error => { pdfAssets = undefined; throw error; });
    const bytes = await (await pdfAssets).read(folder + '/' + filename, maxEntryBytes);
    if (!bytes) throw new Error('Missing PDF resource.');
    return bytes;
  }
}

export async function readPdf(buffer, onProgress) {
  const pdfjs = await import('./vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    BinaryDataFactory: PdfBinaryDataFactory,
    useWorkerFetch: false,
    useWasm: false,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false
  });
  try {
    const pdf = await task.promise;
    const text = textCollector();
    for (let number = 1; number <= pdf.numPages; number++) {
      onProgress(number, pdf.numPages);
      const page = await pdf.getPage(number);
      const { items: content } = await page.getTextContent();
      text.add(content.map(item => (item.str || '') + (item.hasEOL ? '\n' : '')).join(''));
      page.cleanup();
    }
    return text.result();
  } catch (error) {
    if (error.name === 'PasswordException') {
      throw new ImportError('This PDF requires a password. Import an unlocked copy.');
    }
    throw error;
  } finally {
    await task.destroy().catch(() => {});
  }
}
