'use strict';
/** Format checks for the number a customer TYPES (the agent re-checks the number printed on the document). */
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
  [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],
  [4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];

function verhoeffValid(num) {
  let c = 0;
  [...num].reverse().forEach((ch, i) => { c = D[c][P[i % 8][Number(ch)]]; });
  return c === 0;
}

/** Returns null when valid, otherwise a customer-friendly reason. `n` is upper-case with spaces removed. */
function idNumberProblem(type, n) {
  if (type === 'PAN') {
    if (!/^[A-Z]{3}[ABCFGHLJPT][A-Z][0-9]{4}[A-Z]$/.test(n)) return 'A PAN looks like ABCPE1234F (5 letters, 4 digits, 1 letter)';
    if (n[3] !== 'P') return 'Please use your personal PAN (the 4th letter is P)';
    return null;
  }
  if (type === 'AADHAAR') {
    if (!/^[2-9][0-9]{11}$/.test(n)) return 'An Aadhaar number has 12 digits and does not start with 0 or 1';
    if (!verhoeffValid(n)) return 'This Aadhaar number is not valid — please check for typing mistakes';
    return null;
  }
  if (type === 'PASSPORT') return /^[A-PR-WY][1-9][0-9]{5}[1-9]$/.test(n) ? null : 'A passport number looks like K1234567 (1 letter, 7 digits)';
  if (type === 'DRIVING_LICENSE') return /^[A-Z]{2}[0-9]{2}(19|20)[0-9]{2}[0-9]{7}$/.test(n) ? null : 'A licence number looks like MH1220150012345';
  return 'Unknown document type';
}

module.exports = { idNumberProblem, verhoeffValid };
