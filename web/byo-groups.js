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
(function () {
  'use strict';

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

  function groupOf(name) {
    for (var id in GROUPS) {
      if (GROUPS[id].zh.indexOf(name) >= 0 || GROUPS[id].base.indexOf(name) >= 0) return id;
    }
    return null;
  }

  window.GXByoGroups = { GROUPS: GROUPS, PRESETS: PRESETS, archivesFor: archivesFor,
    groupOf: groupOf, enabled: enabled };
})();
