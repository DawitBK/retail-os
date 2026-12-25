import { describe, expect, it } from 'vitest';
import { weakness } from './weak-password.js';

describe('weakness', () => {
  it('refuses what is on lists of leaked passwords, in any case', () => {
    for (const bad of ['password1234', 'PassWord1234', 'qwertyuiop123', '1qaz2wsx3edc']) {
      expect(weakness(bad), bad).toMatch(/leaked/);
    }
  });

  it('refuses a few characters over and over', () => {
    expect(weakness('ababababcababab')).toMatch(/repeats/);
  });

  it('refuses the names and words anyone would try first here', () => {
    const about = ['selam.tesfaye@shop.test', 'Selam', 'Tesfaye'];
    for (const bad of ['Tesfaye-2026!', 'selam.tesfaye1', 'RetailOS-2026', 'Manager#123456']) {
      expect(weakness(bad, about), bad).toMatch(/easy to guess/);
    }
  });

  it('accepts a few words, also with a name among them, and other alphabets', () => {
    const about = ['selam@shop.test', 'Selam'];
    for (const good of [
      'a long smoke passphrase',
      'selam drinks two coffees',
      'xK9$mQ2!vL7#',
      'ሰላም ለሁሉም ሰው ይሁን',
    ]) {
      expect(weakness(good, about), good).toBeNull();
    }
  });
});
