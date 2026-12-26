/** An amount as people read it: 1,234.50 birr. */
export const birr = (minor: number): string =>
  `${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} birr`;
