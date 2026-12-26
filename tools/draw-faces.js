// Draws 8 distinct editorial illustrated portraits in public/faces/sample-1..8.svg.
// Run with: tools/run.sh node tools/draw-faces.js
import { mkdirSync, writeFileSync } from 'node:fs';

const channels = colour => colour.match(/\w\w/g).map(pair => parseInt(pair, 16));
const towards = (colour, other, amount) =>
  `#${channels(colour).map((v, i) => Math.round(v + (channels(other)[i] - v) * amount).toString(16).padStart(2, '0')).join('')}`;
const darker = (colour, amount = 0.2) => towards(colour, '#1f1218', amount);
const lighter = (colour, amount = 0.2) => towards(colour, '#ffffff', amount);

const area = (d, fill, more = '') => `<path d="${d}" fill="${fill}"${more}/>`;
const stroke = (d, colour, width, cap = 'round') =>
  `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="${cap}" stroke-linejoin="round"/>`;
const disc = (x, y, r, fill) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const ring = (x, y, r, colour, width) => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${colour}" stroke-width="${width}"/>`;
const oval = (x, y, rx, ry, fill) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}"/>`;
const both = draw => draw(x => x) + draw(x => 800 - x);

const BACKDROPS = {
  halo: w => `<rect width="800" height="1000" fill="${w}"/>` + disc(400, 440, 310, lighter(w, 0.18)),
  diagonal: w => `<rect width="800" height="1000" fill="${w}"/>` + area('M0 0H800V620L0 920Z', lighter(w, 0.14)),
  arch: w => `<rect width="800" height="1000" fill="${w}"/>` + area('M130 1000V410C130 250 250 130 400 130C550 130 670 250 670 410V1000Z', lighter(w, 0.2)),
  horizon: w => `<rect width="800" height="1000" fill="${lighter(w, 0.16)}"/>` + `<rect y="580" width="800" height="420" fill="${darker(w, 0.12)}"/>`
};

const HEADS = {
  heart: 'M278 398C278 292 328 242 400 242C472 242 522 292 522 398V454C522 548 456 634 400 642C344 634 278 548 278 454Z',
  square: 'M272 392C272 288 320 240 400 240C480 240 528 288 528 392V492C528 578 486 638 400 644C314 638 272 578 272 492Z',
  oval: 'M284 406C284 296 330 238 400 238C470 238 516 296 516 406V476C516 574 464 646 400 646C336 646 284 574 284 476Z',
  round: 'M268 414C268 302 322 246 400 246C478 246 532 302 532 414V474C532 576 476 642 400 642C324 642 268 576 268 474Z',
  angular: 'M276 388C276 284 324 234 400 234C476 234 524 284 524 388V484L476 604C454 634 428 648 400 648C372 648 346 634 324 604L276 484Z'
};

const SHOULDERS = {
  narrow: 'M116 1000V936C116 838 192 782 312 748C338 740 350 730 354 716H446C450 730 462 740 488 748C608 782 684 838 684 936V1000Z',
  broad: 'M68 1000V922C68 820 154 768 292 736C326 728 342 720 346 708H454C458 720 474 728 508 736C646 768 732 820 732 922V1000Z',
  medium: 'M92 1000V928C92 828 172 774 300 742C330 735 345 728 348 716H452C455 728 470 735 500 742C628 774 708 828 708 928V1000Z'
};

const clothes = {
  crew: (c, skin, build) =>
    area(SHOULDERS[build], c) +
    area('M334 726C348 802 452 802 466 726Z', skin) +
    stroke('M330 730C346 810 454 810 470 730', darker(c, 0.2), 18),
  cardigan: (c, skin, build) =>
    area(SHOULDERS[build], c) +
    area('M340 716L400 880L460 716Z', lighter(c, 0.65)) +
    stroke('M338 718L400 884L462 718', darker(c, 0.22), 12) +
    stroke('M400 884V1000', darker(c, 0.28), 6),
  shirt: (c, _skin, build) =>
    area(SHOULDERS[build], c) +
    area('M344 710L282 752L334 838L400 772Z', lighter(c, 0.18)) +
    area('M456 710L518 752L466 838L400 772Z', lighter(c, 0.18)) +
    stroke('M400 784V1000', darker(c, 0.32), 6) +
    disc(400, 856, 7.5, lighter(c, 0.58)) + disc(400, 934, 7.5, lighter(c, 0.58)),
  roll: (c, _skin, build) =>
    area(SHOULDERS[build], c) +
    area('M334 686C334 664 466 664 466 686L476 752C476 782 324 782 324 752Z', lighter(c, 0.18)) +
    stroke('M334 720C362 738 438 738 466 720', darker(c, 0.16), 6)
};

const behind = {
  bob: h => area('M220 416C220 266 290 186 400 186C510 186 580 266 580 416V642C580 670 560 684 534 684H266C240 684 220 670 220 642Z', h),
  long: h => area('M400 180C270 180 212 276 212 432V872H588V432C588 276 530 180 400 180Z', darker(h, 0.22)),
  afro: h => disc(400, 364, 232, h) + disc(270, 330, 110, h) + disc(530, 330, 110, h)
};

const inFront = {
  bob: h =>
    area('M268 424C260 296 310 226 400 226C490 226 540 296 532 424C520 392 498 382 472 382H328C302 382 280 392 268 424Z', h) +
    stroke('M346 380V304M396 380V284M448 380V306', darker(h, 0.34), 5),
  long: h =>
    area('M400 220C308 220 258 298 260 448C302 420 374 344 394 260C422 346 498 420 540 448C542 298 492 220 400 220Z', h) +
    area('M262 430C240 560 228 724 238 886C252 912 316 912 328 886C316 742 304 600 292 468Z', h) +
    area('M538 430C560 560 572 724 562 886C548 912 484 912 472 886C484 742 496 600 508 468Z', h),
  afro: h => area('M272 424C270 318 318 268 400 268C482 268 530 318 528 424C558 326 510 204 400 204C290 204 242 326 272 424Z', h),
  curls: h =>
    [[238, 376, 54], [250, 304, 56], [288, 246, 56], [342, 208, 56], [400, 194, 58], [458, 208, 56], [512, 246, 56], [550, 304, 56], [562, 376, 54],
     [248, 438, 44], [552, 438, 44], [300, 310, 44], [350, 280, 46], [400, 268, 46], [450, 280, 46], [500, 310, 44]]
      .map(([x, y, r]) => disc(x, y, r, h)).join('') +
    stroke('M328 214C340 192 372 190 382 210M446 208C458 190 486 198 490 220M274 300C280 278 306 272 318 288', lighter(h, 0.2), 7),
  short: h =>
    area('M268 426C250 294 300 192 418 194C524 196 556 290 532 426C524 390 516 362 498 338C444 344 368 330 326 292C316 338 288 368 268 426Z', h) +
    stroke('M338 282C378 310 440 318 492 310', darker(h, 0.16), 6),
  beanie: (_h, hat) =>
    area('M260 378C254 234 316 172 400 172C484 172 546 234 540 378Z', hat) +
    disc(400, 164, 34, lighter(hat, 0.36)) +
    stroke('M334 334V230M400 334V204M466 334V230', darker(hat, 0.16), 7) +
    `<rect x="246" y="334" width="308" height="66" rx="28" fill="${darker(hat, 0.2)}"/>`,
  scarf: (_h, c) =>
    area('M400 190C296 190 246 288 250 430C252 566 300 690 400 704C500 690 548 566 550 430C554 288 504 190 400 190ZM400 286C464 286 508 350 508 446C508 552 462 624 400 624C338 624 292 552 292 446C292 350 336 286 400 286Z', c, ' fill-rule="evenodd"') +
    stroke('M286 612C330 700 452 720 540 636M250 700C330 784 470 790 566 712', darker(c, 0.22), 8) +
    stroke('M308 260C342 224 458 224 492 260', lighter(c, 0.22), 6),
  none: () => ''
};

const NOSES = {
  soft: s => stroke('M402 448C398 478 388 498 392 508C398 517 412 517 418 509', s, 7.5),
  bridge: s => stroke('M400 436L392 504C396 514 412 514 418 506', s, 8),
  wide: s => stroke('M400 446V498M384 508C394 520 406 520 416 508', s, 8),
  button: s => stroke('M392 506C398 516 410 516 416 506', s, 8.5)
};

const MOUTHS = {
  smile: lip => stroke('M356 560Q400 600 444 560', lip, 10),
  warm: lip => area('M354 556Q400 572 446 556Q428 594 400 594Q372 594 354 556Z', lip),
  calm: lip => stroke('M366 566Q400 578 434 566', lip, 9.5),
  laugh: lip =>
    area('M348 550H452C450 600 428 620 400 620C372 620 350 600 348 550Z', lip) +
    area('M358 550H442C441 566 436 572 428 572H372C364 572 359 566 358 550Z', '#ffffff')
};

const GLASSES = {
  round: () =>
    both(at => ring(at(344), 446, 44, '#24242c', 8.5) + stroke(`M${at(300)} 440L${at(276)} 432`, '#24242c', 8)) +
    stroke('M388 440Q400 430 412 440', '#24242c', 8.5),
  rect: () =>
    `<rect x="298" y="416" width="90" height="60" rx="14" fill="none" stroke="#2c2628" stroke-width="8.5"/>` +
    `<rect x="412" y="416" width="90" height="60" rx="14" fill="none" stroke="#2c2628" stroke-width="8.5"/>` +
    stroke('M388 438H412M298 434L274 428M502 434L526 428', '#2c2628', 8)
};

function draw({
  wall, backdrop = 'halo', head = 'oval', build = 'medium', skin, hair, wears, colour, style, hat,
  nose = 'soft', mouth = 'smile', eyeSpacing = 54, browArch = 14,
  beard, glasses, hoops, freckles, laughter, shine, brow = darker(hair, 0.12), bareEars = true
}) {
  const shade = darker(skin, 0.24), lip = towards(skin, '#7c1f2c', 0.7);
  const eyeX = 400 - eyeSpacing;
  return [
    BACKDROPS[backdrop](wall),
    behind[style]?.(hair) ?? '',
    `<rect x="348" y="560" width="104" height="200" fill="${shade}"/>`,
    clothes[wears](colour, shade, build),
    style === 'scarf' ? area('M400 168C268 168 208 262 212 420C214 560 194 664 128 806C220 872 580 872 672 806C606 664 586 560 588 420C592 262 532 168 400 168Z', darker(hat, 0.14)) : '',
    bareEars ? both(at => disc(at(274), 460, 28, skin) + stroke(`M${at(266)} 448Q${at(256)} 460 ${at(266)} 476`, shade, 5.5)) : '',
    area(HEADS[head], skin),
    shine ? stroke('M332 312Q354 282 390 274', lighter(skin, 0.28), 11) : '',
    both(at => oval(at(322), 518, 24, 14, towards(skin, '#df5c4f', 0.22))),
    beard ? area('M274 470C270 594 318 684 400 684C482 684 530 594 526 470C514 520 490 540 452 536C426 522 374 522 348 536C310 540 286 520 274 470Z', beard) : '',
    NOSES[nose](shade),
    MOUTHS[mouth](beard ? darker(beard, 0.5) : lip),
    freckles ? both(at => [[310, 502], [328, 512], [346, 500], [322, 528], [340, 524]].map(([x, y]) => disc(at(x), y, 4.2, darker(skin, 0.38))).join('')) : '',
    laughter ? both(at => stroke(`M${at(332)} 534Q${at(322)} 556 ${at(334)} 578`, shade, 5.5)) : '',
    both(at => oval(at(eyeX), 446, 11, 13.5, '#221a20') + stroke(`M${at(eyeX - 28)} 406Q${at(eyeX)} ${406 - browArch} ${at(eyeX + 26)} 404`, brow, 11)),
    disc(eyeX + 4, 441, 3.8, '#ffffff'),
    disc(800 - eyeX + 4, 441, 3.8, '#ffffff'),
    inFront[style](hair, hat),
    glasses ? GLASSES[glasses]() : '',
    hoops ? both(at => ring(at(274), 520, 24, '#e8b23a', 8.5)) : ''
  ].join('\n');
}

const FACES = [
  // 1. Claire: heart-shaped face, dark bob, bangs, round glasses, warm terracotta studio halo
  { wall: '#d87a61', backdrop: 'halo', head: 'heart', build: 'narrow', skin: '#f1c9a5', hair: '#28212e', style: 'bob', wears: 'crew', colour: '#f5f2eb', nose: 'button', mouth: 'smile', glasses: 'round', bareEars: false },
  // 2. Liam: square jaw, mustard knit beanie, ginger beard, denim button-up, teal diagonal backdrop
  { wall: '#387d7a', backdrop: 'diagonal', head: 'square', build: 'broad', skin: '#f3ceb2', hair: '#c25e2c', style: 'beanie', hat: '#eab03b', wears: 'shirt', colour: '#2d3f5e', nose: 'bridge', mouth: 'smile', eyeSpacing: 56, beard: '#c25e2c' },
  // 3. Sofía: oval face, emerald headscarf, warm smile, ochre arch backdrop
  { wall: '#e2ab48', backdrop: 'arch', head: 'oval', build: 'narrow', skin: '#cb9168', hair: '#291c17', style: 'scarf', hat: '#287556', wears: 'crew', colour: '#ece6da', nose: 'soft', mouth: 'warm', browArch: 18, bareEars: false },
  // 4. Maya: round face, voluminous dark curls, freckles, bright laugh, soft plum horizon
  { wall: '#7c64ab', backdrop: 'horizon', head: 'round', build: 'medium', skin: '#a86c47', hair: '#221714', style: 'curls', wears: 'crew', colour: '#eb6450', nose: 'button', freckles: true, mouth: 'laugh', eyeSpacing: 52 },
  // 5. Hannah: oval face, long chestnut hair, cobalt V-cardigan, sage halo backdrop
  { wall: '#6fa478', backdrop: 'halo', head: 'oval', build: 'narrow', skin: '#f6d6bc', hair: '#864c28', style: 'long', wears: 'cardigan', colour: '#34569c', nose: 'bridge', mouth: 'calm', browArch: 12, bareEars: false },
  // 6. André: strong angular jaw, shaved head, full dark beard, gold turtleneck, berry diagonal backdrop
  { wall: '#c44d67', backdrop: 'diagonal', head: 'angular', build: 'broad', skin: '#8c563b', hair: '#1c1614', style: 'none', wears: 'roll', colour: '#eab949', nose: 'wide', beard: '#1c1614', shine: true, eyeSpacing: 57, browArch: 10 },
  // 7. Jean-Christophe: angular face, short silver hair, rectangular glasses, burgundy collared shirt, slate blue arch
  { wall: '#486ca8', backdrop: 'arch', head: 'angular', build: 'medium', skin: '#ebb892', hair: '#c8cbd2', brow: '#868a94', style: 'short', wears: 'shirt', colour: '#943a50', nose: 'bridge', glasses: 'rect', laughter: true, mouth: 'smile' },
  // 8. Gabrielle: heart-oval face, natural afro, gold hoop earrings, teal crewneck, warm apricot halo
  { wall: '#e89056', backdrop: 'halo', head: 'heart', build: 'medium', skin: '#6c4231', hair: '#1c1412', style: 'afro', wears: 'crew', colour: '#278694', nose: 'wide', hoops: true, mouth: 'laugh', browArch: 17 }
];

const folder = new URL('../public/faces/', import.meta.url);
mkdirSync(folder, { recursive: true });
FACES.forEach((look, index) => writeFileSync(new URL(`sample-${index + 1}.svg`, folder),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1000" width="800" height="1000">\n<desc>An illustrated sample portrait for testing.</desc>\n${draw(look)}\n</svg>\n`));
console.log(`${FACES.length} faces drawn`);
