import { expression, mini, type Friend, type Mood, type Pet, type Pose } from './stage';

// Original pixel sheets. Each colour is a run of whole pixels. Faces, props and feet are
// separate moving parts so the idle and working poses don't scale or blur the artwork.
const ink: Record<string, string> = {
  K: '#311f33', D: '#70243c', R: '#b22f41', r: '#dc4142', c: '#ff7152', h: '#ff9e65',
  Y: '#ffcb65', y: '#ffe799', W: '#fff9ea', w: '#ffecd7', b: '#ff9b91', p: '#ffcfad',
  J: '#4d334a', m: '#896077', v: '#8863b2', V: '#b28ee4', l: '#ddbcff', L: '#f8e7ff',
  B: '#355883', u: '#467fbb', U: '#6ca9ed', t: '#90e3e3', T: '#d4fffd', g: '#61af84',
  G: '#bfe595', o: '#ba6236', f: '#ed894c', s: '#dfa28a', A: '#9c7795', q: '#fff3e0',
};
const sheet = {
  chan: [
    '............RR..........',
    '...........RcR..........',
    '..........RrR...........',
    '.......DDDRrRDDD........',
    '.....DRrrrrrrrrrRDD.K...',
    '....DrrccrrrrrrrRRDKYK..',
    '...DrcchrrrrrcrrrRKyYyK.',
    '..DrrccrrrrrrrcrrrRKYK..',
    '..DrrrrrRrrrRrrrrrRRKD..',
    '.DrrrrrRprrrRprrRrrrRD..',
    '.DrrRrRppRrrRppRprRrRRD.',
    '.DrrRRwwwpRRpwwwppRrRRD.',
    '.DrrRwwwwwwwwwwwwwprRRD.',
    '.DrrRwwwwwwwwwwwwwwrRRD.',
    '.DrRpwwwwwwwwwwwwwwpRRD.',
    '.DrRpwwwwwwwwwwwwwwpRRD.',
    '.DrRpbwwwWWWWWWwwwbpRRD.',
    '.DrrDppwwwwwwwwwwppDRrD.',
    '.DrrrRDKppppppppKDRRrrD.',
    'DrRrrDKJWrryyrrWJKDRrrRD',
    'DrRDDKmmJRDYYDRJmmKDDrrD',
    'DRRDDKJKJJJyyJJJKJKDDRrD',
    '.DDDDKppKKyYyyKKppK.DDD.',
    '..D..KJmKmmKKmmKmJK...D.',
    '......KKKppKKppKKK......',
    '.........KK..KK.........',
    '........KKK..KKK........',
  ],
  ember: [
    '........r.....',
    '.......rc.....',
    '......rch..c..',
    '...c.rchh..c..',
    '...crchhYcccr.',
    '..rchhYyYYhcr.',
    '.rchYYyWYYhhcr',
    'rhhYyWWWWWYhhr',
    'rhYyWWWWWWWYhr',
    'rhYyWWWWWWWYcr',
    'rcYYyWWWWWYhcr',
    '.rhYyyyyyYhcr.',
    '..rchYYYhhcr..',
    '...rrccccrr...',
    '....o....o....',
  ],
  sprout: [
    '...GG....GGgg.',
    '...gGGg.gGGg..',
    '....gggggg....',
    '......g.......',
    '....gttttg....',
    '..gttTTTTttg..',
    '.gtTTTTTTTttg.',
    '.tTTTTTTTTTtg.',
    'gtTTTTTTTTTttg',
    'gtTTTTTTTTTttg',
    '.gtTTTTTTTttg.',
    '..ggttttttgg..',
    '....g....g....',
    '...gg....gg...',
  ],
  pixel: [
    '.......Y........',
    '.......u........',
    '...UUUUUUUUUU...',
    '..UTTTTTTTTTTU..',
    '.uTBKKKKKKKKBTu.',
    'UuTKKKKKKKKKKTuU',
    'UuTKKKKKKKKKKTuU',
    '.uTBKKKKKKKKBTu.',
    '..uTTTTTTTTTTu..',
    '...uuuuuuuuuu...',
    '....BB....BB....',
    '....UU....UU....',
  ],
  chick: [
    '.....Yy.Y.....',
    '....fYyYf.....',
    '...fYyyyYYf...',
    '..fYyWyyyYYf..',
    '.fYyyyyyyyYYf.',
    '.fYyyyyyyyYYf.',
    'fYYyyyyyyyYYYf',
    'fYYyyWWWWyYYYf',
    'fYyyWWWWWWyYYf',
    '.fYYWWWWWWYYf.',
    '..ffYYYYYYff..',
    '....ffffff....',
    '....o....o....',
    '...oo....oo...',
  ],
  cat: [
    '..vV..........Vv....',
    '..VLl........lLV....',
    '..VLblVVVVVVlbLV....',
    '..VllllllllllllV....',
    '.VllVVVVVVVVVVVVv...',
    '.VlVVVVVVVVVVVVVv...',
    '.VVVVVVVVVVVVVVVv...',
    '.VVVVVVVVVVVVVVVv...',
    '.VVVVVVLLLLVVVVVv...',
    '.VVVLLLLLLLLLLVVv...',
    '..VVVLLLLLLLLVVv....',
    '...vvvvvvvvvvvv.....',
    '...vv........vv.....',
    '...Vl........lV.....',
  ],
  dragon: [
    '..Y..........Y......',
    '..fY........Yf......',
    'W..YWWWWWWWWY..W....',
    'wWwwWWWWWWWWwwWw....',
    '.pWWWWWWWWWWWWp.....',
    '..WWWWWWWWWWWW......',
    '..WWWWWWWWWWWW......',
    '.wWWWWWWWWWWWWw.....',
    '.wWWWWWWWWWWWWw.....',
    '..wWWWWqqWWWWw......',
    '..wwwwwwwwwwww......',
    '...pwwwbbwwwp.......',
    '...pppppppppp.......',
    '....pp....pp........',
    '....WW....WW........',
  ],
  whale: [
    '.......UUUUUU.......',
    '....UUUTTTTUUUU.....',
    '...UTUUUUUUUUUUu....',
    '..UUUUUUUUUUUUUuu...',
    '.uUUUUUUUUUUUUUuu...',
    '.uUUUUUUUUUUUUUuu...',
    'uuUUUUUUWTTUUUUuuu..',
    '.uUWWWWWWWWWWWWuu...',
    '..uWWWWWWWWWWWuu....',
    '....BTTTTTTTTB......',
    '......BBBBBB........',
  ],
  crab: [
    '...rrrrrrrrrr...',
    '..cccccccccccc..',
    '..cccccccccccc..',
    '..cccccccccccc..',
    'cccccccccccccccc',
    '.rrccccccccccrr.',
    '...rr......rr...',
    '...r.r....r.r...',
  ],
};
const extras = {
  cowboy: ['....oooooo....', '...offffffo...', '...oYoYYoYo...', 'oooffffffffooo', '.oooooooooooo.'],
  wizard: ['.......Y......', '......YyY.....', '.....vvYv.....', '....vVlVVv....', '...vKYYYKKv...', 'vvVVVVVVVVVVvv'],
  shades: ['..KKKKKKKKKKKK..', '.KKTtKKKKKTtKKK.', '..KKKKK..KKKKK..', '...KKK....KKK...'],
  heart: ['.rr.rr.', 'rcprrrr', 'rcccrrr', '.rccrr.', '..rrr..', '...r...'],
  star: ['...Y...', '...y...', '..yyy..', 'YyyWyyY', '..yyy..', '...y...', '...Y...'],
  stun: ['.YYY.', 'Y...Y', '....Y', '...Y.', '..Y..', '.....', '..Y..'],
  wait: ['.Y.', '.Y.', '.Y.', '.Y.', '...', '.Y.'],
  sleep: ['VVVVV', '...V.', '..V..', '.V...', 'VVVVV'],
  coffee: ['WWWWWWW..', 'pwwwwpWW.', 'pwwwwp.W.', 'pwbbrpWW.', 'pwwwwp...', '.ssss....'],
  donut: ['..fffo..', '.fbbybo.', 'fbWWbbbb', 'fbY..bbh', 'fbw..bbc', 'ofbbbyfo', '.offffo.', '..oooo..'],
  book: ['bwww.wwww', 'bwwwbwwwc', 'bppwbppwc', 'bwwwbwwwc', 'bwwwbwwwc', 'crrrbrrrc'],
  type: ['BBBBBBBBBBB', 'BUUUUUUUUUB', 'BUUUTTTUUUB', 'BUUUTTUUUUB', 'BUUUUUUUUUB', 'BBBBBBBBBBB', 'mAAAAAAAAAm'],
  note: ['...VVVV', '...V..V', '...V..V', '.VVV.VV', 'VVV.VVV', '.V...V.'],
  chat: ['.WWWWWWW.', 'WWWWWWWWW', 'WmWmWmWWW', 'WWWWWWWWW', '.WWWWWWW.', '..WW.....', '..W......'],
  clean: ['.....o', '....o.', '...o..', '..YY..', '.YYY..', 'YYYY..'],
  search: ['.BBB...', 'BTTTB..', 'BTWTB..', 'BTTTB..', '.BBBB..', '....BB.', '.....BB'],
  rocket: ['....r..', '...rrr.', '..WWWrr', '.WTWWr.', 'rWWW...', 'rWr....', '.Y.....'],
  code: ['.U..U.', 'U....U', '.U..U.'],
};
export const toys = ['plant','lamp','candle','crystal','campfire','lantern','stars','coffee','clock','books','vinyl'] as const;
export type Toy = typeof toys[number];
const shelf: Record<Toy, string[]> = {
  plant: ['....ggg....','...gGGgg...','...gGggg.gg','gg.gGggg.gG','gG.ggggg.gg','ggggggggggg','.ggggggggg.','...ggggg...','.hfffffffh.','.coooooooc.','..fcchccf..','..fcccccf..','...ooooo...'],
  lamp: ['..YYYYY..','.YyyYYYy.','.YyYYYYY.','yyyyyyyyy','....o....','....o....','....o....','....o....','..ooooo..','.oofffoo.'],
  candle: ['....Y....','...yY....','...YWY...','....o....','..WWWWW..','..Wwppw..','..Wpppp..','..Wpppp..','ooooooooo'],
  crystal: ['....L....','...LlV...','..LLlVV..','.lLLlVVv.','.lLLlVVv.','..VllVv..','...Vlv...','.KKKKKKK.','KKmmmmmKK'],
  campfire: ['......r...','...r..r...','...rrcr...','..rcchcr..','..rcYYcrr.','.rcYYyYYr.','.ccYyyYc..','..chhhcc..','ooo..ooooo','.ooooooo..','oo.....ooo'],
  lantern: ['...ooo...','..o...o..','.ooooooo.','rrccrrDrr','rrccrrDrr','rrccrrDrr','rrccrrDrr','.ooooooo.','....Y....','...YYY...'],
  stars: ['...ooooo...','...wwwww...','..TTTTTTT..','.TBBBBBBBT.','.TBYBBByBT.','.TBBYBBBBT.','.TBBBBYBBT.','.TBTBBBBBT.','..TTTTTTT..'],
  coffee: extras.coffee,
  clock: ['.oooooooo.', '..T....T..','..TYYYYT..','...TYYT...','....TT....','...TY.T...','..T.Y..T..','..TYYYyT..','.oooooooo.'],
  books: ['..rrrrrrr.', '..rwwwww..','..rrrrrrr.','VVVVVVVVV.','Vwwwwwww..','VVVVVVVVV.','.ggggggggg','.gwwwwwww.','.ggggggggg'],
  vinyl: ['...KKKK...','..KJmmKK..','.KJKKKKKK.','KJKKrrKKKK','KKKrwwrKKK','KKKrwwrKKK','KKKKrrKKJK','.KKKKKKJK.','..KKmmKK..','...KKKK...'],
};
export function sizeOf(id: Friend) {
  const rows = mini(id) ? sheet.crab : sheet[id as keyof typeof sheet];
  return { width: rows[0].length, height: rows.length + (id === 'wizard' ? 6 : id === 'cowboy' ? 5 : id === 'shades' ? 2 : 0) };
}

function brush(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const box = (x: number, y: number, w: number, h: number, c: string) => {
    if (!ink[c]) return;
    ctx.fillStyle = ink[c];
    ctx.fillRect(x, y, w, h);
  };
  const stamp = (rows: string[], x: number, y: number, palette = '', last = rows.length) => {
    for (let i = 0; i < last; i++) {
      const row = rows[i];
      for (let j = 0; j < row.length;) {
        const c = row[j];
        let end = j + 1;
        while (row[end] === c) end++;
        if (c !== '.') box(x + j, y + i, end - j, 1, palette && c === 'c' ? palette : c);
        j = end;
      }
    }
  };
  return { box, stamp };
}
export function drawToy(el: HTMLCanvasElement | null, toy: Toy) {
  const rows = shelf[toy];
  if (!el) return;
  el.width = 14; el.height = 16;
  brush(el)?.stamp(rows, Math.floor((14 - rows[0].length) / 2), 16 - rows.length);
}

export const headroom = 11;
export const flank = 4;
type Portrait = Pick<Pet, 'id' | 'face' | 'held' | 'dest' | 'flying' | 'start' | 'end' | 'pose'>;
export function paint(el: HTMLCanvasElement, pet: Portrait, now: number, mood: Mood, quiet: boolean) {
  const b = brush(el);
  if (!b) return;
  const { stamp, box } = b;
  const { id, face } = pet;
  const { height, width } = sizeOf(id);
  const x = flank, y = headroom, mid = x + Math.floor(width / 2);
  const role = expression(pet, now);
  const action: Pose = role === 'idle' && mood === 'working' && id === 'chan' ? 'type' : role;
  const beat = quiet ? 0 : (Math.floor((now - pet.start) / 125) & 1);
  const stride = pet.dest != null || pet.flying;
  const animate = action !== 'idle' || pet.held || stride;
  const happy = ['pet', 'heart', 'donut', 'coffee', 'wave', 'star', 'chat'].includes(action);
  const sleeping = action === 'sleep' || action === 'blink';
  const look = ['look', 'chat','note'].includes(action) || pet.held || stride ? face : 0;
  const eye = (ex: number, ey: number, c = 'K') => {
    if (sleeping || happy) {
      box(ex - 1, ey, 3, 1, c);
      if (happy && !sleeping) { box(ex - 1, ey + 1, 1, 1, c); box(ex + 1, ey + 1, 1, 1, c); }
    } else if (action === 'stun') stamp(['K.K','.K.','K.K'], ex - 1, ey - 1);
    else box(ex + look, ey, 1, 2, c);
  };
  if (id === 'chan') {
    stamp(sheet.chan, x, y, '', stride ? 24 : 27);
    for (const [i, chin] of [7, 15].entries()) {
      const dx = x + chin;
      if (sleeping || happy || action === 'stun') eye(dx + 1, y + 14);
      else {
        const l = dx + look;
        box(l, y + 12, 3, 4, 'D'); box(l, y + 12, 3, 1, 'K');
        box(l + 1, y + 14, 2, 1, 'r'); box(l + 1, y + 15, 2, 1, 'h');
        box(l, y + 13, 1, 1, 'W'); box(l + (i ? 3 : -1), y + 12, 1, 1, 'K');
      }
      box(dx + (i ? 2 : -2), y + 16, 2, 1, happy ? 'r' : 'b');
      if (stride) {
        const step = i === beat ? 1 : -1;
        box(x + 9 + i * 4 + step, y + 24, 2, 2, 'p');
        box(x + 8 + i * 4 + step, y + (i === beat ? 25 : 26), 3, 1, 'K');
      }
    }
    box(x + 11, y + 16, 2, happy ? 2 : 1, 'D');
    if (action === 'wave' || action === 'pet' || pet.held) {
      stamp(['.pp.','pppp','.JJ.','JJJ.','KK..'], x + 17 + beat, y + 17 - beat);
    }
    if (animate) {
      box(x + 19 + beat, y + 5, 1, 1, 'W');
      box(x + 10 - beat, y + 1, 1, 1, 'c');
    }
  } else if (id === 'ember' || id === 'sprout' || id === 'pixel' || id === 'chick') {
    const lift = animate ? beat : 0;
    stamp(sheet[id], x, y, '', stride ? height - 2 : height);
    const ey = y + (id === 'pixel' ? 5 : id === 'chick' ? 5 : id === 'sprout' ? 7 : 8);
    const color = id === 'pixel' ? 't' : id === 'ember' ? 'D' : 'J';
    eye(mid - 3, ey, color); eye(mid + 2, ey, color);
    if (id === 'pixel') {
      box(mid - 1, y, 1, 1, lift || mood === 'working' ? 'r' : 'Y');
      if (happy || pet.held) stamp(['.r.r.','rrrrr','.rrr.','..r..'], mid - 2, y - 4 - beat);
    } else {
      if (id === 'chick') {
        box(mid - 1, ey + 2, 2, 1, 'f');
        stamp(['.YY', 'Yyf', '.f.'], x - 1, ey + 2 - lift);
        stamp(['YY.', 'fyY', '.f.'], x + width - 2, ey + 2 - lift);
      } else box(mid - 1, ey + 2, 2, 1, id === 'ember' ? 'h' : 'g');
      box(mid - 5, ey + 2, 2, 1, 'b'); box(mid + 3, ey + 2, 2, 1, 'b');
      if (id === 'ember' && lift) stamp(['.Y..','ch..','.ch.'], mid + 1, y - 1);
      if (id === 'sprout' && lift) stamp(['.GG','gGG','gg.'], mid + 3, y - 1);
    }
  } else if (id === 'cat') {
    const lift = animate ? beat : 0;
    stamp(['..vV','..vV','..vV','.vVl','vVl.','vv..'], x + 16, y + 5 - lift);
    stamp(sheet.cat, x, y, '', stride ? 12 : 14);
    eye(x + 5, y + 6); eye(x + 12, y + 6);
    box(x + 8, y + 8, 2, 1, 'J');
    if (happy) { box(x + 3, y + 8, 2, 1, 'b'); box(x + 13, y + 8, 2, 1, 'b'); }
  } else if (id === 'dragon') {
    stamp(['....c','...Yc','..Yf.','.wp..','wp...','p....'], x + 14, y + (animate ? 6 - beat : 6));
    stamp(sheet.dragon, x, y, '', stride ? 13 : 15);
    eye(x + 5, y + 6); eye(x + 10, y + 6);
    box(x + 7, y + 9, 2, 1, 's');
    if (happy) { box(x + 3, y + 8, 2, 1, 'b'); box(x + 11, y + 8, 2, 1, 'b'); }
    if (action === 'wave' || action === 'star') stamp(['.h.c..','cYyhcc','.hh.c.'], x - 4, y + 8 - beat);
  } else if (id === 'whale') {
    stamp(['u...uu','UU.uuu','.Uuuu.','..uu..','..uu..'], x + 15, y + 2 - (animate ? beat : 0));
    stamp(sheet.whale, x, y);
    eye(x + 5, y + 4); eye(x + 12, y + 4);
    if (happy) stamp(['t...t','.t.t.','..T..','..t..'], x + 7, y - 4 - beat);
  } else {
    const cy = y + height - 8;
    stamp(sheet.crab, x, cy, id === 'wizard' ? 'V' : id === 'cowboy' ? 'f' : 'c', stride ? 6 : 8);
    if (id === 'shades') stamp(extras.shades, x, cy + 1);
    else {
      stamp(extras[id], x + 1, y + (animate ? -beat : 0));
      eye(x + 5, cy + 2); eye(x + 10, cy + 2);
    }
    if (animate) { box(x, cy + 2 - beat, 2, 3, 'r'); box(x + 14, cy + 2 - beat, 2, 3, 'r'); }
  }
  if (stride && id !== 'chan' && id !== 'whale') {
    const color = id === 'cat' ? 'v' : id === 'dragon' ? 'w' : id === 'sprout' ? 'g' : id === 'pixel' ? 'U' : id === 'chick' ? 'o' : 'r';
    for (const i of [-1,1]) box(mid + i * 4 + (beat ? 0 : -2), y + height - 2, 2, i === (beat ? -1 : 1) ? 2 : 1, color);
  }
  const tool = action === 'tune' ? 'star' : action === 'send' ? 'rocket' : action;
  if (tool === 'coffee' || tool === 'donut' || tool === 'type' || tool === 'book' || tool === 'clean' || tool === 'search') {
    const prop = extras[tool];
    stamp(prop, mid - Math.floor(prop[0].length / 2), y + height - prop.length - (tool === 'type' ? 0 : beat));
    if (tool === 'type') box(mid + 1 + beat, y + height - 3, 1, 1, 'W');
  }
  const symbol = pet.held ? 'heart' : action === 'pet' || tool === 'coffee' || tool === 'donut' ? 'heart'
    : tool === 'sleep' || tool === 'star' || tool === 'heart' || tool === 'stun' || tool === 'chat' || tool === 'note' || tool === 'rocket' || tool === 'code' ? tool
    : (id === 'chan' || action === 'look') && mood === 'waiting' ? 'wait' : id === 'chan' && mood === 'error' ? 'stun' : null;
  if (symbol) {
    const rows = extras[symbol];
    stamp(rows, mid + (id === 'whale' || symbol === 'sleep' ? 2 : -Math.floor(rows[0].length / 2)), y - 2 - rows.length - beat);
  }
}
