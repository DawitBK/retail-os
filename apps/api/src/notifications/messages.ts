import { birr } from '../common/money.js';
import type { ApprovalKind, NotificationKind } from '../db/schema.js';

export interface Message {
  kind: NotificationKind;
  title: string;
  body: string;
  link: string;
}

/** What one event did to the stock of one product, and how the product stands now. */
export interface StockChange {
  productId: string;
  name: string;
  before: number;
  after: number;
  stock: number;
  reorderPoint: number;
  reorderQty: number;
}

/** More names than this do not fit in a message; the alerts page has them all. */
const NAMED = 10;

/**
 * Only the event that takes a product down to its reorder point, or to nothing, is worth a message:
 * the sales after it change nothing about what has to be done. If the stock was filled up again before
 * the message was made, there is nothing left to say.
 */
export function stockMessage(changes: StockChange[]): Message | null {
  const news = changes
    .filter((c) => c.stock <= c.reorderPoint)
    .map((c) => ({
      ...c,
      out: c.stock === 0 && c.before > 0 && c.after === 0,
      // Sold out since: the event that took the last one says so, and this one would only repeat it.
      low: c.stock > 0 && c.before > c.reorderPoint && c.after <= c.reorderPoint,
    }))
    .filter((c) => c.out || c.low)
    .sort((a, b) => Number(b.out) - Number(a.out) || a.name.localeCompare(b.name));
  const [first] = news;
  if (!first) return null;
  const kind = first.out ? 'OUT_OF_STOCK' : 'LOW_STOCK';
  const left = (c: StockChange) => (c.stock === 0 ? 'none left' : `${c.stock} left`);
  if (news.length === 1) {
    return {
      kind,
      title: first.out ? `${first.name} is out of stock` : `${first.name} is running low`,
      body: `${first.stock === 0 ? 'None' : first.stock} left; the reorder point is ${first.reorderPoint}. Suggested order: ${first.reorderQty}.`,
      link: `/products/${first.productId}`,
    };
  }
  const more = news.length - NAMED;
  return {
    kind,
    title: `${news.length} products need reordering`,
    body:
      news
        .slice(0, NAMED)
        .map((c) => `${c.name} (${left(c)})`)
        .join(', ') + (more > 0 ? ` and ${more} more.` : '.'),
    link: '/alerts',
  };
}

export function yearClosedMessage(close: {
  fiscalYear: number;
  closedThrough: string;
  netProfitMinor: number;
}): Message {
  const { netProfitMinor: net } = close;
  const result =
    net === 0
      ? 'There was no profit or loss to carry over.'
      : `The ${net > 0 ? 'profit' : 'loss'} of ${birr(Math.abs(net))} went to retained earnings.`;
  return {
    kind: 'YEAR_CLOSED',
    title: `The books for ${close.fiscalYear} are closed`,
    body: `${result} Nothing can be recorded on or before ${close.closedThrough} any more.`,
    link: '/accounting',
  };
}

export function accountLockedMessage(person: {
  firstName: string;
  lastName: string;
  address: string | null;
}): Message {
  const from = person.address ? `, the last time from ${person.address}` : '';
  return {
    kind: 'ACCOUNT_LOCKED',
    title: `Sign-in is locked for ${person.firstName} ${person.lastName}`,
    body: `A wrong password or one-time code was given five times${from}. It opens again after 15 minutes. If this was not ${person.firstName}, somebody is guessing: give the account a new password.`,
    link: '/staff',
  };
}

const ASKED: Record<ApprovalKind, string> = {
  SALE_DISCOUNT: 'a discount',
  SALE_RETURN: 'a refund',
  SALE_VOID: 'the void of a sale',
  EXPENSE_VOID: 'the void of an expense',
};
interface Approval {
  kind: ApprovalKind;
  amountMinor: number;
  summary: string;
  reason: string | null;
  decisionNote: string | null;
}

export const approvalNeededMessage = (a: Approval, who: string): Message => ({
  kind: 'APPROVAL_NEEDED',
  title: `${who} asks for ${ASKED[a.kind]} of ${birr(a.amountMinor)}`,
  body: `${a.summary}.${a.reason ? ` Reason: ${a.reason}` : ''}`,
  link: '/approvals',
});

export const approvalDecidedMessage = (a: Approval, approved: boolean): Message => ({
  kind: 'APPROVAL_DECIDED',
  title: `The owner ${approved ? 'approved' : 'refused'} ${ASKED[a.kind]} of ${birr(a.amountMinor)}`,
  body: `${a.summary}.${a.decisionNote ? ` The owner says: ${a.decisionNote}` : ''}${approved ? ' Do exactly the same again within 24 hours.' : ''}`,
  link: '/approvals',
});
