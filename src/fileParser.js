/*
 * Local file text extractor.
 * Supports txt/md/csv/html, docx, xlsx, pptx and pdf.
 * No network requests: all parsing happens in the browser.
 * UMD wrapper: browser global (AITidyFileParser) and CommonJS module.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var zlib = null;
  if (isNode) {
    try { zlib = require('pako'); } catch (e) { zlib = root.pako || null; }
  }
  var api = factory(zlib, null);
  if (isNode) module.exports = api;
  root.AITidyFileParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (pakoRef, pdfjsRef) {
  'use strict';

  // Dependencies are resolved lazily so the content script can load them on demand.
  function getPako() {
    if (pakoRef) return pakoRef;
    if (typeof globalThis !== 'undefined' && globalThis.pako) return globalThis.pako;
    return null;
  }
  function getPdfjsLib(options) {
    if (options && options.pdfjsLib) return options.pdfjsLib;
    if (pdfjsRef) return pdfjsRef;
    if (typeof globalThis !== 'undefined' && globalThis.pdfjsLib) return globalThis.pdfjsLib;
    return null;
  }

  var decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

  function decode(bytes, start, end) {
    var slice = bytes.subarray(start, end);
    if (decoder) return decoder.decode(slice);
    var out = '';
    for (var i = 0; i < slice.length; i++) out += String.fromCharCode(slice[i]);
    return out;
  }

  function u16(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8);
  }

  function u32(bytes, offset) {
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
  }

  function ext(name) {
    var n = String(name || '').toLowerCase();
    var dot = n.lastIndexOf('.');
    return dot < 0 ? '' : n.slice(dot);
  }

  /** Minimal ZIP reader: returns {name: Uint8Array} for all entries. */
  function readZip(bytes) {
    var eocd = -1;
    for (var i = bytes.length - 22; i >= 0 && i >= bytes.length - 65558; i--) {
      if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Invalid zip file');

    var count = u16(bytes, eocd + 10);
    var offset = u32(bytes, eocd + 16);
    var entries = {};

    for (var c = 0; c < count; c++) {
      if (u32(bytes, offset) !== 0x02014b50) break;
      var method = u16(bytes, offset + 10);
      var compSize = u32(bytes, offset + 20);
      var nameLen = u16(bytes, offset + 28);
      var extraLen = u16(bytes, offset + 30);
      var commentLen = u16(bytes, offset + 32);
      var local = u32(bytes, offset + 42);
      var entryName = decode(bytes, offset + 46, offset + 46 + nameLen);

      if (u32(bytes, local) === 0x04034b50) {
        var localNameLen = u16(bytes, local + 26);
        var localExtraLen = u16(bytes, local + 28);
        var start = local + 30 + localNameLen + localExtraLen;
        var raw = bytes.subarray(start, start + compSize);
        if (method === 0) {
          entries[entryName] = raw;
        } else if (method === 8 && getPako()) {
          entries[entryName] = getPako().inflateRaw(raw);
        }
      }
      offset += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  function unescapeXml(text) {
    return String(text)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, function (_, hex) {
        try { return String.fromCodePoint(parseInt(hex, 16)); } catch (e) { return _; }
      })
      .replace(/&#(\d+);/g, function (_, dec) {
        try { return String.fromCodePoint(parseInt(dec, 10)); } catch (e) { return _; }
      })
      .replace(/&amp;/g, '&');
  }

  function tagText(xml, tag) {
    var re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'gi');
    var out = [];
    var match;
    while ((match = re.exec(xml)) !== null) out.push(unescapeXml(match[1]).replace(/<[^>]+>/g, ''));
    return out;
  }

  function paragraphText(xml, paragraphTag, textTag) {
    var re = new RegExp('<' + paragraphTag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + paragraphTag + '>', 'gi');
    var lines = [];
    var match;
    while ((match = re.exec(xml)) !== null) {
      var inner = match[1];
      var pieces = tagText(inner, textTag);
      var line = pieces.join('').replace(/\u00a0/g, ' ');
      if (/<w:tab\b|<a:br\b|<w:br\b/i.test(inner)) line += ' ';
      if (line.trim()) lines.push(line);
    }
    return lines.join('\n');
  }

  /** Word: word/document.xml -> paragraphs. */
  function extractDocx(bytes) {
    var entries = readZip(bytes);
    var xml = decode(entries['word/document.xml'] || new Uint8Array(0));
    return paragraphText(xml, 'w:p', 'w:t');
  }

  /** Excel: shared strings + worksheets -> tab-separated rows. */
  function extractXlsx(bytes) {
    var entries = readZip(bytes);
    var shared = [];
    var sharedXml = decode(entries['xl/sharedStrings.xml'] || new Uint8Array(0));
    if (sharedXml) {
      var siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/gi;
      var m;
      while ((m = siRe.exec(sharedXml)) !== null) shared.push(tagText(m[1], 't').join(''));
    }

    var sheets = Object.keys(entries)
      .filter(function (name) { return /^xl\/worksheets\/sheet\d+\.xml$/.test(name); })
      .sort(function (a, b) {
        return parseInt(a.match(/(\d+)\.xml$/)[1], 10) - parseInt(b.match(/(\d+)\.xml$/)[1], 10);
      });
    var lines = [];
    sheets.forEach(function (name) {
      var xml = decode(entries[name]);
      var rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/gi;
      var rowMatch;
      while ((rowMatch = rowRe.exec(xml)) !== null) {
        var cells = [];
        var cellRe = /<c(?:\s[^>]*)?>([\s\S]*?)<\/c>/gi;
        var cellMatch;
        while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
          var cell = cellMatch[1];
          var typeMatch = /<c\b[^>]*\bt="([^"]+)"/.exec(cellMatch[0]);
          var type = typeMatch ? typeMatch[1] : '';
          var value = '';
          if (type === 'inlineStr') {
            value = tagText(cell, 't').join('');
          } else {
            var v = tagText(cell, 'v')[0] || '';
            value = type === 's' && shared[Number(v)] !== undefined ? shared[Number(v)] : v;
          }
          cells.push(value);
        }
        if (cells.join('').trim()) lines.push(cells.join('\t'));
      }
    });
    return lines.join('\n');
  }

  /** PowerPoint: ppt/slides/slide*.xml -> paragraphs per slide. */
  function extractPptx(bytes) {
    var entries = readZip(bytes);
    var slides = Object.keys(entries)
      .filter(function (name) { return /^ppt\/slides\/slide\d+\.xml$/.test(name); })
      .sort(function (a, b) {
        return parseInt(a.match(/(\d+)\.xml$/)[1], 10) - parseInt(b.match(/(\d+)\.xml$/)[1], 10);
      });
    var blocks = [];
    slides.forEach(function (name) {
      var text = paragraphText(decode(entries[name]), 'a:p', 'a:t');
      if (text.trim()) blocks.push(text);
    });
    return blocks.join('\n\n');
  }

  /** PDF: pdf.js text layer, grouped by line position. */
  function extractPdf(bytes, options) {
    var lib = getPdfjsLib(options);
    if (!lib || !lib.getDocument) return Promise.reject(new Error('PDF parser unavailable'));
    if (options && options.workerSrc && lib.GlobalWorkerOptions) {
      lib.GlobalWorkerOptions.workerSrc = options.workerSrc;
    }
    var data = new Uint8Array(bytes);
    return lib.getDocument({ data: data }).promise.then(function (doc) {
      var pages = [];
      function next(pageNo) {
        if (pageNo > doc.numPages) return Promise.resolve(pages.join('\n\n'));
        return doc.getPage(pageNo).then(function (page) {
          return page.getTextContent();
        }).then(function (content) {
          var lines = [];
          var lastY = null;
          var current = '';
          content.items.forEach(function (item) {
            var y = item.transform && item.transform.length > 5 ? Math.round(item.transform[5]) : null;
            if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) {
              if (current.trim()) lines.push(current.trim());
              current = '';
            }
            current += item.str || '';
            lastY = y;
          });
          if (current.trim()) lines.push(current.trim());
          pages.push(lines.join('\n'));
          return next(pageNo + 1);
        });
      }
      return next(1);
    });
  }

  function extractText(bytes) {
    var raw = decode(bytes);
    // Strip HTML only when it really looks like HTML, keeping plain text intact.
    if (/<[a-z][\s\S]*>/i.test(raw) && /<\/[a-z]/i.test(raw)) {
      if (typeof DOMParser !== 'undefined') {
        var doc = new DOMParser().parseFromString(raw, 'text/html');
        return doc.body.textContent || '';
      }
      return raw.replace(/<[^>]+>/g, ' ');
    }
    return raw;
  }

  /** Extract readable text from any supported file. */
  function parseBytes(name, bytes, options) {
    var e = ext(name);
    if (e === '.docx') return Promise.resolve(extractDocx(bytes));
    if (e === '.xlsx') return Promise.resolve(extractXlsx(bytes));
    if (e === '.pptx') return Promise.resolve(extractPptx(bytes));
    if (e === '.pdf') return extractPdf(bytes, options);
    return Promise.resolve(extractText(bytes));
  }

  function parseFile(file, options) {
    if (!file) return Promise.resolve({ text: '', name: '' });
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        parseBytes(file.name, new Uint8Array(reader.result || new ArrayBuffer(0)), options)
          .then(function (text) { resolve({ text: text || '', name: file.name, size: file.size }); })
          .catch(reject);
      };
      reader.onerror = function () { reject(reader.error || new Error('Read failed')); };
      reader.readAsArrayBuffer(file);
    });
  }

  // Structured formats with a dedicated parser.
  var STRUCTURED = ['.docx', '.xlsx', '.pptx', '.pdf'];
  // Only formats that cannot yield meaningful text are excluded.
  // Everything else is treated as text (log, json, xml, yaml, csv, code, etc.).
  var BINARY_ONLY = [
    '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico', '.heic',
    '.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac',
    '.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv',
    '.zip', '.rar', '.7z', '.gz', '.tar', '.bz2', '.xz',
    '.doc', '.xls', '.ppt', '.exe', '.dll', '.so', '.dylib', '.bin', '.iso', '.ttf', '.woff', '.woff2'
  ];

  return {
    parseFile: parseFile,
    parseBytes: parseBytes,
    readZip: readZip,
    extractDocx: extractDocx,
    extractXlsx: extractXlsx,
    extractPptx: extractPptx,
    extractPdf: extractPdf,
    extractText: extractText,
    structured: STRUCTURED,
    binaryOnly: BINARY_ONLY,
    isSupported: function (name) {
      var e = ext(name);
      return BINARY_ONLY.indexOf(e) < 0;
    }
  };
});
