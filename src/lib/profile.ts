import fs from "node:fs";
import path from "node:path";

import AdmZip from "adm-zip";

import { ApplianceProfile, ApplianceProfileJson } from "./types";
import { parseFeatureMapping } from "./profileXml";

interface ProfileFiles {
  baseDir: string;
  jsonPath: string;
  profile: ApplianceProfileJson;
  profileFile?: string;
  readDocument?: (fileName: string) => string | undefined;
}

export function loadProfiles(profilePath: string): ApplianceProfile[] {
  if (!profilePath) {
    return [];
  }

  const stat = fs.statSync(profilePath);
  const profileFiles: ProfileFiles[] = [];

  if (stat.isDirectory()) {
    profileFiles.push(...findProfileJsonFiles(profilePath));
    profileFiles.push(...findZipProfileFiles(profilePath));
  } else if (stat.isFile() && profilePath.toLowerCase().endsWith(".zip")) {
    profileFiles.push(...readZipProfileFiles(profilePath));
  } else if (stat.isFile() && profilePath.toLowerCase().endsWith(".json")) {
    profileFiles.push(...findProfileJsonFiles(path.dirname(profilePath)));
  } else {
    throw new Error(`Unsupported profile path: ${profilePath}`);
  }

  return deduplicateProfiles(profileFiles).map(loadProfileFromFiles);
}

function safeRelativeName(name: string): string | undefined {
  const normalized = name.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || normalized.split("/").includes("..")) return undefined;
  return path.posix.normalize(normalized);
}

function readZipProfileFiles(zipPath: string): ProfileFiles[] {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries().flatMap(entry => {
    const name = safeRelativeName(entry.entryName);
    return !entry.isDirectory && name ? [{ entry, name }] : [];
  });
  const result: ProfileFiles[] = [];
  for (const { entry, name } of entries) {
    if (!name.toLowerCase().endsWith(".json")) continue;
    try {
      const profile = JSON.parse(zip.readAsText(entry)) as ApplianceProfileJson;
      if (!profile.haId || !profile.key) continue;
      const base = path.posix.dirname(name);
      const readDocument = (fileName: string): string | undefined => {
        const requested = safeRelativeName(fileName);
        if (!requested) return undefined;
        const expected = path.posix.join(base, requested);
        const exact = entries.filter(item => item.name === expected);
        if (exact.length === 1) return zip.readAsText(exact[0].entry);
        if (exact.length > 1) return undefined;
        // The v2 downloader preserves the archive's original entry names.
        // Match a uniquely named appliance document even if the vendor placed it
        // in a subdirectory; never choose arbitrarily between two matching files.
        const byName = entries.filter(item => path.posix.basename(item.name) === path.posix.basename(requested));
        return byName.length === 1 ? zip.readAsText(byName[0].entry) : undefined;
      };
      result.push({ baseDir: base, jsonPath: name, profile, profileFile: zipPath, readDocument });
    } catch {
      // Ignore unrelated JSON and unreadable individual entries.
    }
  }
  return result;
}

function findZipProfileFiles(baseDir: string): ProfileFiles[] {
  const result: ProfileFiles[] = [];

  for (const filePath of findFiles(baseDir, file => file.toLowerCase().endsWith(".zip"))) {
    try {
      result.push(...readZipProfileFiles(filePath));
    } catch {
      // Ignore non-profile or broken ZIP files in the configured profile directory.
    }
  }

  return result;
}

function findProfileJsonFiles(baseDir: string, profileFile?: string): ProfileFiles[] {
  const result: ProfileFiles[] = [];

  for (const filePath of findFiles(baseDir, file => file.toLowerCase().endsWith(".json"))) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as ApplianceProfileJson;
      if (parsed.haId && parsed.key) {
        result.push({ baseDir: path.dirname(filePath), jsonPath: filePath, profile: parsed, profileFile });
      }
    } catch {
      // Ignore unrelated JSON files in profile directories.
    }
  }

  return result;
}

function findFiles(baseDir: string, predicate: (fileName: string) => boolean): string[] {
  const result: string[] = [];

  for (const file of fs.readdirSync(baseDir)) {
    const filePath = path.join(baseDir, file);
    const stat = fs.statSync(filePath);

    if (stat.isDirectory()) {
      result.push(...findFiles(filePath, predicate));
      continue;
    }

    if (stat.isFile() && predicate(file)) {
      result.push(filePath);
    }
  }

  return result;
}

function deduplicateProfiles(files: ProfileFiles[]): ProfileFiles[] {
  const result = new Map<string, ProfileFiles>();

  for (const file of files) {
    const existing = result.get(file.profile.haId);
    if (!existing || (!existing.profileFile && file.profileFile)) {
      result.set(file.profile.haId, file);
    }
  }

  return Array.from(result.values());
}

function loadProfileFromFiles(files: ProfileFiles): ApplianceProfile {
  const { baseDir, profile } = files;

  const readDocument = (fileName: string): string => {
    const safeName = safeRelativeName(fileName);
    if (!safeName) return "";
    if (files.readDocument) return files.readDocument(safeName) ?? "";
    const filePath = path.join(baseDir, safeName);
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile() ? fs.readFileSync(filePath, "utf8") : "";
  };
  const featureMappingXml = readDocument(profile.featureMappingFileName ?? `${profile.haId}_FeatureMapping.xml`);
  const deviceDescriptionXml = readDocument(profile.deviceDescriptionFileName ?? `${profile.haId}_DeviceDescription.xml`);

  return {
    haId: profile.haId,
    type: profile.type ?? "Unknown",
    serialNumber: profile.serialNumber,
    brand: profile.brand,
    vib: profile.vib,
    mac: profile.mac,
    connectionType: profile.connectionType ?? "AES",
    key: requiredString(profile.key, `Missing key in ${files.jsonPath}`),
    iv: profile.iv,
    profileFile: files.profileFile,
    featureMapping: parseFeatureMapping(featureMappingXml, deviceDescriptionXml),
  };
}

function requiredString(value: string | undefined, message: string): string {
  if (!value) {
    throw new Error(message);
  }
  return value;
}
