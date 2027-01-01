/**
 * Below md, a table turns into a list of cards: each row is a card and each cell a "label: value" line, with the
 * label taken from the cell's data-label. It stays one table, restyled, so nothing is rendered twice. Changing
 * `display` makes browsers forget it is a table, so every part also needs its role written out.
 */
export const CARDS = {
  table: 'max-md:block',
  /** Column titles stay for screen readers, as the cards carry their own labels. */
  th: 'max-md:sr-only',
  body: 'max-md:block',
  row: 'max-md:block max-md:px-3 max-md:py-2',
  /** Without a data-label (buttons, or a card's heading) the cell takes the whole width. */
  cell:
    'max-md:flex max-md:w-auto max-md:min-w-0 max-md:max-w-none max-md:gap-3 max-md:px-0 max-md:py-1 max-md:text-left ' +
    'max-md:data-[label]:before:w-28 max-md:data-[label]:before:shrink-0 max-md:data-[label]:before:text-slate-500 max-md:data-[label]:before:content-[attr(data-label)]',
  /** Around a cell's content. Long badges may take a second line. */
  value: 'max-md:min-w-0 max-md:flex-1 max-md:break-words max-md:[&_span.whitespace-nowrap]:whitespace-normal',
};
