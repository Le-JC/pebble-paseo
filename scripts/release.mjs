// Prints "release=true" when the version in package.json is not in the Pebble appstore yet.
// Writes version.txt and notes.txt into the folder given as argument, for .github/workflows/publish.yml.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const APP = "https://appstore-api.repebble.com/api/v1/apps/id/e31b4804704e4eda913232d7";
const { version, pebble } = JSON.parse(readFileSync("package.json", "utf8"));

const response = await fetch(APP);
if (!response.ok) throw new Error(`The appstore answered ${response.status}`);
const { data } = await response.json();
const app = Array.isArray(data) ? data[0] : data;
if (app?.uuid !== pebble.uuid || !app.changelog?.length) throw new Error("Unexpected appstore answer");
const release = !app.changelog.some((entry) => entry.version === version);

const line = readFileSync("store/listing.md", "utf8").split("\n").find((l) => l.startsWith(`${version}: `));
if (release && !line) throw new Error(`Add release notes for ${version} to store/listing.md`);

mkdirSync(process.argv[2], { recursive: true });
writeFileSync(`${process.argv[2]}/version.txt`, version);
writeFileSync(`${process.argv[2]}/notes.txt`, line ? line.slice(version.length + 2) : "");
console.log(`release=${release}`);
