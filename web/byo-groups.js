// SPDX-License-Identifier: GPL-3.0-or-later
// Which archive belongs to which group, and what the presets select.
//
// This is the single source of truth the wizard's size arithmetic and the manifest both read.
// It replaces the flat ZH_BIGS/BASE_BIGS arrays that byo-assets.js used to carry, which had no
// notion of groups and so could not offer a choice. Groups mirror scripts/pack-assets.sh, which
// is the packaged-bundle equivalent of the same decision.
//
// `zh` names are looked up in the picked folder root; `base` names in a ZH_Generals/ or
// Generals/ subfolder (Zero Hour installs over Generals). A .big cannot be split, so a group is
// the smallest thing a player can choose.
//
// `loose` is for content that is not in an archive: { dir, names } pairs, in the order the engine
// looks for them. Only the videos use it. It is NOT the same as the small directories ingest()
// always copies (Scripts, Cursors, WaterPlane); this is a group the player has to choose.
(function () {
  'use strict';

  function bik(n) { return n + '.bik'; }
  var ENGLISH_MOVIES = ['EA_LOGO', 'EA_LOGO640', 'sizzle_review', 'sizzle_review640'];
  ['USA', 'GLA', 'China'].forEach(function (side) {
    for (var i = 1; i <= 5; i++) ENGLISH_MOVIES.push('MD_' + side + '0' + i + '_0');
  });
  ['Air', 'Boss', 'Demol', 'Infantry', 'Laser', 'Nuke', 'Stealth', 'Super', 'Tank', 'Thrax']
    .forEach(function (g) { ENGLISH_MOVIES.push('Comp_' + g + 'Gen_000', 'Comp_' + g + 'Gen_inv_000'); });

  var GROUPS = {
    core: {
      id: 'core', label: 'Core and UI', required: true, bik: false,
      zh: ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
           'TexturesZH.big', 'TerrainZH.big'],
      base: []
    },
    ingame: {
      id: 'ingame', label: 'Maps and models', required: true, bik: false,
      zh: ['W3DZH.big', 'MapsZH.big'],
      base: ['Textures.big', 'W3D.big', 'Terrain.big', 'maps.big']
    },
    music: {
      id: 'music', label: 'Music and sound effects', required: false, bik: false,
      // KNOWN LIMITATION -- `Music.big` deliberately appears ONCE, not in both lists. A real
      // install has two distinct files by that name: one in the Zero Hour root and one in the
      // base-Generals subfolder (~152 MB). Both findFile() and writeToOPFS() are keyed by BARE
      // FILENAME, so the two cannot coexist in OPFS -- and listing the name twice made scanFolder
      // resolve both entries to the SAME root file and count its bytes twice, showing the player a
      // size larger than anything that would ever be written. One entry: counted once, imported
      // once. The base-game copy is shadowed by the Zero Hour one, which matches the engine's own
      // archive precedence (ZH wins), so what plays is what the engine would have used anyway.
      zh: ['AudioZH.big', 'AudioEnglishZH.big', 'MusicZH.big', 'Music.big'],
      base: ['Audio.big', 'AudioEnglish.big']
    },
    speech: {
      id: 'speech', label: 'Voices and EVA announcer', required: false, bik: false,
      zh: ['SpeechZH.big', 'SpeechEnglishZH.big'],
      base: ['Speech.big', 'SpeechEnglish.big']
    },
    // Off by default: no preset names it, it is a separate checkbox.
    //
    // These are exactly the files Zero Hour's Video.ini can play. The spelling matters: the engine
    // looks an on-demand file up case-SENSITIVELY, by the name it builds itself (the Video.ini
    // name plus ".bik"), while a retail folder has EA_LOGO.BIK. Files are found in any case and
    // stored under the names here. The base game's own movies (ZH_Generals/Data/Movies) are not
    // listed because Zero Hour never plays them.
    movies: {
      id: 'movies', label: 'Videos', required: false, bik: true, zh: [], base: [],
      loose: [
        { dir: 'Data/English/Movies', names: ENGLISH_MOVIES.map(bik) },
        { dir: 'Data/Movies', names: ['GC_Background', 'VS_small'].map(bik) }
      ]
    }
  };

  // A selection only ever names the OPTIONAL groups; required ones are always in.
  var PRESETS = {
    skirmish: { music: true, speech: false },
    full:     { music: true, speech: true }
  };

  function enabled(id, selection) {
    return GROUPS[id].required || !!(selection && selection[id]);
  }

  // Deduplicated, in a stable import order: required groups first so a half-finished import is
  // as useful as possible.
  function archivesFor(selection) {
    var out = [], seen = {};
    ['core', 'ingame', 'music', 'speech'].forEach(function (id) {
      if (!enabled(id, selection)) return;
      var g = GROUPS[id];
      g.zh.concat(g.base).forEach(function (name) {
        if (seen[name]) return;
        seen[name] = true;
        out.push({ name: name, group: id });
      });
    });
    return out;
  }

  // The loose files a selection names, as { name, dir, path, group }.
  function looseFor(selection) {
    var out = [];
    Object.keys(GROUPS).forEach(function (id) {
      if (!GROUPS[id].loose || !enabled(id, selection)) return;
      GROUPS[id].loose.forEach(function (l) {
        l.names.forEach(function (n) { out.push({ name: n, dir: l.dir, path: l.dir + '/' + n, group: id }); });
      });
    });
    return out;
  }

  // The stored path for a movie at `path` (any case), or null if it is not in a movie directory.
  // A .bik this file does not list keeps its name, with the extension the engine asks for.
  function moviePath(path) {
    var lower = path.toLowerCase(), all = looseFor({ movies: true });
    for (var i = 0; i < all.length; i++) if (all[i].path.toLowerCase() === lower) return all[i].path;
    for (var d = 0; d < GROUPS.movies.loose.length; d++) {
      var dir = GROUPS.movies.loose[d].dir, rest = path.slice(dir.length + 1);
      if (lower.indexOf(dir.toLowerCase() + '/') === 0 && rest.indexOf('/') < 0 && /\.bik$/i.test(rest)) {
        return dir + '/' + rest.replace(/\.bik$/i, '.bik');
      }
    }
    return null;
  }

  function groupOf(name) {
    if (/\.bik$/i.test(name)) return 'movies';
    for (var id in GROUPS) {
      if (GROUPS[id].zh.indexOf(name) >= 0 || GROUPS[id].base.indexOf(name) >= 0) return id;
    }
    return null;
  }

  window.GXByoGroups = { GROUPS: GROUPS, PRESETS: PRESETS, archivesFor: archivesFor,
    looseFor: looseFor, moviePath: moviePath, groupOf: groupOf, enabled: enabled };
})();
