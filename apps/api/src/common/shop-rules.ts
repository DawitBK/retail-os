import {
  type CallHandler,
  type ExecutionContext,
  Global,
  Inject,
  Injectable,
  Module,
  type DynamicModule,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { map, type Observable } from 'rxjs';
import type { Role } from '../db/schema.js';
import type { Principal } from './auth.js';

/** How this shop wants to be run, as far as shops differ. Set in the environment (docs/shop-rules.md). */
export interface ShopRules {
  /** Whether cashiers see what goods cost and what a sale earns. */
  cashiersSeeCosts: boolean;
  /** Above this a manager's refund, void or discount waits for the owner; null means never, 0 means always. */
  ownerApprovalAboveMinor: number | null;
  /** Whether to warn when cash moved on an earlier day and nobody has counted it since. */
  cashCountReminder: boolean;
}

/** For the commands that borrow the services without anyone signed in, such as the demo data. */
export const NO_RULES: ShopRules = {
  cashiersSeeCosts: true,
  ownerApprovalAboveMinor: null,
  cashCountReminder: false,
};

export const SHOP_RULES = 'SHOP_RULES';

/** Every field that says, or gives away, what goods cost. */
export const COST_FIELDS = new Set([
  'cogsMinor',
  'lineCogsMinor',
  'grossProfitMinor',
  'stockValueMinor',
  'wacMinor',
  'negativeMargin',
  'unitCostMinor',
  'costMinor',
  'lossMinor',
  'adjustmentValueMinor',
]);

export const seesCosts = (rules: ShopRules, role: Role) =>
  rules.cashiersSeeCosts || role !== 'cashier';

/** A copy of an answer with every cost left empty, however deep it is. */
export function withoutCosts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCosts);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [key, COST_FIELDS.has(key) ? null : withoutCosts(v)]),
  );
}

/**
 * Empties the costs in every answer to a cashier. It stands in one place, behind all routes, so that a route
 * added later, or an answer stored for a repeated request, cannot forget it.
 */
@Injectable()
export class HideCosts implements NestInterceptor {
  constructor(@Inject(SHOP_RULES) private readonly rules: ShopRules) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { principal } = context.switchToHttp().getRequest<{ principal?: Principal }>();
    if (!principal || seesCosts(this.rules, principal.role)) return next.handle();
    return next.handle().pipe(map(withoutCosts));
  }
}

@Global()
@Module({})
export class ShopRulesModule {
  static forRoot(rules: ShopRules): DynamicModule {
    return {
      module: ShopRulesModule,
      providers: [
        { provide: SHOP_RULES, useValue: rules },
        { provide: APP_INTERCEPTOR, useClass: HideCosts },
      ],
      exports: [SHOP_RULES],
    };
  }
}
