// Vecteurs fictifs préencodés : gardes, six chiffres L/G (parité LGGLGL pour 9), six R.
// Dix modules clairs de chaque côté ; aucune table partagée avec le décodeur.
const symbol = (modules: string) => `0000000000${modules.replaceAll(' ', '')}0000000000`
export const knownEan = {
  code: '9521234567899',
  modules: symbol(
    '101 0110001 0011011 0110011 0010011 0100001 0100011 01010 1001110 1010000 1000100 1001000 1110100 1110100 101',
  ),
}
export const unknownEan = {
  code: '9521234567806',
  modules: symbol(
    '101 0110001 0011011 0110011 0010011 0100001 0100011 01010 1001110 1010000 1000100 1001000 1110010 1010000 101',
  ),
}
// Même symbole que knownEan, sauf le dernier chiffre R (8 au lieu de 9).
export const badChecksum = knownEan.modules.slice(0, -20) + '1001000' + '101' + '0000000000'
