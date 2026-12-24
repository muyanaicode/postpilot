/**
 * Shared synthetic media fixture builders for PostPilot verification suites (D-043).
 * Generates minimal container-valid MP4 (ftyp + moov/mvhd/tkhd), PNG (IHDR + IEND),
 * JPEG (SOI + SOF0 + EOI), and WebP (RIFF/WEBP/VP8X) buffers with real magic bytes
 * and header metadata so tests pass strict media preflight without binary blobs in git.
 */

function makeBox(type, payload) {
  const buf = Buffer.alloc(8 + payload.length);
  buf.writeUInt32BE(buf.length, 0);
  buf.write(type, 4, 4, "ascii");
  payload.copy(buf, 8);
  return buf;
}

export function buildSyntheticMp4({ durationSec = 12.5, timescale = 1000, width = 1080, height = 1920 } = {}) {
  const ftypPayload = Buffer.alloc(12);
  ftypPayload.write("isom", 0, 4, "ascii");
  ftypPayload.writeUInt32BE(0x200, 4);
  ftypPayload.write("isom", 8, 4, "ascii");
  const ftyp = makeBox("ftyp", ftypPayload);

  const mvhdPayload = Buffer.alloc(100);
  mvhdPayload[0] = 0; // version 0
  mvhdPayload.writeUInt32BE(timescale, 12);
  mvhdPayload.writeUInt32BE(Math.round(durationSec * timescale), 16);
  const mvhd = makeBox("mvhd", mvhdPayload);

  const tkhdPayload = Buffer.alloc(84);
  tkhdPayload[0] = 0; // version 0
  tkhdPayload.writeUInt32BE(width * 65536, 76);
  tkhdPayload.writeUInt32BE(height * 65536, 80);
  const tkhd = makeBox("tkhd", tkhdPayload);
  const trak = makeBox("trak", tkhd);

  const moov = makeBox("moov", Buffer.concat([mvhd, trak]));
  return Buffer.concat([ftyp, moov]);
}

export function buildSyntheticPng(width = 640, height = 480) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrPayload = Buffer.alloc(13);
  ihdrPayload.writeUInt32BE(width, 0);
  ihdrPayload.writeUInt32BE(height, 4);
  ihdrPayload[8] = 8; // bit depth
  ihdrPayload[9] = 6; // RGBA
  const ihdr = makeBox("IHDR", ihdrPayload);
  const iend = makeBox("IEND", Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, iend]);
}

export function buildSyntheticJpeg(width = 1280, height = 720) {
  // SOI + SOF0 (length 11) + EOI
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xd9,
  ]);
}

export function buildSyntheticWebp(width = 1080, height = 1440) {
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, 4, "ascii");
  buf.writeUInt32LE(22, 4);
  buf.write("WEBP", 8, 4, "ascii");
  buf.write("VP8X", 12, 4, "ascii");
  buf.writeUInt32LE(10, 16);
  const wm1 = width - 1;
  const hm1 = height - 1;
  buf[24] = wm1 & 0xff;
  buf[25] = (wm1 >> 8) & 0xff;
  buf[26] = (wm1 >> 16) & 0xff;
  buf[27] = hm1 & 0xff;
  buf[28] = (hm1 >> 8) & 0xff;
  buf[29] = (hm1 >> 16) & 0xff;
  return buf;
}
