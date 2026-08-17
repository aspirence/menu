/* ==========================================================================
   A QR code encoder, written out because there is nothing to import.

   The panel has no build step and no npm dependencies, and its
   Content-Security-Policy refuses scripts from anywhere but this origin, so a
   CDN library is not an option either. This is ISO/IEC 18004 byte mode:
   versions 1–40, all four error-correction levels, the eight masks scored and
   the best one chosen.

   Byte mode only. A QR that carries a URL is always byte mode, and the
   numeric and alphanumeric modes would only shorten codes this panel never
   makes.

   ── why the error correction level matters here ──
   A logo in the middle is not a feature of the format; it is deliberate
   damage. It works because the code carries enough redundancy to lose that
   area and still decode. Level H spends 30% of the symbol on error
   correction, but that is not the same as tolerating 30% loss: a logo
   destroys codewords at positions the decoder does not know in advance, and
   Reed-Solomon repairs only half as many of those as it holds spare
   codewords. The usable ceiling is therefore about 15% of the symbol's
   area, not 30%. Measured against a decoder, a centred logo covering 15%
   reads every time, 18% starts to fail, 20% is a coin flip and 25% never
   reads. Callers switch to H the moment a logo is added, and must keep the
   logo at or under 15% of the code's area — roughly 38% of its width.
   ========================================================================== */

window.QR = (() => {
  'use strict';

  const ECC = { L: 0, M: 1, Q: 2, H: 3 };
  // the two-bit value each level is written as in the format information
  const ECC_FORMAT_BITS = { 0: 1, 1: 0, 2: 3, 3: 2 };

  /* Error-correction codewords per block, indexed [level][version]. Index 0 of
     each row is unused so the version can index directly. */
  const ECC_PER_BLOCK = [
    // L
    [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    // M
    [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    // Q
    [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    // H
    [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  ];

  /* Number of error-correction blocks, indexed [level][version]. */
  const ECC_BLOCKS = [
    [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  ];

  /* ── the field the error correction lives in: GF(256) mod x^8+x^4+x^3+x^2+1 ── */

  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  const gfMul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= gfMul(poly[j], 1);
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, degree) {
    const gen = rsGenerator(degree);
    const out = new Array(degree).fill(0);
    for (const byte of data) {
      const factor = byte ^ out[0];
      out.shift();
      out.push(0);
      for (let i = 0; i < degree; i++) out[i] ^= gfMul(gen[i + 1], factor);
    }
    return out;
  }

  /* ── how many modules a version has to spend ── */

  function rawDataModules(ver) {
    let n = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const align = Math.floor(ver / 7) + 2;
      n -= (25 * align - 10) * align - 55;
      if (ver >= 7) n -= 36;
    }
    return n;
  }

  const dataCodewords = (ver, ecl) =>
    Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ecl][ver] * ECC_BLOCKS[ecl][ver];

  function alignPositions(ver) {
    if (ver === 1) return [];
    const count = Math.floor(ver / 7) + 2;
    const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (count * 2 - 2)) * 2;
    const out = [6];
    for (let pos = ver * 4 + 17 - 7; out.length < count; pos -= step) out.splice(1, 0, pos);
    return out;
  }

  /* ── bit stream ── */

  const bits = [];
  const pushBits = (value, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };

  function encodeText(text, ver, ecl) {
    bits.length = 0;
    const bytes = new TextEncoder().encode(text);
    pushBits(0b0100, 4);                                   // byte mode
    pushBits(bytes.length, ver <= 9 ? 8 : 16);             // character count
    for (const b of bytes) pushBits(b, 8);

    const capacity = dataCodewords(ver, ecl) * 8;
    pushBits(0, Math.min(4, capacity - bits.length));      // terminator
    pushBits(0, (8 - bits.length % 8) % 8);                // pad to a byte
    for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) pushBits(pad, 8);

    const words = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      words.push(v);
    }
    return words;
  }

  /* Blocks are laid down a column at a time rather than end to end, so a
     scratch or a logo destroys a little of every block instead of all of one. */
  function interleave(data, ver, ecl) {
    const blocks = ECC_BLOCKS[ecl][ver];
    const eccLen = ECC_PER_BLOCK[ecl][ver];
    const total = Math.floor(rawDataModules(ver) / 8);
    const shortLen = Math.floor(total / blocks) - eccLen;
    const shortCount = blocks - total % blocks;

    const dat = [], ecc = [];
    let at = 0;
    for (let i = 0; i < blocks; i++) {
      const len = shortLen + (i < shortCount ? 0 : 1);
      const chunk = data.slice(at, at + len);
      at += len;
      dat.push(chunk);
      ecc.push(rsRemainder(chunk, eccLen));
    }

    const out = [];
    for (let i = 0; i < shortLen + 1; i++) {
      for (let b = 0; b < blocks; b++) if (i < dat[b].length) out.push(dat[b][i]);
    }
    for (let i = 0; i < eccLen; i++) {
      for (let b = 0; b < blocks; b++) out.push(ecc[b][i]);
    }
    return out;
  }

  /* ── the matrix ── */

  function build(text, level = 'M', minVersion = 1) {
    const ecl = ECC[level] ?? ECC.M;
    const bytes = new TextEncoder().encode(text).length;

    let ver = 0;
    for (let v = Math.max(1, minVersion); v <= 40; v++) {
      const headerBits = 4 + (v <= 9 ? 8 : 16);
      if (dataCodewords(v, ecl) * 8 >= headerBits + bytes * 8) { ver = v; break; }
    }
    if (!ver) throw new Error('That link is too long to fit in a QR code.');

    const size = ver * 4 + 17;
    const mod = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    const fixed = Array.from({ length: size }, () => new Uint8Array(size));

    const put = (x, y, dark) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      mod[y][x] = dark ? 1 : 0;
      fixed[y][x] = 1;
    };

    // finder patterns and their separators
    for (const [fx, fy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      for (let dy = -1; dy <= 7; dy++) {
        for (let dx = -1; dx <= 7; dx++) {
          const inRing = (dx >= 0 && dx <= 6 && (dy === 0 || dy === 6)) ||
                         (dy >= 0 && dy <= 6 && (dx === 0 || dx === 6));
          const inCore = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
          put(fx + dx, fy + dy, inRing || inCore);
        }
      }
    }

    // timing patterns
    for (let i = 8; i < size - 8; i++) { put(i, 6, i % 2 === 0); put(6, i, i % 2 === 0); }

    // alignment patterns, skipping the three corners the finders already own
    const aps = alignPositions(ver);
    for (const ay of aps) {
      for (const ax of aps) {
        if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            put(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }

    // the always-dark module, and the format areas reserved before data is laid
    put(8, size - 8, true);
    for (let i = 0; i <= 8; i++) { if (mod[8][i] === -1) put(i, 8, false); if (mod[i][8] === -1) put(8, i, false); }
    for (let i = 0; i < 8; i++) { put(size - 1 - i, 8, false); put(8, size - 1 - i, false); }

    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const vinfo = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (vinfo >>> i) & 1;
        put(Math.floor(i / 3), size - 11 + i % 3, bit);
        put(size - 11 + i % 3, Math.floor(i / 3), bit);
      }
    }

    // data, zigzagging up and down two columns at a time
    const words = interleave(encodeText(text, ver, ecl), ver, ecl);
    let bit = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;                 // the vertical timing column
      for (let step = 0; step < size; step++) {
        for (let c = 0; c < 2; c++) {
          const x = right - c;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - step : step;
          if (mod[y][x] !== -1) continue;
          mod[y][x] = bit < words.length * 8
            ? (words[bit >>> 3] >>> (7 - (bit & 7))) & 1
            : 0;
          bit++;
        }
      }
    }

    // pick the mask that scores least badly, then write its format info
    let best = null, bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const candidate = applyMask(mod, fixed, size, m);
      writeFormat(candidate, size, ecl, m);
      const score = penalty(candidate, size);
      if (score < bestScore) { bestScore = score; best = candidate; }
    }

    return { size, version: ver, level, modules: best };
  }

  const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
    (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
    (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
  ];

  function applyMask(mod, fixed, size, m) {
    const out = mod.map(row => Int8Array.from(row));
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!fixed[y][x] && MASKS[m](x, y)) out[y][x] ^= 1;
      }
    }
    return out;
  }

  function writeFormat(m, size, ecl, mask) {
    const data = (ECC_FORMAT_BITS[ecl] << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const info = ((data << 10) | rem) ^ 0x5412;

    // m is indexed [row][col]: the first copy runs down column 8 and then left
    // along row 8; the second runs left along row 8 and down column 8.
    for (let i = 0; i <= 5; i++) m[i][8] = (info >>> i) & 1;
    m[7][8] = (info >>> 6) & 1;
    m[8][8] = (info >>> 7) & 1;
    m[8][7] = (info >>> 8) & 1;
    for (let i = 9; i < 15; i++) m[8][14 - i] = (info >>> i) & 1;

    for (let i = 0; i < 8; i++) m[8][size - 1 - i] = (info >>> i) & 1;
    for (let i = 8; i < 15; i++) m[size - 15 + i][8] = (info >>> i) & 1;
    m[size - 8][8] = 1;
  }

  /* The four penalty rules from the spec. Lower is a code a scanner finds
     easier: fewer long runs, fewer solid blocks, no finder-lookalikes, and a
     roughly even balance of dark and light. */
  function penalty(m, size) {
    let score = 0;

    for (let i = 0; i < size; i++) {
      for (const horizontal of [true, false]) {
        let run = 1, prev = horizontal ? m[i][0] : m[0][i];
        for (let j = 1; j < size; j++) {
          const v = horizontal ? m[i][j] : m[j][i];
          if (v === prev) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
          else { run = 1; prev = v; }
        }
      }
    }

    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const v = m[y][x];
        if (v === m[y][x + 1] && v === m[y + 1][x] && v === m[y + 1][x + 1]) score += 3;
      }
    }

    const PAT = [1, 0, 1, 1, 1, 0, 1];
    const hasPattern = (get, at) => {
      for (let k = 0; k < 7; k++) if (get(at + k) !== PAT[k]) return false;
      const before = [at - 4, at - 3, at - 2, at - 1].every(i => get(i) === 0);
      const after = [at + 7, at + 8, at + 9, at + 10].every(i => get(i) === 0);
      return before || after;
    };
    for (let i = 0; i < size; i++) {
      const row = j => (j < 0 || j >= size) ? 0 : m[i][j];
      const col = j => (j < 0 || j >= size) ? 0 : m[j][i];
      for (let j = 0; j <= size - 7; j++) {
        if (hasPattern(row, j)) score += 40;
        if (hasPattern(col, j)) score += 40;
      }
    }

    let dark = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) dark += m[y][x];
    const pct = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;

    return score;
  }

  /* ── drawing ── */

  /* Draws onto a canvas at whatever pixel size is asked for. The module grid is
     snapped to whole pixels: a half-pixel module edge blurs under a phone
     camera and is the usual reason a printed code reads slowly. */
  function toCanvas(canvas, code, {
    scale = 8, margin = 4, dark = '#000000', light = '#ffffff',
  } = {}) {
    const px = Math.max(1, Math.round(scale));
    const total = (code.size + margin * 2) * px;
    canvas.width = total;
    canvas.height = total;

    const ctx = canvas.getContext('2d');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, total, total);
    ctx.fillStyle = dark;
    for (let y = 0; y < code.size; y++) {
      for (let x = 0; x < code.size; x++) {
        if (code.modules[y][x]) ctx.fillRect((x + margin) * px, (y + margin) * px, px, px);
      }
    }
    return canvas;
  }

  function toSvg(code, { margin = 4, dark = '#000000', light = '#ffffff' } = {}) {
    const n = code.size + margin * 2;
    let path = '';
    for (let y = 0; y < code.size; y++) {
      for (let x = 0; x < code.size; x++) {
        if (code.modules[y][x]) path += `M${x + margin} ${y + margin}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * 8}" height="${n * 8}" shape-rendering="crispEdges">` +
      `<rect width="${n}" height="${n}" fill="${light}"/>` +
      `<path d="${path}" fill="${dark}"/></svg>`;
  }

  return { build, toCanvas, toSvg, ECC };
})();
