/** Letters and digits without look-alikes (0/O, 1/l/I), so a password read aloud or copied by hand survives. */
export const TEMPORARY_PASSWORD_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const GROUPS = 5;
const GROUP_LENGTH = 4;

/**
 * A random temporary password such as `k7Qm-x9Ta-Pe4r-HuN3-c8Vw`: 20 symbols from a 56-character alphabet
 * (about 116 bits) from the platform CSPRNG, with rejection sampling so every symbol is equally likely. It meets
 * the length policy and, being random, will not be on a breached-password list. The admin passes it on through
 * a separate channel; the user must replace it at next sign-in.
 */
export function generateTemporaryPassword(
  random: (buffer: Uint8Array<ArrayBuffer>) => void = (buffer) => crypto.getRandomValues(buffer),
): string {
  const alphabet = TEMPORARY_PASSWORD_ALPHABET;
  const limit = 256 - (256 % alphabet.length); // bytes at or above this would favour the first symbols
  const needed = GROUPS * GROUP_LENGTH;
  const symbols: string[] = [];
  const buffer = new Uint8Array(64);
  while (symbols.length < needed) {
    random(buffer);
    for (const byte of buffer) {
      if (byte < limit && symbols.length < needed) {
        symbols.push(alphabet[byte % alphabet.length]);
      }
    }
  }
  const groups: string[] = [];
  for (let i = 0; i < GROUPS; i++) {
    groups.push(symbols.slice(i * GROUP_LENGTH, (i + 1) * GROUP_LENGTH).join(''));
  }
  return groups.join('-');
}
