export default {
  ui: {
    title: 'Amiga',
    clickToStart: true,
  },

  model: 'a500',       // 'a500', 'a600' or 'a1200'

  media: {
    // file: 'games/mygame',  // an AmigaDOS program, or a ZIP of a game's files
  },

  display: {
    aspect: '4:3',
    scanlines: 0,
    filter: true,        // CRT filter: bulge, corners, glow, mask (or an object of settings)
  },
};
