// An AmigaDOS program, started at once: the base config tools/build.mjs packages a game with
// (its file, model and memory given on build.mjs's command line). Copy it to web/config.js to
// set up a page for one game by hand.
export default {
  ui: {
    title: 'Amiga',
    clickToStart: true,
  },

  model: 'a500',

  media: {
    file: 'games/GAME',
  },

  display: {
    aspect: '4:3',
    scanlines: 0,
    filter: true,
  },
};
