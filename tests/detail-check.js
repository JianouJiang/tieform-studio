// Executed in the browser by tests/browser.py, against the served modules.
async () => {
  const { reconstruct } = await import(new URL('js/pattern.js', document.baseURI));
  const { selectFabric } = await import(new URL('js/detect.js', document.baseURI));
  const make = (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  };
  const colors = (tile, predicate) => {
    const rgb = tile.getContext('2d').getImageData(0, 0, tile.width, tile.height).data;
    let hits = 0;
    for (let p = 0; p < rgb.length; p += 4) {
      if (predicate(rgb[p], rgb[p + 1], rgb[p + 2])) hits++;
    }
    return hits / (tile.width * tile.height);
  };
  const high = make(802, 630), ctx = high.getContext('2d'), im = ctx.createImageData(high.width, high.height);
  for (let y = 0; y < high.height; y++) for (let x = 0; x < high.width; x++) {
    const u = ((x + 11) / 127.6) % 1, v = ((y + 22) / 121.3) % 1, t = (u + v) % 1;
    let rgb = [29, 44, 68];
    if (t > .13 && t < .4) rgb = [154, 63, 64];
    if ((t > .09 && t < .12) || (t > .42 && t < .46)) rgb = [235, 202, 118];
    if (Math.abs(u - .75) + Math.abs(v - .92) < .135) rgb = [40, 196, 153];
    im.data.set([...rgb, 255], 4 * (y * high.width + x));
  }
  ctx.putImageData(im, 0, 0);
  const small = make(93, 73), sc = small.getContext('2d');
  sc.imageSmoothingQuality = 'high';
  sc.drawImage(high, 0, 0, small.width, small.height);
  const jpeg = new Image();
  jpeg.src = small.toDataURL('image/jpeg', .84);
  await jpeg.decode();
  const mixed = reconstruct(jpeg, { x: 1, y: 1, w: 91, h: 71 });
  const accent = (r,g,b)=>g-r>30 && g-b>6;
  sc.drawImage(jpeg,0,0);
  const inputTeal=colors(small,accent);
  const teal = colors(mixed.tile,accent);

  const sparse = make(32, 58), p = sparse.getContext('2d');
  p.fillStyle = '#273045'; p.fillRect(0, 0, 32, 58);
  for (const [x, y] of [[7, 13], [21, 41]]) {
    p.fillStyle = '#ddad54'; p.fillRect(x - 4, y - 6, 8, 11);
    p.fillStyle = '#f0eada'; p.fillRect(x - 2, y - 3, 4, 5);
    p.fillStyle = '#53346b'; p.fillRect(x, y, 2, 3);
  }
  const two = reconstruct(sparse, { x: 0, y: 0, w: 32, h: 58 });

  const photo = make(160, 180), pc = photo.getContext('2d');
  pc.fillStyle = '#333639'; pc.fillRect(0, 0, 160, 180);
  pc.fillStyle = '#dce9fa'; pc.fillRect(30, 10, 110, 170);
  pc.fillStyle = '#779acc'; pc.beginPath(); pc.moveTo(32, 50); pc.lineTo(65, 122); pc.lineTo(44, 132); pc.fill();
  const centre = y => 48 + (y - 20) * .44;
  for (let y = 20; y < 175; y++) for (let x = Math.round(centre(y) - 11); x < centre(y) + 11; x++) {
    pc.fillStyle = ((x + y) % 7 < 1 || (x - y + 350) % 7 < 1) ? '#939bac' : '#24304c'; pc.fillRect(x, y, 1, 1);
  }
  const { rect } = selectFabric(photo, { originX: 36, originY: 20, width: 92, height: 155 });
  let coverage=0;
  for (let y=0;y<12;y++)for(let x=0;x<12;x++){
    const px=rect.x+(x+.5)*rect.w/12,py=rect.y+(y+.5)*rect.h/12;
    if(Math.abs(px-centre(py))<=11)coverage++;
  }
  const plain=make(12,11), solid=plain.getContext('2d');
  solid.fillStyle='rgb(83,47,71)';solid.fillRect(0,0,12,11);
  const single=reconstruct(plain,{x:0,y:0,w:12,h:11});
  return {
    teal, inputTeal, aligned: mixed.copies, repeatY: mixed.b[1], retained: two.note, secondRow: two.b[1],
    tileWidth: two.tile.width, flat: colors(single.tile,(r,g,b)=>r===83&&g===47&&b===71), coverage:coverage/144
  };
}
