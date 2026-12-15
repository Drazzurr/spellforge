'use strict';
// Paints a black bar across the top of a PNG (a stand-in for a wrong title).
const png = require('../../lib/png');
module.exports = (buf) => {
  const img = png.decode(buf);
  for (let y = 10; y < 30; y++) for (let x = 20; x < 150; x++) img.data.fill(0, (y * img.width + x) * 4, (y * img.width + x) * 4 + 3);
  return png.encode(img);
};
