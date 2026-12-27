import * as THREE from 'three';

export interface ColorBuffers {
  pos: number[];
  norm: number[];
  col: number[];
}

export interface UvBuffers {
  pos: number[];
  norm: number[];
  uv: number[];
}

const _tmpMat = new THREE.Matrix4();
const _tmpBasisX = new THREE.Vector3();
const _tmpBasisY = new THREE.Vector3();
const _tmpBasisZ = new THREE.Vector3();
const _tmpPos = new THREE.Vector3();
const _tmpNorm = new THREE.Vector3();
const _tmpNormalMat = new THREE.Matrix3();
const _baseBoxNonIndexed = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
const _baseBoxPos = _baseBoxNonIndexed.attributes.position as THREE.BufferAttribute;
const _baseBoxNorm = _baseBoxNonIndexed.attributes.normal as THREE.BufferAttribute;

export function createColorBuffers(): ColorBuffers {
  return { pos: [], norm: [], col: [] };
}

export function createUvBuffers(): UvBuffers {
  return { pos: [], norm: [], uv: [] };
}

export function finalizeColorGeometry(b: ColorBuffers): THREE.BufferGeometry | null {
  if (b.pos.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  return g;
}

export function finalizeUvGeometry(b: UvBuffers): THREE.BufferGeometry | null {
  if (b.pos.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
  return g;
}

export function srgbHexToLinear(hex: number, out: THREE.Color): [number, number, number] {
  out.setHex(hex, THREE.SRGBColorSpace);
  return [out.r, out.g, out.b];
}

/**
 * Push a non-indexed triangle with verified outward winding matching the desired normal direction.
 */
export function pushTriWithNormal(
  buf: ColorBuffers,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  nx: number,
  ny: number,
  nz: number,
  r: number,
  g: number,
  b: number,
): void {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const crx = e1y * e2z - e1z * e2y;
  const cry = e1z * e2x - e1x * e2z;
  const crz = e1x * e2y - e1y * e2x;
  const dot = crx * nx + cry * ny + crz * nz;
  if (Math.abs(dot) < 1e-8 && crx * crx + cry * cry + crz * crz < 1e-10) return;

  if (dot >= 0) {
    buf.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  } else {
    buf.pos.push(ax, ay, az, cx, cy, cz, bx, by, bz);
  }
  buf.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  buf.col.push(r, g, b, r, g, b, r, g, b);
}

/**
 * Push a quad (4 corners in ring order a->b->c->d) guaranteed to face along (nx, ny, nz).
 */
export function pushQuadColor(
  buf: ColorBuffers,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  dx: number,
  dy: number,
  dz: number,
  nx: number,
  ny: number,
  nz: number,
  r: number,
  g: number,
  b: number,
): void {
  pushTriWithNormal(buf, ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, r, g, b);
  pushTriWithNormal(buf, ax, ay, az, cx, cy, cz, dx, dy, dz, nx, ny, nz, r, g, b);
}

/**
 * Append a box oriented in track-local coordinates:
 *  s = along tangent (tx, 0, tz)
 *  y = world up (0, 1, 0)
 *  l = left of tangent (tz, 0, -tx)
 */
export function pushLocalBox(
  buf: ColorBuffers,
  ox: number,
  oy: number,
  oz: number,
  tx: number,
  tz: number,
  sMin: number,
  sMax: number,
  yMin: number,
  yMax: number,
  lMin: number,
  lMax: number,
  r: number,
  g: number,
  b: number,
): void {
  const sLen = sMax - sMin;
  const yLen = yMax - yMin;
  const lLen = lMax - lMin;
  if (sLen <= 1e-4 || yLen <= 1e-4 || lLen <= 1e-4) return;

  const sMid = 0.5 * (sMin + sMax);
  const yMid = 0.5 * (yMin + yMax);
  const lMid = 0.5 * (lMin + lMax);

  // Right-handed basis: X = tangent (tx, 0, tz), Y = up (0, 1, 0), Z = right (-tz, 0, tx)
  const lx = tz;
  const lz = -tx;
  const rx = -tz;
  const rz = tx;

  _tmpBasisX.set(tx * sLen, 0, tz * sLen);
  _tmpBasisY.set(0, yLen, 0);
  _tmpBasisZ.set(rx * lLen, 0, rz * lLen);
  _tmpMat.makeBasis(_tmpBasisX, _tmpBasisY, _tmpBasisZ);
  _tmpMat.setPosition(
    ox + tx * sMid + lx * lMid,
    oy + yMid,
    oz + tz * sMid + lz * lMid,
  );
  _tmpNormalMat.getNormalMatrix(_tmpMat);

  const count = _baseBoxPos.count;
  for (let i = 0; i < count; i++) {
    _tmpPos.set(_baseBoxPos.getX(i), _baseBoxPos.getY(i), _baseBoxPos.getZ(i)).applyMatrix4(_tmpMat);
    _tmpNorm.set(_baseBoxNorm.getX(i), _baseBoxNorm.getY(i), _baseBoxNorm.getZ(i)).applyMatrix3(_tmpNormalMat).normalize();
    buf.pos.push(_tmpPos.x, _tmpPos.y, _tmpPos.z);
    buf.norm.push(_tmpNorm.x, _tmpNorm.y, _tmpNorm.z);
    buf.col.push(r, g, b);
  }
}

/**
 * Append a sloped rectangular quad prism (ramp) along local s from (s0, y0Top) to (s1, y1Top).
 */
export function pushRampBox(
  buf: ColorBuffers,
  ox: number,
  oz: number,
  tx: number,
  tz: number,
  s0: number,
  y0Base: number,
  y0Top: number,
  s1: number,
  y1Base: number,
  y1Top: number,
  lMin: number,
  lMax: number,
  r: number,
  g: number,
  b: number,
): void {
  const lx = tz;
  const lz = -tx;
  const pt = (s: number, l: number): [number, number] => [ox + tx * s + lx * l, oz + tz * s + lz * l];

  const [x0i, z0i] = pt(s0, lMin);
  const [x0o, z0o] = pt(s0, lMax);
  const [x1i, z1i] = pt(s1, lMin);
  const [x1o, z1o] = pt(s1, lMax);

  // Top sloped face
  const ds = s1 - s0;
  const dy = y1Top - y0Top;
  const sl = Math.hypot(ds, dy) || 1;
  const tnx = -tx * (dy / sl);
  const tny = ds / sl;
  const tnz = -tz * (dy / sl);
  const sign = ds >= 0 ? 1 : -1;
  pushQuadColor(
    buf,
    x0i, y0Top, z0i,
    x0o, y0Top, z0o,
    x1o, y1Top, z1o,
    x1i, y1Top, z1i,
    tnx * sign, Math.abs(tny), tnz * sign,
    r, g, b,
  );
  // Inner side (facing right = -L)
  pushQuadColor(
    buf,
    x0i, y0Base, z0i,
    x1i, y1Base, z1i,
    x1i, y1Top, z1i,
    x0i, y0Top, z0i,
    -lx, 0, -lz,
    r, g, b,
  );
  // Outer side (facing left = +L)
  pushQuadColor(
    buf,
    x0o, y0Base, z0o,
    x0o, y0Top, z0o,
    x1o, y1Top, z1o,
    x1o, y1Base, z1o,
    lx, 0, lz,
    r, g, b,
  );
  // End cap at s0
  const capDir = ds >= 0 ? -1 : 1;
  pushQuadColor(
    buf,
    x0i, y0Base, z0i,
    x0i, y0Top, z0i,
    x0o, y0Top, z0o,
    x0o, y0Base, z0o,
    tx * capDir, 0, tz * capDir,
    r, g, b,
  );
  // End cap at s1
  pushQuadColor(
    buf,
    x1i, y1Base, z1i,
    x1o, y1Base, z1o,
    x1o, y1Top, z1o,
    x1i, y1Top, z1i,
    -tx * capDir, 0, -tz * capDir,
    r, g, b,
  );
}

/**
 * Append a vertical non-indexed textured quad facing along (nx, 0, nz).
 * Viewer looking at the front face sees right = (nz, 0, -nx)? Wait:
 *   right = up(0,1,0) x normal(nx,0,nz) = (nz, 0, -nx)
 *   Check: normal=(0,0,1) (+Z toward viewer): right=(1,0,0) (+X right of screen)!
 *   Cross (br - bl) x (tl - bl) = right x up = (nz,0,-nx) x (0,1,0) = (nx, 0, nz) = normal!
 */
export function pushOrientedTexturedQuad(
  buf: UvBuffers,
  cx: number,
  cy: number,
  cz: number,
  nx: number,
  nz: number,
  width: number,
  height: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): void {
  const rx = nz * (width * 0.5);
  const rz = -nx * (width * 0.5);
  const hh = height * 0.5;

  const blX = cx - rx;
  const blY = cy - hh;
  const blZ = cz - rz;
  const brX = cx + rx;
  const brY = cy - hh;
  const brZ = cz + rz;
  const trX = cx + rx;
  const trY = cy + hh;
  const trZ = cz + rz;
  const tlX = cx - rx;
  const tlY = cy + hh;
  const tlZ = cz - rz;

  buf.pos.push(
    blX, blY, blZ,
    brX, brY, brZ,
    trX, trY, trZ,
    blX, blY, blZ,
    trX, trY, trZ,
    tlX, tlY, tlZ,
  );
  buf.norm.push(
    nx, 0, nz,
    nx, 0, nz,
    nx, 0, nz,
    nx, 0, nz,
    nx, 0, nz,
    nx, 0, nz,
  );
  buf.uv.push(
    u0, v0,
    u1, v0,
    u1, v1,
    u0, v0,
    u1, v1,
    u0, v1,
  );
}

/**
 * Append a horizontal non-indexed textured quad facing +Y centered at (cx, y, cz),
 * aligned along tangent (tx, tz) with length along tangent and width perpendicular.
 */
export function pushHorizontalTexturedQuad(
  buf: UvBuffers,
  cx: number,
  y: number,
  cz: number,
  tx: number,
  tz: number,
  length: number,
  width: number,
): void {
  const hl = length * 0.5;
  const hw = width * 0.5;
  const lx = tz;
  const lz = -tx;

  // Corners matching CCW viewed from +Y down so cross product points +Y
  const p0x = cx - tx * hl + lx * hw;
  const p0z = cz - tz * hl + lz * hw;
  const p1x = cx - tx * hl - lx * hw;
  const p1z = cz - tz * hl - lz * hw;
  const p2x = cx + tx * hl - lx * hw;
  const p2z = cz + tz * hl - lz * hw;
  const p3x = cx + tx * hl + lx * hw;
  const p3z = cz + tz * hl + lz * hw;

  buf.pos.push(
    p0x, y, p0z,
    p1x, y, p1z,
    p2x, y, p2z,
    p0x, y, p0z,
    p2x, y, p2z,
    p3x, y, p3z,
  );
  buf.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
  buf.uv.push(0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1);
}
