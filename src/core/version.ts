/**
 * File format version. nstructjs packs a version into one integer in base 64
 * (major·64³ + minor·64² + micro·64), so minor and micro must stay below 64 or two
 * versions collide (0.1.64 would equal 0.2.0).
 */
export interface FileVersion {
  major: number;
  minor: number;
  micro: number;
}

/** Bump this whenever a migration in migrateSTRUCT needs to tell old files apart. */
export const FILE_VERSION: FileVersion = Object.freeze({ major: 0, minor: 1, micro: 0 });

export function checkVersion(v: FileVersion): FileVersion {
  const parts = [v.major, v.minor, v.micro];
  if (!parts.every((n) => Number.isInteger(n) && n >= 0)) {
    throw new Error(`invalid file version ${JSON.stringify(v)}`);
  }
  if (v.minor >= 64 || v.micro >= 64) {
    throw new Error(`file version ${formatVersion(v)}: minor and micro must be below 64`);
  }
  return v;
}

/** Parse "1.2.3". Prerelease and build tags ("1.2.3-dev") are rejected, not stripped. */
export function parseVersion(s: string): FileVersion {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(s.trim());
  if (!m) {
    throw new Error(`invalid version string "${s}"`);
  }
  return checkVersion({ major: Number(m[1]), minor: Number(m[2]), micro: Number(m[3]) });
}

export function formatVersion(v: FileVersion): string {
  return `${v.major}.${v.minor}.${v.micro}`;
}

/** The same integer nstructjs passes to getVersionSTRUCT / migrateSTRUCT. */
export function versionToInt(v: FileVersion): number {
  checkVersion(v);
  return v.major * 64 * 64 * 64 + v.minor * 64 * 64 + v.micro * 64;
}
