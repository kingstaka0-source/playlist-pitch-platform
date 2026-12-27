const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.join(__dirname, "..");
function load(relative, imports = {}, extra = "") {
  const file = path.join(root, relative);
  const source = fs.readFileSync(file, "utf8") + extra;
  const js = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const mod = { exports: {} };
  const localRequire = (name) => {
    if (!Object.hasOwn(imports, name)) throw new Error(`Unexpected dependency: ${name}`);
    return imports[name];
  };
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}
const helper = load("src/lib/trackGenres.ts");
const scorer = load("src/matching.ts", { "./db": { prisma: {} }, "./lib/trackGenres": helper },
  "\nexport { computeFinalScore, getTrackGenreProfile, getPlaylistGenreProfile };\n");
const score = (genres, name, playlistGenres = []) => scorer.computeFinalScore(
  { title: "After Moonlight", artists: ["Unknown artist"], genres, audioFeatures: {} },
  { name, genres: playlistGenres, spotifyPlaylistId: "fixture", curator: {} }, []
);
assert.deepEqual(helper.parseTrackGenres([" R&B ", "rnb", "Soul"]), ["rnb", "soul"]);
assert.deepEqual(helper.parseTrackGenres(["Christmas", "xmas", "holidays", "seasonal music"]), ["holiday"]);
assert.ok(score(["xmas"], "Christmas Music Classics") >= 40);
assert.ok(score(["holiday"], "Seasonal Music Collection") >= 40);
assert.ok(score(["christmas"], "Roots Reggae Sessions", ["reggae"]) < 40);
console.log("PASS holiday genre matching");
assert.equal(helper.parseTrackGenres([1]), null);
assert.equal(helper.parseTrackGenres(Array(11).fill("soul")), null);
assert.equal(helper.hasMatchableAudioFeatures({}), false);
assert.equal(helper.hasMatchableAudioFeatures({ tempo: 90, danceability: .5, energy: .5, valence: .5 }), true);
for (const [genres, playlist] of [
  [["R&B"], "Soulful R&B"], [["reggae"], "Roots Reggae Sessions"],
  [["house"], "Deep House Essentials"], [["techno"], "Underground Techno"],
  [["classical"], "Classical Concerts"], [["jazz"], "Late Night Jazz"],
  [["kaseko"], "Surinamese Kaseko"],
]) {
  const result = score(genres, playlist);
  assert.ok(result >= 40, `${genres.join(", ")} vs ${playlist}: ${result}`);
  console.log(`PASS ${genres.join(", ")} vs ${playlist}: ${result}`);
}
assert.ok(score(["house"], "Roots Reggae Sessions", ["reggae"]) < 40);
assert.equal(score([], "Deep House Essentials", ["house"]), 0);
assert.ok(!scorer.getPlaylistGenreProfile({ name: "Trap Sessions" }).includes("rap"));
assert.deepEqual(scorer.getTrackGenreProfile({ title: "Jazz", artists: ["King Staka"], genres: [] }), []);
console.log("PASS genre normalization, no unsupported matches, no artist-name guessing");
