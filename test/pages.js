// Synthetic page chars in the shape of Zotero's structured chars (PDF coordinates, y grows upwards).
// A line is a list of words; a word written as "^1,2" is set as a superscript.
const BODY_SIZE = 10;
const SUP_SIZE = 6;
const LINE_STEP = 14;

function makePage(pageIndex, lines) {
  let chars = [];
  lines.forEach((words, lineIndex) => {
    let baseline = 700 - lineIndex * LINE_STEP;
    let x = 50;
    let lineChars = [];
    words.forEach((word, wordIndex) => {
      let isSup = word.startsWith("^");
      let text = isSup ? word.slice(1) : word;
      let size = isSup ? SUP_SIZE : BODY_SIZE;
      let bottom = isSup ? baseline + 4 : baseline - 2;
      for (let i = 0; i < text.length; i++) {
        let rect = [x, bottom, x + size * 0.5, bottom + size];
        lineChars.push({ c: text[i], rect, fontSize: size, fontName: isSup ? "Sup" : "Body", pageIndex });
        x += size * 0.5;
      }
      let isGluedToNext = words[wordIndex + 1]?.startsWith("^");
      if (!isGluedToNext && wordIndex < words.length - 1) {
        lineChars[lineChars.length - 1].spaceAfter = true;
        x += 3;
      }
    });
    if (!lineChars.length) {
      return;
    }
    let lineRect = [
      Math.min(...lineChars.map(c => c.rect[0])), Math.min(...lineChars.map(c => c.rect[1])),
      Math.max(...lineChars.map(c => c.rect[2])), Math.max(...lineChars.map(c => c.rect[3])),
    ];
    for (let char of lineChars) {
      char.inlineRect = [char.rect[0], lineRect[1], char.rect[2], lineRect[3]];
    }
    lineChars[lineChars.length - 1].lineBreakAfter = true;
    chars.push(...lineChars);
  });
  chars.forEach((char, i) => { char.offset = i; });
  return chars;
}

module.exports = { makePage, BODY_SIZE, SUP_SIZE, LINE_STEP };
